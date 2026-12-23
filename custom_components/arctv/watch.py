"""ArcTV: запись в журнал активности «смотрят канал», когда канал продержался больше минуты.

Сам датчик «Канал» в журнал не пишется (исключён в настройке журнала), чтобы листание каналов
не засоряло журнал. Канал закрытой группы приложение сообщает как меню — сюда он не попадает.
"""
from __future__ import annotations

from typing import Any

from homeassistant.components.logbook import async_log_entry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.event import async_call_later

from .const import DOMAIN
from .coordinator import ArcTVCoordinator

HOLD_SEC = 60


class WatchLog:
    def __init__(self, hass: HomeAssistant, coordinator: ArcTVCoordinator) -> None:
        self.hass = hass
        self.c = coordinator
        self.cur: dict[str, str] = {}        # tv_id → канал, который сейчас отслеживаем
        self.timers: dict[str, Any] = {}

    @staticmethod
    def _playing(tv: dict[str, Any]) -> str:
        if tv.get("online") and tv.get("mode") in ("live", "archive") and tv.get("ch"):
            return tv["ch"]
        return ""

    @callback
    def update(self) -> None:
        for tv in (self.c.data or {}).get("tvs", []):
            tid, ch = tv["id"], self._playing(tv)
            if self.cur.get(tid) == ch:
                continue
            self.cur[tid] = ch
            if tid in self.timers:
                self.timers.pop(tid)()
            if ch:
                self.timers[tid] = async_call_later(self.hass, HOLD_SEC, self._fire_cb(tid, ch))

    def _fire_cb(self, tid: str, ch: str):
        @callback
        def _fire(_now) -> None:
            self.timers.pop(tid, None)
            tv = self.c.tv(tid)
            if not tv or self._playing(tv) != ch:
                return
            prog = tv.get("prog") or ""
            msg = f"смотрят «{ch}»" + (f" — {prog}" if prog else "")
            ent = er.async_get(self.hass).async_get_entity_id("media_player", DOMAIN, f"{tid}_player")
            async_log_entry(self.hass, tv.get("name") or tid, msg, DOMAIN, ent)
        return _fire

    @callback
    def stop(self) -> None:
        for cancel in self.timers.values():
            cancel()
        self.timers.clear()
