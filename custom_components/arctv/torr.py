"""ArcTV: фильмы с TorrServer на старых телевизорах Samsung (1.9.0).

Найдено на записи 30.12: плеер в прошивке Orsay 2012–2013 (Lavf52) перед показом MKV разбирает всё оглавление для
перемотки (Cues). Метки туда попадают и от дорожек субтитров; 16 тысяч меток он разбирает больше двух минут.
Здесь — прослойка между телевизором и TorrServer: всё идёт как есть, но вместо оглавления телевизор получает
короткое (только видео, точка раз в 5 секунд). Длина файла и все остальные байты не меняются. Не вышло — файл
отдаётся без изменений. Адреса — в «Настроить»: «порт=TorrServer:порт|запасной:порт». Только домашней сети.
Решено пользователем 30.12: порт открыт, только пока включён выбранный телевизор; два TorrServer — выбирается сам:
первый по списку, не отвечает — следующий; обратно на первый — когда никто не смотрит.
"""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from collections.abc import Callable, Iterator
import http.client
import ipaddress
import logging
import re
import socket
import time

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.event import async_call_later, async_track_state_change_event

from .tvapps import OFF

_LOGGER = logging.getLogger(__name__)
CHUNK = 65536
HEAD = 1 << 20            # начало файла: где оглавление и какая дорожка — видео
MAX_CUES = 1 << 25
MIN_POINTS = 1500         # короче — телевизор справляется сам
GAP = 5                   # с, между точками
KEEP = 8                  # файлов в памяти
WAIT_TAIL, WAIT_START = 20, 5   # с, сколько ответ ждёт готового оглавления
RETRY = 5                 # с, после неудачи
ANSWER = 3                # с, TorrServer должен ответить
IDLE = 60                 # с без запросов — снова выбирать TorrServer с первого
CLOSE_DELAY = 300         # с, телевизор выключен — закрыть порт (пропал из сети на минуту — не трогать)

EBML, SEGMENT, SEEKHEAD, SEEK, SEEK_ID, SEEK_POS = 0x1A45DFA3, 0x18538067, 0x114D9B74, 0x4DBB, 0x53AB, 0x53AC
INFO, SCALE, TRACKS, TRACK, TRACK_NO, TRACK_TYPE = 0x1549A966, 0x2AD7B1, 0x1654AE6B, 0xAE, 0xD7, 0x83
CLUSTER, CUES, POINT, CUE_TIME, CUE_POS, CUE_TRACK = 0x1F43B675, 0x1C53BB6B, 0xBB, 0xB3, 0xB7, 0xF7

Patch = tuple[int, bytes]
Server = tuple[str, int]


def parse_routes(text: str | None) -> dict[int, list[Server]]:
    """«8091=192.168.1.10:8090|192.168.1.11:8090, …» → {8091: [(адрес, порт), …]}; ошибка — ValueError."""
    out: dict[int, list[Server]] = {}
    for part in re.split(r"[,;\s]+", re.sub(r"\s*([|=])\s*", r"\1", (text or "").strip())):
        if not part:
            continue
        m = re.fullmatch(r"(\d{4,5})=(.+)", part)
        if not m or not 1024 <= (port := int(m[1])) <= 65535 or port in out:
            raise ValueError(part)
        servers: list[Server] = []
        for one in m[2].split("|"):
            d = re.fullmatch(r"(?:http://)?([\w.-]+):(\d{1,5})/?", one)
            if not d or not 1 <= int(d[2]) <= 65535:
                raise ValueError(part)
            servers.append((d[1], int(d[2])))
        out[port] = servers
    return out


# ---------- оглавление MKV ----------

def _vint(b: bytes, o: int, keep: bool = False) -> tuple[int, int]:
    first, size, mask = b[o], 1, 128
    while size <= 8 and not first & mask:
        mask >>= 1
        size += 1
    if size > 8:
        raise ValueError("ebml")
    val = first if keep else first & (mask - 1)
    for i in range(1, size):
        val = val << 8 | b[o + i]
    return val, size


def _kids(b: bytes, start: int, end: int) -> Iterator[tuple[int, int, int, int]]:
    """Элементы: код, начало данных, длина данных, начало элемента."""
    while start < end:
        ident, a = _vint(b, start, True)
        size, c = _vint(b, start + a)
        data = start + a + c
        yield ident, data, size, start
        start = data + size


def _uint(b: bytes, o: int, size: int) -> int:
    return int.from_bytes(b[o:o + size], "big")


def _elem(ident: int, data: bytes) -> bytes:
    return ident.to_bytes((ident.bit_length() + 7) // 8, "big") + (len(data) | 1 << 28).to_bytes(4, "big") + data


def _get(host: str, port: int, path: str, start: int, size: int) -> bytes:
    conn = http.client.HTTPConnection(host, port, timeout=25)
    try:
        conn.request("GET", path, headers={"Range": f"bytes={start}-{start + size - 1}", "Connection": "close"})
        resp = conn.getresponse()
        if resp.status != 206:
            raise ValueError(f"HTTP {resp.status}")
        return resp.read(size)
    finally:
        conn.close()


def shorten(cues: bytes, video: int, scale: int) -> tuple[bytes | None, int, int]:
    """Короткое оглавление той же длины (остаток — пустой элемент Void); None — менять нечего."""
    _, a = _vint(cues, 0, True)
    _, c = _vint(cues, a)
    out: list[bytes] = []
    total, last = 0, None
    for ident, d, z, _s in _kids(cues, a + c, len(cues)):
        if ident != POINT:
            continue
        total += 1
        when = pos = None
        for j, x, y, s in _kids(cues, d, d + z):
            if j == CUE_TIME:
                when = _uint(cues, x, y)
            elif j == CUE_POS and any(k == CUE_TRACK and _uint(cues, u, v) == video for k, u, v, _ in _kids(cues, x, x + y)):
                pos = cues[s:x + y]
        if when is None or pos is None or last is not None and (when - last) * scale < GAP * 1e9:
            continue
        last = when
        out.append(_elem(POINT, _elem(CUE_TIME, when.to_bytes(8, "big")) + pos))
    if not out or total < MIN_POINTS:
        return None, total, len(out)
    new = _elem(CUES, b"".join(out))
    pad = len(cues) - len(new) - 9
    if pad < 0:
        return None, total, len(out)
    return new + b"\xec" + (pad | 1 << 56).to_bytes(8, "big") + bytes(pad), total, len(out)


def make_patch(host: str, port: int, path: str) -> tuple[Patch | None, str]:
    """Прочитать начало и оглавление файла; (место, замена) и что вышло. Работает в отдельном потоке."""
    b = _get(host, port, path, 0, HEAD)
    if len(b) < 64 or int.from_bytes(b[:4], "big") != EBML:
        return None, "не MKV"
    _, d, z, _s = next(_kids(b, 0, len(b)))
    ident, a = _vint(b, d + z, True)
    if ident != SEGMENT:
        return None, "не MKV"
    _, c = _vint(b, d + z + a)
    base = d + z + a + c
    video: int | None = None
    cue: int | None = None
    scale = 1000000
    more: list[int] = []

    def seeks(buf: bytes, d: int, z: int) -> None:
        nonlocal cue
        for i, x, y, _ in _kids(buf, d, d + z):
            if i != SEEK:
                continue
            q = {j: _uint(buf, u, v) for j, u, v, _ in _kids(buf, x, x + y)}
            if q.get(SEEK_ID) == CUES and SEEK_POS in q:
                cue = base + q[SEEK_POS]
            elif q.get(SEEK_ID) == SEEKHEAD and SEEK_POS in q:
                more.append(base + q[SEEK_POS])

    try:
        for i, d, z, _s in _kids(b, base, len(b)):
            if i == CLUSTER or d + z > len(b):
                break
            if i == SEEKHEAD:
                seeks(b, d, z)
            elif i == INFO:
                for j, x, y, _ in _kids(b, d, d + z):
                    if j == SCALE:
                        scale = _uint(b, x, y)
            elif i == TRACKS:
                for j, x, y, _ in _kids(b, d, d + z):
                    if j != TRACK:
                        continue
                    q = {k: _uint(b, u, v) for k, u, v, _ in _kids(b, x, x + y) if v < 9}
                    if q.get(TRACK_TYPE) == 1 and video is None:
                        video = q.get(TRACK_NO)
    except IndexError:
        pass
    if cue is None and more:
        t = _get(host, port, path, more[0], 4096)
        i, d, z, _s = next(_kids(t, 0, len(t)))
        if i == SEEKHEAD:
            seeks(t, d, z)
    if cue is None or video is None:
        return None, "без оглавления"
    t = _get(host, port, path, cue, 16)
    ident, a = _vint(t, 0, True)
    z, c = _vint(t, a)
    if ident != CUES or z > MAX_CUES:
        return None, "оглавление не на месте"
    t = _get(host, port, path, cue, a + c + z)
    if len(t) != a + c + z:
        raise ValueError("оглавление не дочитано")
    new, total, left = shorten(t, video, scale)
    if new is None:
        return None, f"меток {total}, без изменений"
    if len(new) != len(t):
        return None, "длина не сошлась"
    return (cue, new), f"меток {total} → {left}"


def overlay(data: bytes, pos: int, patch: Patch | None) -> bytes:
    """Подставить замену в кусок файла, который начинается с pos."""
    if patch is None:
        return data
    at, new = patch
    a, b = max(pos, at), min(pos + len(data), at + len(new))
    return data if a >= b else data[:a - pos] + new[a - at:b - at] + data[b - pos:]


# ---------- прослойка ----------

class _Job:
    """Оглавление одного файла: готовится один раз, ответы ждут его недолго."""

    def __init__(self) -> None:
        self.ready = asyncio.Event()
        self.patch: Patch | None = None
        self.failed = 0.0


class TorrProxy:
    """Один порт → один или несколько TorrServer."""

    def __init__(self, hass: HomeAssistant, port: int, servers: list[Server]) -> None:
        self.hass, self.port, self.servers = hass, port, servers
        self._now: Server | None = None   # выбранный TorrServer
        self._pick = asyncio.Lock()
        self._used = 0.0
        self.clients = 0
        self._jobs: OrderedDict[tuple[str, str], _Job] = OrderedDict()
        self._tasks: set[asyncio.Task] = set()
        self._server: asyncio.Server | None = None

    @property
    def opened(self) -> bool:
        return self._server is not None

    async def start(self) -> None:
        if self._server:
            return
        self._server = await asyncio.start_server(self._client, "0.0.0.0", self.port, limit=CHUNK)

    async def stop(self) -> None:
        if self._server:
            self._server.close()
            self._server = None
        tasks = [t for t in self._tasks if not t.done()]
        for t in tasks:
            t.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _alive(self, server: Server) -> bool:
        """TorrServer отвечает на /echo (просто открытый порт — мало: зависший тоже открыт)."""
        writer = None
        try:
            async with asyncio.timeout(ANSWER):
                reader, writer = await asyncio.open_connection(*server)
                writer.write(f"GET /echo HTTP/1.1\r\nHost: {server[0]}:{server[1]}\r\nConnection: close\r\n\r\n".encode())
                await writer.drain()
                return (await reader.readline()).startswith(b"HTTP/1.")
        except (OSError, TimeoutError, ValueError):
            return False
        finally:
            if writer:
                writer.close()

    async def _choose(self) -> Server:
        """Какой TorrServer сейчас. Пока смотрят — тот же, пока отвечает: раздача и её кэш у него."""
        if len(self.servers) == 1:
            return self.servers[0]
        async with self._pick:
            now = time.monotonic()
            fresh = self._now and self.clients <= 1 and now - self._used > IDLE   # перерыв — снова с первого
            if self._now and not fresh and (now - self._used < ANSWER or await self._alive(self._now)):
                self._used = now
                return self._now
            for server in self.servers:
                if await self._alive(server):
                    if server != self._now:
                        _LOGGER.info("ArcTV: порт %s — TorrServer %s:%s", self.port, *server)
                    self._now = server
                    break
            self._used = time.monotonic()
            return self._now or self.servers[0]

    def _job(self, request: bytes, server: Server) -> _Job | None:
        m = re.match(rb"GET (/stream/\S+) ", request)
        if not m:
            return None
        path = m[1].decode("latin1")
        link, index = re.search(r"[?&]link=([^&]+)", path), re.search(r"[?&]index=(\d+)", path)
        if not link or not re.search(r"[?&]play(&|=|$)", path) or re.search(r"[?&](stat|m3u|preload)(&|=|$)", path):
            return None
        key = (link[1], index[1] if index else "")
        job = self._jobs.get(key)
        if job and not (job.failed and time.monotonic() - job.failed > RETRY):
            self._jobs.move_to_end(key)
            return job
        job = self._jobs[key] = _Job()
        self._jobs.move_to_end(key)
        while len(self._jobs) > KEEP:
            self._jobs.popitem(last=False)
        self._spawn(self._prepare(job, path, server))
        return job

    def _spawn(self, coro) -> asyncio.Task:
        task = self.hass.async_create_background_task(coro, f"arctv_torr_{self.port}")
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def _prepare(self, job: _Job, path: str, server: Server) -> None:
        t0 = time.monotonic()
        try:
            job.patch, note = await self.hass.async_add_executor_job(make_patch, *server, path)
        except Exception as err:  # noqa: BLE001 — любая ошибка: файл уйдёт без изменений
            job.failed, note = time.monotonic(), f"{type(err).__name__}: {err}"
        finally:
            job.ready.set()
        _LOGGER.debug("TorrServer %s: %s, %.1f с", self.port, note, time.monotonic() - t0)

    async def _client(self, tv_r: asyncio.StreamReader, tv_w: asyncio.StreamWriter) -> None:
        task = asyncio.current_task()
        self._tasks.add(task)
        srv_w = None
        self.clients += 1
        try:
            peer = ipaddress.ip_address((tv_w.get_extra_info("peername") or ("0.0.0.0",))[0])
            if not (peer.is_private or peer.is_loopback):
                return
            if sock := tv_w.get_extra_info("socket"):   # телевизор выключили из розетки — соединение не висит вечно
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
            server = await self._choose()
            try:
                async with asyncio.timeout(ANSWER):
                    srv_r, srv_w = await asyncio.open_connection(*server, limit=CHUNK)
            except (OSError, TimeoutError):
                self._used = 0.0   # только что отвечал — и пропал: выбрать заново
                self._now = None
                server = await self._choose()
                async with asyncio.timeout(ANSWER):
                    srv_r, srv_w = await asyncio.open_connection(*server, limit=CHUNK)
            state: dict = {"job": None, "head": None, "pos": 0, "patch": None, "server": server}
            up = asyncio.ensure_future(self._up(tv_r, srv_w, state))
            down = asyncio.ensure_future(self._down(srv_r, tv_w, state))
            try:
                # сервер закончил или телевизор ушёл с ошибкой — закрыть всё; «запрос закончен» от телевизора — дослать ответ
                await asyncio.wait({up, down}, return_when=asyncio.FIRST_EXCEPTION)
            finally:
                for t in (up, down):
                    t.cancel()
                await asyncio.gather(up, down, return_exceptions=True)
        except (OSError, TimeoutError, ValueError):
            pass
        finally:
            self._tasks.discard(task)
            self.clients -= 1
            for w in (srv_w, tv_w):
                if w:
                    w.close()

    async def _up(self, src: asyncio.StreamReader, dst: asyncio.StreamWriter, state: dict) -> None:
        while data := await src.read(CHUNK):
            if re.match(rb"(GET|HEAD|POST|PUT|OPTIONS|DELETE) /", data):
                state.update(job=self._job(data, state["server"]), head=b"", pos=0, patch=None)
            dst.write(data)
            await dst.drain()
        if dst.can_write_eof():
            dst.write_eof()

    async def _down(self, src: asyncio.StreamReader, dst: asyncio.StreamWriter, state: dict) -> None:
        while data := await src.read(CHUNK):
            job: _Job | None = state["job"]
            if job and state["head"] is not None:
                state["head"] += data
                if b"\r\n\r\n" not in state["head"]:
                    if len(state["head"]) > CHUNK:
                        dst.write(state["head"])
                        state["job"] = None
                    continue
                head, data = state["head"].split(b"\r\n\r\n", 1)
                state["head"] = None
                m = re.search(rb"(?i)\r\ncontent-range: *bytes (\d+)-", head)
                pos = int(m[1]) if m else 0
                if re.match(rb"HTTP/1\.\d 20[06] ", head):
                    try:
                        async with asyncio.timeout(WAIT_TAIL if pos else WAIT_START):
                            await job.ready.wait()
                    except TimeoutError:
                        pass
                else:
                    state["job"] = None
                state["pos"] = pos + len(data)
                state["patch"] = job.patch if state["job"] else None
                data = head + b"\r\n\r\n" + overlay(data, pos, state["patch"])
            elif job:
                pos = state["pos"]
                state["pos"] = pos + len(data)
                if state["patch"] is None and job.patch and pos <= job.patch[0]:   # успело до оглавления; посреди него не менять
                    state["patch"] = job.patch
                data = overlay(data, pos, state["patch"])
            dst.write(data)
            await dst.drain()
        raise ConnectionResetError   # сервер закрыл соединение


async def async_setup_torr(hass: HomeAssistant, text: str | None, tvs: list[str] | None = None) -> Callable:
    """Порты из настроек; открыты, пока включён хотя бы один из tvs (пусто — всегда). Возвращает «закрыть всё»."""
    try:
        proxies = [TorrProxy(hass, port, servers) for port, servers in parse_routes(text).items()]
    except ValueError as err:
        _LOGGER.warning("ArcTV: адреса TorrServer в «Настроить» не разобраны: %s", err)
        proxies = []
    tvs = list(tvs or [])
    offs: list[Callable[[], None]] = []
    timer: Callable[[], None] | None = None
    lock = asyncio.Lock()
    ended = False

    def is_on() -> bool:
        return not tvs or any((st := hass.states.get(e)) is not None and st.state not in OFF for e in tvs)

    async def _open() -> None:
        async with lock:
            for proxy in proxies:
                if ended or proxy.opened:
                    continue
                try:
                    await proxy.start()
                except OSError as err:
                    _LOGGER.warning("ArcTV: порт %s для TorrServer не открыт: %s", proxy.port, err)

    async def _close(_now=None) -> None:
        nonlocal timer
        timer = None
        if is_on():
            return
        if any(p.clients for p in proxies):   # телевизор пропал из сети, а фильм идёт
            _later()
            return
        async with lock:
            for proxy in proxies:
                await proxy.stop()

    @callback
    def _later() -> None:
        nonlocal timer
        if timer is None and not ended and any(p.opened for p in proxies):
            timer = async_call_later(hass, CLOSE_DELAY, _close)

    @callback
    def _changed(_event=None) -> None:
        nonlocal timer
        if not is_on():
            _later()
            return
        if timer:
            timer()
            timer = None
        if not all(p.opened for p in proxies):
            hass.async_create_task(_open())

    async def stop() -> None:
        nonlocal ended
        ended = True
        for off in offs:
            off()
        if timer:
            timer()
        async with lock:
            for proxy in proxies:
                await proxy.stop()

    if proxies:
        if tvs:
            offs.append(async_track_state_change_event(hass, tvs, _changed))
        if is_on():
            await _open()
    return stop
