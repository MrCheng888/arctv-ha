"""ArcTV: музыка с NAS на сетевом плеере (1.6.0, решено пользователем 26.12).

Плеер сам берёт исходный файл с NAS (DLNA), HA только говорит, какой. Такой плеер (dlna_dmr) помнит одну песню, поэтому список
держим здесь: песня кончилась — даём следующую. Остановили пультом или включили другое — список заканчивается сам.
Список хранится до перезапуска HA. Выбирает музыку карточка arctv-music-card: команды arctv/music/play, cmd, subscribe;
обложки — /api/arctv/art (телефон снаружи NAS не видит).
"""
from __future__ import annotations

import asyncio
from collections.abc import Callable
import ipaddress
import logging
import random
import re
import time
from typing import Any

from aiohttp import ClientError, ClientTimeout, web
import voluptuous as vol
from yarl import URL

from homeassistant.auth.permissions.const import POLICY_CONTROL
from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.const import EVENT_CALL_SERVICE
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.event import async_track_state_change_event

_LOGGER = logging.getLogger(__name__)
KEY = "arctv_music"
MAX = 1000            # песен в списке
TAIL = 8              # с, осталось меньше — песня доиграла, больше — её остановили
RESTART = 5           # с, «назад» после этого — в начало песни
START = 25            # с, ждём начала песни
FAILS = 3             # не включились подряд — остановиться
BUSY = ("playing", "buffering")
REPEAT = ("off", "all", "one")


class Queue:
    """Список одного плеера."""

    def __init__(self, hass: HomeAssistant, entity: str) -> None:
        self.hass, self.entity = hass, entity
        self.items: list[dict] = []
        self.order: list[int] = []
        self.pos = 0
        self.on = False
        self.shuffle = False
        self.repeat = "off"
        self._subs: list[Callable[[dict], None]] = []
        self._task: asyncio.Task | None = None
        self._switching = False
        self._seen = False              # песня пошла
        self._url: Any = None           # что играет плеер: сменилось не нами — включили другое
        self._pos0, self._t0 = 0.0, None   # свои часы: плеер место в песне сообщает не всегда
        async_track_state_change_event(hass, [entity], self._state)
        hass.bus.async_listen(EVENT_CALL_SERVICE, self._service)

    # ----- состояние -----
    def info(self) -> dict:
        it = self.items[self.order[self.pos]] if self.on and self.order else {}
        return {"on": self.on, "n": self.pos + 1 if self.on else 0, "count": len(self.order), "shuffle": self.shuffle,
                "repeat": self.repeat, "id": it.get("id", ""), "title": it.get("title", "")}

    def subscribe(self, cb: Callable[[dict], None]) -> Callable[[], None]:
        self._subs.append(cb)
        cb(self.info())
        return lambda: self._subs.remove(cb)

    def _tell(self) -> None:
        for cb in list(self._subs):
            cb(self.info())

    def _clock(self) -> float:
        return self._pos0 + (time.monotonic() - self._t0 if self._t0 is not None else 0)

    # ----- команды -----
    def play(self, items: list[dict], index: int, shuffle: bool) -> None:
        self.items = items[:MAX]
        index = min(max(index, 0), len(self.items) - 1)
        self.shuffle, self.repeat = shuffle, "off"
        self._arrange(index)
        self.on = True
        self._go()

    def _arrange(self, cur: int) -> None:
        """Порядок песен: по списку или вперемешку, текущая — первой."""
        rest = list(range(len(self.items)))
        if self.shuffle:
            rest.remove(cur)
            random.shuffle(rest)
            self.order, self.pos = [cur, *rest], 0
        else:
            self.order, self.pos = rest, cur

    def command(self, cmd: str, v: Any = None) -> bool:
        if not self.on:
            return False
        if cmd == "next":
            if not self._step(True):
                return False
        elif cmd == "prev":
            if self._clock() < RESTART and self.pos > 0:
                self.pos -= 1
            self._go()
        elif cmd == "stop":
            self.end()
            self.hass.async_create_task(self._call("media_stop"))
        elif cmd == "shuffle":
            cur = self.order[self.pos]
            self.shuffle = not self.shuffle if v is None else bool(v)
            self._arrange(cur)
            self._tell()
        elif cmd == "repeat":
            self.repeat = v if v in REPEAT else REPEAT[(REPEAT.index(self.repeat) + 1) % 3]
            self._tell()
        else:
            return False
        return True

    def end(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
        self.on = self._switching = self._seen = False
        self._tell()

    def _step(self, by_user: bool = False) -> bool:
        """Следующая песня. Список кончился — остановиться (кнопкой — ничего не делать)."""
        if self.repeat == "one" and not by_user:
            pass
        elif self.pos + 1 < len(self.order):
            self.pos += 1
        elif self.repeat == "all":
            if self.shuffle:
                random.shuffle(self.order)
            self.pos = 0
        else:
            if not by_user:
                self.end()
            return False
        self._go()
        return True

    async def _call(self, service: str, **data: Any) -> None:
        await self.hass.services.async_call("media_player", service, {"entity_id": self.entity, **data}, blocking=True)

    def _go(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
        self._switching, self._seen, self._pos0, self._t0 = True, False, 0.0, None
        self._tell()
        self._task = self.hass.async_create_background_task(self._start(), "arctv_music")

    async def _start(self) -> None:
        fails = 0
        await asyncio.sleep(0.25)   # быстро листают — включить только последнюю
        while self.on:
            it = self.items[self.order[self.pos]]
            try:
                async with asyncio.timeout(START):
                    await self._call("play_media", media_content_id=it["id"], media_content_type=it.get("type") or "music")
                    while (st := self.hass.states.get(self.entity)) is None or st.state not in BUSY:
                        await asyncio.sleep(0.1)
                self._url = st.attributes.get("media_content_id")
                self._t0, self._seen, self._switching = time.monotonic(), True, False
                self._tell()
                return
            except asyncio.CancelledError:
                raise
            except Exception as err:  # noqa: BLE001 — файл не открылся или плеер не ответил
                _LOGGER.warning("ArcTV: не включилась песня %s: %s", it.get("title"), err or type(err).__name__)
                fails += 1
            if fails >= FAILS or self.pos + 1 >= len(self.order):
                self._task = None
                self.end()
                return
            self.pos += 1
            self._tell()

    # ----- что делает плеер -----
    @callback
    def _service(self, event: Event) -> None:
        if not self.on or event.data.get("domain") != "media_player" or event.data.get("service") != "media_seek":
            return
        data = event.data.get("service_data") or {}
        ids = data.get("entity_id")
        if self.entity in (ids if isinstance(ids, list) else [ids]):
            self._pos0 = float(data.get("seek_position") or 0)
            self._t0 = time.monotonic() if self._t0 is not None else None

    @callback
    def _state(self, event: Event) -> None:
        if not self.on or self._switching or not self._seen:
            return
        new = event.data.get("new_state")
        state = new.state if new else "unavailable"
        if state in BUSY:
            url = new.attributes.get("media_content_id")
            if url and self._url and url != self._url:   # плеер занял кто-то другой
                self.end()
                return
            self._url = self._url or url
            if self._t0 is None:
                self._t0 = time.monotonic()
        elif state == "paused":
            self._pos0, self._t0 = self._clock(), None
        else:
            old = event.data.get("old_state")
            dur = float((old.attributes.get("media_duration") if old else 0) or 0)
            if state in ("idle", "on") and (not dur or dur - self._clock() < TAIL):
                self._step()
            else:
                self.end()


def _queue(hass: HomeAssistant, entity: str) -> Queue:
    queues = hass.data[KEY]
    if entity not in queues:
        queues[entity] = Queue(hass, entity)
    return queues[entity]


def _check(hass: HomeAssistant, connection: Any, msg: dict) -> bool:
    ent = msg["media_player"]
    if not connection.user.permissions.check_entity(ent, POLICY_CONTROL):
        connection.send_error(msg["id"], websocket_api.ERR_UNAUTHORIZED, "Нет прав")
    elif not ent.startswith("media_player.") or hass.states.get(ent) is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "Нет такого плеера")
    else:
        return True
    return False


@websocket_api.websocket_command({
    vol.Required("type"): "arctv/music/play",
    vol.Required("media_player"): str,
    vol.Required("items"): vol.All([{vol.Required("id"): vol.All(str, vol.Match(r"^media-source://")), vol.Optional("type"): str,
                                     vol.Optional("title"): str}], vol.Length(min=1, max=MAX)),
    vol.Optional("index", default=0): int,
    vol.Optional("shuffle", default=False): bool,
})
@callback
def ws_play(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    if _check(hass, connection, msg):
        _queue(hass, msg["media_player"]).play(msg["items"], msg["index"], msg["shuffle"])
        connection.send_result(msg["id"])


@websocket_api.websocket_command({
    vol.Required("type"): "arctv/music/cmd",
    vol.Required("media_player"): str,
    vol.Required("cmd"): vol.In(["next", "prev", "stop", "shuffle", "repeat"]),
    vol.Optional("v"): vol.Any(bool, str),
})
@callback
def ws_cmd(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    if _check(hass, connection, msg):
        connection.send_result(msg["id"], {"ok": _queue(hass, msg["media_player"]).command(msg["cmd"], msg.get("v"))})


@websocket_api.websocket_command({vol.Required("type"): "arctv/music/subscribe", vol.Required("media_player"): str})
@callback
def ws_subscribe(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    if _check(hass, connection, msg):
        connection.send_result(msg["id"])
        connection.subscriptions[msg["id"]] = _queue(hass, msg["media_player"]).subscribe(
            lambda info: connection.send_event(msg["id"], info))


class ArtView(HomeAssistantView):
    """Обложка с NAS: только вошедшим в HA, только картинки MiniDLNA из домашней сети."""

    url = "/api/arctv/art"
    name = "api:arctv:art"

    async def get(self, request: web.Request) -> web.Response:
        try:
            url = URL(request.query.get("u", ""))
            ok = (url.scheme == "http" and ipaddress.ip_address(url.host or "").is_private and not ipaddress.ip_address(url.host).is_loopback
                  and re.fullmatch(r"/AlbumArt/[\w-]+\.(jpg|png)", url.path))
        except ValueError:
            ok = False
        if not ok:
            return web.Response(status=404)
        try:
            async with async_get_clientsession(request.app["hass"]).get(url.with_query(None), timeout=ClientTimeout(total=10), allow_redirects=False) as r:
                if r.status != 200 or not r.content_type.startswith("image/") or (r.content_length or 0) > 8_000_000:
                    return web.Response(status=404)
                return web.Response(body=await r.read(), content_type=r.content_type, headers={"Cache-Control": "private, max-age=604800"})
        except (ClientError, TimeoutError):
            return web.Response(status=502)


async def async_setup_music(hass: HomeAssistant) -> None:
    if KEY in hass.data:
        return
    hass.data[KEY] = {}
    hass.http.register_view(ArtView())
    for cmd in (ws_play, ws_cmd, ws_subscribe):
        websocket_api.async_register_command(hass, cmd)
