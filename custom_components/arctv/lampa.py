"""ArcTV: Lampa — поиск с телефона и голосом (1.3.0), что идёт и управление (1.4.0).

Решено пользователем 26.12:
- на телевизоре в Lampa стоит маленький плагин (lampa.js, его отдаёт HA: http://<HA>:8123/arctv/lampa.js). Пока Lampa на
  экране, он ждёт запрос (долгий опрос) и открывает обычный поиск Lampa с готовым текстом. Обычный пульт работает как был;
- запрос сам доводит дело до результата: телевизор выключен — включить, открыто другое — открыть Lampa;
- идёт фильм — не прерывать, а спросить (busy → повтор с force);
- запрос живёт 2 минуты: старый текст потом сам не откроется;
- «есть Lampa» — признак телевизора: Tizen с настроенным питанием или любой, где плагин хоть раз отозвался.

Телевизор узнаём по IP (адрес у интеграции Samsung): текст запроса получает только он. Плагин — только домашней сети.
1.4.0 (решено пользователем 26.12): плагин сообщает состояние плеера (POST /arctv/lampa/state) и выполняет команды
(pause, play, seek, seekby, next, prev, stop — тем же долгим опросом); плеер в HA — lampa_player.py. Новый телевизор:
плагин с тем же адресом; без ArcTV — выбрать его в «Настроить» (lampa_tvs). Комнаты в код не вписаны.

1.5.0 (решено пользователем 26.12): поверх Lampa — окно звонка (фильм не останавливается — 1.5.1; вид и кнопки как в
кинозале: зелёная дважды — открыть дверь, красная — сбросить вызов, Return — скрыть; POST /arctv/lampa/door → скрипты HA) и строка сообщений (без паузы). Звонок — вызов rest_command.arctv_doorbell из автоматизации «Домофон
Entrance» (ring / dismiss / end), сообщения — notify ArcTV и служба notify.arctv. Кадр — /arctv/lampa/frame.jpg.

Состояния поиска: turning_on, opening → opened | busy | tv_off | no_plugin | manual | cancelled | error.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import os
import re
import time
from collections.abc import Callable
from typing import Any

from aiohttp import web
import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import HomeAssistant, callback

from .const import DOMAIN
from .tvapps import OFF, app_ids, find_id, host_of, visible

_LOGGER = logging.getLogger(__name__)
VERSION = "1.2.5"          # версия плагина
KEY = DOMAIN + "_lampa"
LIFE = 120                 # с, срок запроса
ON_WAIT = 75               # с, ждём включения
PLUGIN_WAIT = 60           # с, ждём плагин после появления Lampa на экране
HOLD = 25                  # с, долгий опрос
DOOR_SAFETY = 150          # с, нет «end» — окно закрыть (как на сервере)
DOOR_CLOSE = {"open": 10}  # с, после открытия двери; после сброса или ответа — 20
COLORS = ("red", "yellow", "green", "blue")
FINAL = ("opened", "busy", "tv_off", "no_plugin", "manual", "cancelled", "error")


def clean_query(q: Any) -> str:
    return re.sub(r"\s+", " ", str(q or "")).strip(" ,.:—-\"«»")[:120]


class Request:
    """Один запрос поиска."""

    def __init__(self, query: str, force: bool) -> None:
        self.id = os.urandom(6).hex()
        self.query = query
        self.force = force
        self.offer = False        # можно отдавать плагину
        self.sent_at = 0.0
        self.redone = False       # отдали второй раз: Lampa перезагрузилась
        self.status = "opening"
        self.done = asyncio.Event()
        self._subs: list[Callable[[str], None]] = []

    def set(self, status: str) -> None:
        if self.done.is_set() or status == self.status and self._told:
            return
        self.status = status
        self._told = True
        if status in FINAL:
            self.offer = False
            self.done.set()
        for cb in list(self._subs):
            cb(status)

    _told = False

    def subscribe(self, cb: Callable[[str], None]) -> Callable[[], None]:
        self._subs.append(cb)
        if self._told:
            cb(self.status)

        def _off() -> None:
            if cb in self._subs:
                self._subs.remove(cb)
        return _off


class Slot:
    """Телевизор: текущий запрос и связь с плагином."""

    def __init__(self) -> None:
        self.req: Request | None = None
        self.task: asyncio.Task | None = None
        self.wake = asyncio.Event()
        self.waiting = 0
        self.seen = 0.0
        self.hidden = False               # Lampa свёрнута
        self.ver = ""                     # версия плагина на телевизоре
        self.look: tuple = ()
        self.changed = 0.0                # когда менялось то, что на экране Lampa
        self.play: dict = {}              # что идёт: st, t, s, e, pos, dur, at …
        self.cmds: list[dict] = []        # команды, ещё не отданные плагину
        self.acks: dict[str, asyncio.Future] = {}
        self.timer: Any = None
        self.door_seq = 0                 # какое состояние звонка плагин уже подтвердил
        self.door_at = 0.0


class LampaHub:
    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self.slots: dict[str, Slot] = {}
        self.known: set[str] = set()     # где плагин отзывался
        self._store: Any = None
        self.on_new: list[Callable[[str], None]] = []            # плагин отозвался впервые
        self._subs: dict[str, list[Callable[[], None]]] = {}     # изменилось состояние
        self.camera = ""
        self.scripts: dict[str, str] = {}   # open / hangup — скрипты HA для кнопок окна звонка
        self.door: dict = {"seq": 0, "on": False, "st": "", "at": 0}
        self._door_timer: Any = None
        self._frame: tuple[float, bytes] | None = None
        self._frame_lock = asyncio.Lock()

    async def load(self) -> None:
        from homeassistant.helpers.storage import Store
        self._store = Store(self.hass, 1, KEY)
        self.known |= set((await self._store.async_load() or {}).get("tvs") or [])

    def slot(self, tv_id: str) -> Slot:
        return self.slots.setdefault(tv_id, Slot())

    # ----- какой телевизор -----
    def _all(self) -> list[tuple[Any, dict, str]]:
        """(сервер, телевизор, объект питания) — у кого питание настроено."""
        from .intents import _tvs
        out = []
        for c, t in _tvs(self.hass):
            pw = (getattr(c, "power", None) or {}).get(t["id"])
            if pw:
                out.append((c, t, pw))
        return out

    def by_power(self, pw: str) -> tuple[Any, dict, str] | None:
        return next((x for x in self._all() if x[2] == pw), None)

    def by_ip(self, ip: str | None) -> tuple[Any, dict, str] | None:
        return next((x for x in self._all() if ip and host_of(self.hass, x[2]) == ip), None)

    @staticmethod
    def tizen(tv: dict) -> bool:
        return "orsay" not in str(tv.get("ver") or "").lower()

    def can(self, tv: dict) -> bool:
        return tv["id"] in self.known or (self.tizen(tv) and any(x[1]["id"] == tv["id"] for x in self._all()))

    # ----- запрос -----
    def search(self, c: Any, tv: dict, pw: str, query: str, force: bool = False) -> Request:
        s = self.slot(tv["id"])
        self.cancel(tv["id"])
        req = s.req = Request(query, force)
        s.task = self.hass.async_create_background_task(self._run(s, req, c, tv, pw), "arctv_lampa_search")
        return req

    def cancel(self, tv_id: str) -> None:
        s = self.slots.get(tv_id)
        if not s:
            return
        if s.task and not s.task.done():
            s.task.cancel()
        if s.req:
            s.req.set("cancelled")
        s.req = s.task = None

    async def _wake(self, c: Any, tv: dict) -> None:
        from .saver import wake
        await wake(self.hass, c, tv["id"])

    def _connected(self, s: Slot) -> bool:
        return not s.hidden and self._recent(s)

    @staticmethod
    def _recent(s: Slot) -> bool:
        return s.waiting > 0 or time.monotonic() - s.seen < 4

    async def _open(self, c: Any, tv: dict) -> bool:
        """Открыть Lampa — через список «Аpps» (он же покажет выбор), выключенный телевизор включится сам."""
        from .intents import _entity, launch_app
        ent = _entity(self.hass, tv["id"], "apps", "select")
        st = self.hass.states.get(ent) if ent else None
        try:
            if st and st.state != "unavailable":
                await self.hass.services.async_call("select", "select_option", {"entity_id": ent, "option": "Lampa"}, blocking=True)
                return True
            text = await launch_app(self.hass, c, tv, "lampa")
            return "нет приложения" not in text and "не запустить" not in text
        except Exception as err:  # noqa: BLE001
            _LOGGER.info("ArcTV: Lampa не открылась: %s", err)
            return False

    async def _run(self, s: Slot, req: Request, c: Any, tv: dict, pw: str) -> None:
        try:
            await asyncio.wait_for(self._steps(s, req, c, tv, pw), LIFE)
        except TimeoutError:
            req.set("no_plugin")
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            _LOGGER.exception("ArcTV: поиск в Lampa")
            req.set("error")
        finally:
            req.offer = False

    async def _steps(self, s: Slot, req: Request, c: Any, tv: dict, pw: str) -> None:
        hass = self.hass

        def is_on() -> bool:
            st = hass.states.get(pw)
            return bool(st) and st.state not in OFF

        if not self.tizen(tv):   # Orsay: приложение по сети не открыть — только если Lampa уже на экране
            if not self._connected(s):
                req.set("manual")
                return
            self._offer(s, req)
            await self._wait(req, 15)
            req.set("manual")
            return

        host = host_of(hass, pw)
        aid = find_id(app_ids(hass, pw), "Lampa")

        async def shown() -> bool | None:
            nonlocal aid
            aid = aid or find_id(app_ids(hass, pw), "Lampa")
            return await visible(hass, host, aid) if host and aid else None

        was_off = not is_on()
        if was_off:
            req.set("turning_on")
        elif await shown() or (aid is None and self._connected(s)):
            await self._wake(c, tv)
            self._offer(s, req)
            if await self._wait(req, 3):
                return
            if not self._connected(s):
                req.set("opening")
        if not req.offer:
            if not was_off:
                req.set("opening")
            if not await self._open(c, tv):
                req.set("error")
                return
        t0 = time.monotonic()
        while not is_on():
            if time.monotonic() - t0 >= ON_WAIT:
                req.set("tv_off")
                return
            if await self._wait(req, 1):
                return
        if was_off:
            req.set("opening")
        started, seen_at, again, off = time.monotonic(), 0.0, 0, 0
        while True:
            now = time.monotonic()
            if not is_on():
                off += 1
                if off >= 8:   # выключили — передумали
                    req.set("tv_off")
                    return
            else:
                off = 0
                vis = await shown()
                if vis or (vis is None and self._connected(s)):
                    seen_at = seen_at or now
                    if not req.offer:
                        self._offer(s, req)
                elif vis is False:
                    req.offer = False
                    # не открылась или после включения поверх открылся ArcTV — открыть ещё раз (не больше двух)
                    if again < 2 and now - started >= 12 * (again + 1):
                        again += 1
                        await self._open(c, tv)
                if seen_at and now - seen_at >= PLUGIN_WAIT:
                    req.set("no_plugin")
                    return
            if await self._wait(req, 2):
                return

    @staticmethod
    async def _wait(req: Request, sec: float) -> bool:
        """Подождать; True — запрос завершён."""
        try:
            await asyncio.wait_for(req.done.wait(), sec)
        except TimeoutError:
            return False
        return True

    @staticmethod
    def _offer(s: Slot, req: Request) -> None:
        req.offer = True
        s.wake.set()

    # ----- что идёт (1.4.0) -----
    def listen(self, tv_id: str, cb: Callable[[], None]) -> Callable[[], None]:
        self._subs.setdefault(tv_id, []).append(cb)
        return lambda: self._subs[tv_id].remove(cb)

    def _changed(self, tv_id: str) -> None:
        for cb in list(self._subs.get(tv_id, [])):
            cb()

    def connected(self, tv_id: str) -> bool:
        """Lampa на экране (плагин на связи и не свёрнут; между опросами — запас 10 с)."""
        s = self.slots.get(tv_id)
        return bool(s) and not s.hidden and (s.waiting > 0 or time.monotonic() - s.seen < 10)

    def playing(self, tv_id: str) -> dict:
        """Что идёт: {} — ничего. pos — место сейчас."""
        s = self.slots.get(tv_id)
        p = s.play if s else {}
        if not self.connected(tv_id) or p.get("st") not in ("playing", "paused"):
            return {}
        pos = p["pos"] + (time.monotonic() - p["at"] if p["st"] == "playing" else 0)
        return {**p, "pos": int(min(pos, p["dur"]) if p["dur"] else pos)}

    def on_screen(self, tv: dict) -> bool:
        """Команды «пауза», «назад» и т. п. — Lampa, а не ArcTV? Решает то, что на экране."""
        if not self.connected(tv["id"]):
            return False
        if not tv.get("online"):
            return True
        from .intents import _entity   # оба на связи (только что переключили) — по списку «Аpps»
        ent = _entity(self.hass, tv["id"], "apps", "select")
        st = self.hass.states.get(ent) if ent else None
        if st and st.state.lower() == "lampa":
            return True
        return bool(self.playing(tv["id"])) and not (st and "кинозал" in st.state.lower())

    def state(self, tv_id: str, data: dict) -> None:
        """Плагин сообщил состояние плеера."""
        def _n(k: str) -> int:
            v = data.get(k)
            return int(v) if isinstance(v, (int, float)) and 0 < v < 10**6 else 0
        s = self.slot(tv_id)
        st = data.get("st")
        if not s.changed or (st, str(data.get("t") or "")) != s.look:
            s.look, s.changed = (st, str(data.get("t") or "")), time.monotonic()
        s.hidden = st == "hidden"
        if not s.hidden:
            s.seen = time.monotonic()
        if st in ("playing", "paused"):
            img = str(data.get("img") or "").split("?")[0]   # без параметров: Lampa кладёт туда почту аккаунта
            s.play = {"st": st, "t": str(data.get("t") or "")[:200].strip(), "s": _n("s"), "e": _n("e"), "pos": _n("pos"), "dur": _n("dur"),
                      "next": bool(data.get("next")), "prev": bool(data.get("prev")), "at": time.monotonic(),
                      "img": img if re.match(r"^https?://(?!\d+\.\d+\.\d+\.\d+)[\w-]+(\.[\w-]+)*\.(?!local|lan|home|internal)[a-z]{2,}(:\d+)?/", img, re.I) and len(img) < 500 else ""}
        else:
            s.play = {}
        self._later(tv_id)
        self._changed(tv_id)

    def _later(self, tv_id: str) -> None:
        """Плагин замолчал (телевизор выключили) — через 11 с показать это."""
        s = self.slot(tv_id)
        if s.timer:
            s.timer.cancel()

        def _check() -> None:
            s.timer = None
            self._changed(tv_id)
        s.timer = self.hass.loop.call_later(11, _check)

    async def command(self, tv_id: str, cmd: str, value: float | None = None) -> str:
        """Команда плееру Lampa: ok | no (нельзя) | idle (ничего не идёт) | error | timeout."""
        if not self.connected(tv_id):
            return "timeout"
        if cmd != "pause":   # после долгой паузы поверх Lampa скринсейвер
            x = next((x for x in self._all() if x[1]["id"] == tv_id), None)
            if x:
                await self._wake(x[0], x[1])
        s = self.slot(tv_id)
        rid = os.urandom(6).hex()
        fut = s.acks[rid] = self.hass.loop.create_future()
        item = {"id": rid, "cmd": cmd, "v": value}
        s.cmds.append(item)
        s.wake.set()
        try:
            return await asyncio.wait_for(fut, 6)
        except TimeoutError:
            return "timeout"
        finally:
            s.acks.pop(rid, None)
            if item in s.cmds:
                s.cmds.remove(item)   # не дошла — позже сама не сработает

    # ----- домофон и сообщения поверх Lampa (1.5.0) -----
    def door_event(self, event: str, reason: str = "") -> None:
        """ring — звонок, dismiss — ответили / сбросили / открыли (окно ещё немного видно), end — убрать."""
        d = self.door
        if event == "ring":
            d.update(on=True, st="", at=int(time.time()))
            self._door_later(DOOR_SAFETY)
            self._show_screens()
        elif event == "dismiss" and d["on"]:
            if d["st"] != "open":
                d["st"] = "open" if reason == "open" else "hangup"
            self._door_later(DOOR_CLOSE.get(d["st"], 20))
        elif event == "end" and d["on"]:
            d.update(on=False, st="")
            self._frame = None
            self._door_later(0)
        else:
            return
        d["seq"] += 1
        for s in self.slots.values():
            s.wake.set()

    async def door_cmd(self, cmd: str, at: Any) -> str:
        """Кнопка в окне звонка: open — открыть дверь, hangup — сбросить вызов (lib/door.js сервера). '' — выполнено."""
        d, script = self.door, self.scripts.get(cmd)
        if not script:
            return "кнопка не настроена"
        if not d["on"] or at != d["at"]:   # дверь — только пока идёт именно этот вызов
            return "вызова нет"
        if d["st"] == "open" or (cmd == "hangup" and d["st"] == "hangup"):
            return ""
        try:
            if not self.hass.states.get(script):
                raise ValueError(f"нет {script}")
            await self.hass.services.async_call("script", "turn_on", {"entity_id": script}, blocking=True)
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("ArcTV: домофон, %s: %s", cmd, err)
            return "скрипт не запустился"
        if d["on"] and d["at"] == at:   # скрипт и сам пришлёт dismiss
            self.door_event("dismiss", cmd)
        return ""

    def _door_later(self, sec: float) -> None:
        if self._door_timer:
            self._door_timer.cancel()
        self._door_timer = self.hass.loop.call_later(sec, self.door_event, "end") if sec else None

    async def frame(self) -> bytes | None:
        """Кадр камеры — только пока идёт звонок; не чаще раза в 0,8 с на все телевизоры."""
        if not self.door["on"] or not self.camera:
            return None
        async with self._frame_lock:
            if self._frame and time.monotonic() - self._frame[0] < 0.8:
                return self._frame[1]
            from homeassistant.components.camera import async_get_image
            try:
                img = await async_get_image(self.hass, self.camera, timeout=5)
            except Exception as err:  # noqa: BLE001
                _LOGGER.debug("ArcTV: кадр домофона: %s", err)
                return None
            self._frame = (time.monotonic(), img.content)
            return img.content

    def _show_screens(self, dev: str | None = None) -> None:
        """Звонок или сообщение (и в «Кинозале») — снять скринсейвер, иначе их не видно (1.6.6, решено пользователем 26.12)."""
        from .saver import wake
        for c, tv, _pw in self._all():
            if dev is None or dev == tv["id"]:
                self.hass.async_create_background_task(wake(self.hass, c, tv["id"], True), "arctv_saver")

    def message(self, text: str, color: str | None, dev: str | None) -> bool:
        """Строка внизу экрана там, где сейчас Lampa. True — хоть одному телевизору ушло."""
        self._show_screens(dev)
        ok = False
        for tv_id, s in self.slots.items():
            if (dev is None or dev == tv_id) and self.connected(tv_id):
                s.cmds.append({"id": os.urandom(6).hex(), "cmd": "msg", "v": {"text": text, "color": color if color in COLORS else ""}, "till": time.monotonic() + 30})
                s.wake.set()
                ok = True
        return ok

    # ----- плагин -----
    def _give(self, s: Slot) -> dict | None:
        now = time.monotonic()
        if s.door_seq != self.door["seq"] and now - s.door_at > 2:   # пока плагин не подтвердил — повторяем
            s.door_at = now
            d = self.door
            return {"id": f"d{d['seq']}", "cmd": "door", "v": {"on": d["on"], "st": d["st"], "at": d["at"], "cam": bool(self.camera),
                                                               "open": bool(self.scripts.get("open")), "hangup": bool(self.scripts.get("hangup"))}}
        while s.cmds:
            x = s.cmds.pop(0)
            if x.get("till", now) >= now:
                return {k: v for k, v in x.items() if k != "till"}
        r = s.req
        if not r or not r.offer or r.done.is_set() or time.monotonic() - r.sent_at < 1:
            return None
        r.sent_at = time.monotonic()
        return {"id": r.id, "q": r.query, "force": r.force}

    async def poll(self, tv_id: str, ver: str = "", first: bool = False) -> dict:
        s = self.slot(tv_id)
        if first:   # Lampa только что открыли: идёт звонок — показать, старый конец звонка — не нужен
            s.door_seq = 0 if self.door["on"] else self.door["seq"]
            s.door_at = 0.0
            r = s.req   # Lampa загрузилась заново сразу после того, как открыла поиск, — открыть его ещё раз (1.8.3)
            if r and r.status == "opened" and not r.redone and time.monotonic() - r.sent_at < 40:
                r.redone, r.sent_at, s.hidden, s.seen = True, time.monotonic(), False, time.monotonic()
                _LOGGER.warning("ArcTV: Lampa перезагрузилась после поиска «%s» — открываю поиск снова", r.query)
                return {"id": r.id, "q": r.query, "force": True}
        was = self.connected(tv_id)
        ver = ver[:20]
        if ver != s.ver:   # 1.8.4: Lampa могла проснуться из фона со старым плагином — это видно в журнале и у плеера
            s.ver = ver
            if s.ver != VERSION:
                _LOGGER.warning("ArcTV: на телевизоре %s старый плагин Lampa %s, нужен %s — закройте Lampa полностью и откройте снова",
                                next((x[1].get("name") for x in self._all() if x[1]["id"] == tv_id), None) or tv_id, s.ver or "без версии", VERSION)
            if was:
                self._changed(tv_id)
        s.hidden = False
        if tv_id not in self.known:
            self.known.add(tv_id)
            if self._store:
                self._store.async_delay_save(lambda: {"tvs": sorted(self.known)}, 5)
            for cb in list(self.on_new):
                cb(tv_id)
        s.waiting += 1
        if s.timer:
            s.timer.cancel()
            s.timer = None
        if not was:
            self._changed(tv_id)
        end = time.monotonic() + HOLD
        try:
            while True:
                s.wake.clear()
                out = self._give(s)
                left = end - time.monotonic()
                if out or left <= 0:
                    return out or {}
                try:
                    await asyncio.wait_for(s.wake.wait(), min(left, 5))
                except TimeoutError:
                    pass
        finally:
            s.waiting -= 1
            s.seen = time.monotonic()
            if not s.waiting:
                self._later(tv_id)

    def ack(self, tv_id: str, rid: str, state: str) -> None:
        s = self.slot(tv_id)
        s.seen = time.monotonic()
        if rid == f"d{self.door['seq']}":
            s.door_seq = self.door["seq"]
            s.door_at = 0.0
            return
        if rid.startswith("d") and rid[1:].isdigit():   # подтвердил прежнее состояние — новое отдать сразу
            s.door_at = 0.0
            s.wake.set()
            return
        fut = s.acks.get(rid)
        if fut and not fut.done():
            fut.set_result(state if state in ("ok", "no", "idle") else "error")
            return
        if state.startswith("again"):   # для журнала: чтобы видеть, что и когда закрывает поиск
            _LOGGER.warning("ArcTV: Lampa сама закрыла поиск (через %s с после открытия), открыт снова", state[5:8])
            return
        if s.req and s.req.id == rid and state in ("opened", "busy", "error"):
            s.req.set(state)


def clean_text(t: Any) -> str:
    """Одна строка без эмодзи: Tizen не показывает строку с ними (как в notify.js сервера)."""
    t = str(t or "")
    for rx, to in (("[\u2764\u2763\U0001F493-\U0001F49F]", "\u2665"), ("[\u2705\u2714]", "\u2713"), ("[\u274C\u2716]", "\u2717"), ("[\u2B50\U0001F31F]", "\u2605"),
                   ("[\U0001F600-\U0001F60A\U0001F642\U0001F917]", "\u263A"), ("[\U00010000-\U0010FFFF\uFE0E\uFE0F\u200D\u20E3]", "")):
        t = re.sub(rx, to, t)
    return re.sub(r"[\s\x00-\x1f\x7f]+", " ", t).strip()[:500]


def relay_message(hass: HomeAssistant, message: Any, title: Any = None, dev: str | None = None, color: str | None = None) -> bool:
    hub: LampaHub | None = hass.data.get(KEY)
    text = clean_text(message)
    head = clean_text(title)
    if head and head != "Home Assistant":
        text = f"{head}: {text}"
    return bool(hub and text) and hub.message(text, color, dev)


@callback
def _on_service(hass: HomeAssistant, event: Any) -> None:
    """Вызовы из автоматизаций: звонок домофона и служба notify.arctv (идут на сервер ArcTV мимо интеграции)."""
    domain, service = event.data.get("domain"), event.data.get("service")
    data = event.data.get("service_data") or {}
    if domain == "rest_command" and service == "arctv_doorbell":
        hass.data[KEY].door_event(str(data.get("event") or ""), str(data.get("reason") or ""))
    elif domain == "notify" and service == "arctv":
        extra = data.get("data") if isinstance(data.get("data"), dict) else {}
        relay_message(hass, data.get("message"), data.get("title"), None, extra.get("color"))


def cancel_search(hass: HomeAssistant, tv_id: str | None = None, pw: str | None = None) -> None:
    """Попросили другое приложение, канал или эфир — поиск больше не открываем."""
    hub: LampaHub | None = hass.data.get(KEY)
    if not hub:
        return
    if tv_id is None and pw:
        x = hub.by_power(pw)
        tv_id = x[1]["id"] if x else None
    if tv_id:
        hub.cancel(tv_id)


# ----- адреса для телевизора -----

def _local(ip: str | None) -> bool:
    try:
        return ipaddress.ip_address(ip or "").is_private
    except ValueError:
        return False


# Lampa на телевизоре — страница из файла (origin null): без этого заголовка браузер ответ не отдаст
HEADERS = {"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"}


class LampaJsView(HomeAssistantView):
    url = "/arctv/lampa.js"
    name = "arctv:lampa_js"
    requires_auth = False

    async def get(self, request: web.Request) -> web.Response:
        if not _local(request.remote):
            return web.Response(status=404)
        hass = request.app["hass"]
        path = os.path.join(os.path.dirname(__file__), "lampa.js")

        def _read() -> str:
            with open(path, encoding="utf-8") as f:
                return f.read()
        text = await hass.async_add_executor_job(_read)
        host = request.host if re.fullmatch(r"[\w.\-:\[\]]+", request.host or "") else ""
        text = text.replace("@BASE@", f"{request.scheme}://{host}").replace("@VERSION@", VERSION)
        return web.Response(text=text, content_type="application/javascript", charset="utf-8", headers=HEADERS)


class LampaPollView(HomeAssistantView):
    url = "/arctv/lampa/{what:poll|ack|state|door|frame.jpg}"
    name = "arctv:lampa_poll"
    requires_auth = False

    async def get(self, request: web.Request, what: str) -> web.Response:
        hub: LampaHub = request.app["hass"].data[KEY]
        tv = hub.by_ip(request.remote)
        if not tv:   # не наш телевизор — запросов не отдаём
            return web.Response(status=404, headers=HEADERS)
        tv_id = tv[1]["id"]
        if what == "frame.jpg":
            img = await hub.frame()
            return web.Response(body=img, content_type="image/jpeg", headers=HEADERS) if img else web.Response(status=404, headers=HEADERS)
        if what == "ack":
            hub.ack(tv_id, request.query.get("id", ""), request.query.get("s", ""))
            out: dict = {}
        else:
            out = await hub.poll(tv_id, request.query.get("v", ""), request.query.get("n") == "1")
        return web.Response(text=json.dumps(out, ensure_ascii=False), content_type="application/json", charset="utf-8", headers=HEADERS)

    async def post(self, request: web.Request, what: str) -> web.Response:
        hub: LampaHub = request.app["hass"].data[KEY]
        tv = hub.by_ip(request.remote)
        if not tv or what not in ("state", "door"):
            return web.Response(status=404, headers=HEADERS)
        if (request.content_length or 0) > 8192:
            return web.Response(status=413, headers=HEADERS)
        try:
            data = json.loads(await request.text())
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return web.Response(status=400, headers=HEADERS)
        if what == "door":
            cmd = data.get("cmd")
            err = await hub.door_cmd(cmd, data.get("at")) if cmd in ("open", "hangup") else "неизвестная кнопка"
            _LOGGER.info("ArcTV: домофон, %s с телевизора %s: %s", cmd, tv[1]["id"], err or "ок")
            return web.Response(status=409 if err else 200, text=json.dumps({"error": err} if err else {"ok": True}, ensure_ascii=False),
                                content_type="application/json", charset="utf-8", headers=HEADERS)
        hub.state(tv[1]["id"], data)
        return web.Response(text="{}", content_type="application/json", headers=HEADERS)


# ----- пульт в телефоне -----

@websocket_api.websocket_command({
    vol.Required("type"): "arctv/lampa_search",
    vol.Required("media_player"): str,
    vol.Required("query"): str,
    vol.Optional("force", default=False): bool,
})
@callback
def ws_search(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    """Подписка: присылает состояния поиска, пока он не закончится."""
    from homeassistant.auth.permissions.const import POLICY_CONTROL
    hub: LampaHub = hass.data[KEY]
    query = clean_query(msg["query"])
    x = hub.by_power(msg["media_player"])
    if not connection.user.permissions.check_entity(msg["media_player"], POLICY_CONTROL):
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Нет прав")
        return
    if not query:
        connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, "Пустой запрос")
        return
    if not x or not hub.can(x[1]):
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "На этом телевизоре Lampa нет")
        return
    connection.send_result(msg["id"])
    req = hub.search(*x, query, msg["force"])
    connection.subscriptions[msg["id"]] = req.subscribe(
        lambda status: connection.send_event(msg["id"], {"status": status, "query": query}))


async def async_setup_lampa(hass: HomeAssistant) -> None:
    if KEY in hass.data:
        return
    hub = hass.data[KEY] = LampaHub(hass)
    await hub.load()
    hass.http.register_view(LampaJsView())
    hass.http.register_view(LampaPollView())
    websocket_api.async_register_command(hass, ws_search)

    @callback
    def _heard(event: Any) -> None:
        _on_service(hass, event)
    hass.bus.async_listen(EVENT_CALL_SERVICE, _heard)
