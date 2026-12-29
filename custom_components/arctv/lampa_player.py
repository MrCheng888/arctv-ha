"""ArcTV: плеер Lampa (1.4.0) — что идёт в Lampa на телевизоре и управление (пауза, перемотка, серии, закрыть).

Появляется у телевизора, когда плагин Lampa (lampa.js) отозвался с него впервые. Громкость и питание — у телевизора.
От голосового помощника скрыт (как плееры ArcTV): голосом — команды ArcTV, иначе «пауза» спорила бы с музыкой.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.media_player import MediaPlayerEntity, MediaPlayerEntityFeature as F, MediaPlayerState, MediaType
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.util import dt as dt_util, slugify

from .const import DOMAIN
from .lampa import KEY, LampaHub
from .tvapps import OFF

ERR = {"no": "сейчас это недоступно", "idle": "в Lampa ничего не идёт", "timeout": "Lampa не отвечает", "error": "Lampa не выполнила команду"}


def title_of(p: dict) -> str:
    """«Мумия»; «Кухня, 2 сезон, 5 серия»."""
    t = p.get("t") or "Видео"
    if p.get("e"):
        t += (f", {p['s']} сезон" if p.get("s") else "") + f", {p['e']} серия"
    return t


def setup_lampa_players(hass: HomeAssistant, entry: Any, async_add_entities: Any) -> None:
    hub: LampaHub = hass.data[KEY]
    done: set[str] = set()

    @callback
    def _add(tv_id: str) -> None:
        x = next((x for x in hub._all() if x[1]["id"] == tv_id), None)
        if x and tv_id not in done:
            done.add(tv_id)
            async_add_entities([LampaPlayer(hub, x[1], x[2])])

    for tv_id in sorted(hub.known):
        _add(tv_id)
    hub.on_new.append(_add)
    entry.async_on_unload(lambda: hub.on_new.remove(_add))


class LampaPlayer(MediaPlayerEntity):
    _attr_has_entity_name = True
    _attr_name = "Lampa"
    _attr_should_poll = False
    _attr_media_image_remotely_accessible = False
    _attr_icon = "mdi:lightbulb-outline"

    def __init__(self, hub: LampaHub, tv: dict, pw: str) -> None:
        self.hub = hub
        self.tv_id = tv["id"]
        self._pw = pw
        name = tv.get("name") or self.tv_id
        self.entity_id = f"media_player.arctv_{slugify(name) or slugify(self.tv_id)}_lampa"
        self._attr_unique_id = f"{self.tv_id}_lampa"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, self.tv_id)}, name=name)
        self._pos: tuple[Any, int, datetime] | None = None

    async def async_added_to_hass(self) -> None:
        @callback
        def _upd(_event: Event | None = None) -> None:
            self.async_write_ha_state()
        self.async_on_remove(self.hub.listen(self.tv_id, _upd))
        self.async_on_remove(async_track_state_change_event(self.hass, [self._pw], _upd))
        e = er.async_get(self.hass).async_get(self.entity_id)
        if e and "should_expose" not in (e.options.get("conversation") or {}):   # впервые; дальше решает владелец
            try:
                from homeassistant.components.homeassistant.exposed_entities import async_expose_entity
                async_expose_entity(self.hass, "conversation", self.entity_id, False)
            except Exception:  # noqa: BLE001
                pass

    def _p(self) -> dict:
        st = self.hass.states.get(self._pw)
        return {} if st and st.state in OFF else self.hub.playing(self.tv_id)

    @property
    def state(self) -> MediaPlayerState:
        st = self.hass.states.get(self._pw)
        if (st and st.state in OFF) or not self.hub.connected(self.tv_id):
            return MediaPlayerState.OFF
        p = self._p()
        if not p:
            return MediaPlayerState.IDLE
        return MediaPlayerState.PAUSED if p["st"] == "paused" else MediaPlayerState.PLAYING

    @property
    def supported_features(self) -> F:
        p = self._p()
        if not p:
            return F(0)
        f = F.PLAY | F.PAUSE | F.STOP
        if p["dur"]:
            f |= F.SEEK
        if p["next"]:
            f |= F.NEXT_TRACK
        if p["prev"]:
            f |= F.PREVIOUS_TRACK
        return f

    @property
    def app_name(self) -> str | None:
        return "Lampa" if self.hub.connected(self.tv_id) else None

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Версия плагина, загруженного в Lampa на телевизоре (1.8.4)."""
        return {"plugin_version": self.hub.slot(self.tv_id).ver or None}

    @property
    def media_content_type(self) -> str | None:
        p = self._p()
        return None if not p else MediaType.TVSHOW if p["e"] else MediaType.MOVIE

    @property
    def media_title(self) -> str | None:
        p = self._p()
        return title_of(p) if p else None

    @property
    def media_series_title(self) -> str | None:
        p = self._p()
        return p["t"] or None if p.get("e") else None

    @property
    def media_season(self) -> str | None:
        return str(self._p()["s"]) if self._p().get("s") else None

    @property
    def media_episode(self) -> str | None:
        return str(self._p()["e"]) if self._p().get("e") else None

    @property
    def media_image_url(self) -> str | None:
        return self._p().get("img") or None

    @property
    def media_duration(self) -> int | None:
        return self._p().get("dur") or None

    def _place(self) -> tuple[Any, int, datetime] | None:
        p = self._p()
        if not p or not p["dur"]:
            self._pos = None
        elif not self._pos or self._pos[0] != p["at"]:   # новое сообщение плагина — новая точка отсчёта
            self._pos = (p["at"], p["pos"], dt_util.utcnow())
        return self._pos

    @property
    def media_position(self) -> int | None:
        x = self._place()
        return x[1] if x else None

    @property
    def media_position_updated_at(self) -> datetime | None:
        x = self._place()
        return x[2] if x else None

    async def _cmd(self, cmd: str, value: float | None = None) -> None:
        r = await self.hub.command(self.tv_id, cmd, value)
        if r != "ok":
            raise HomeAssistantError(f"Lampa: {ERR.get(r, r)}")

    async def async_media_pause(self) -> None:
        await self._cmd("pause")

    async def async_media_play(self) -> None:
        await self._cmd("play")

    async def async_media_stop(self) -> None:
        await self._cmd("stop")

    async def async_media_seek(self, position: float) -> None:
        await self._cmd("seek", position)

    async def async_media_next_track(self) -> None:
        await self._cmd("next")

    async def async_media_previous_track(self) -> None:
        await self._cmd("prev")
