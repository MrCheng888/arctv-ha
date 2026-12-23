"""ArcTV: кнопки телевизора (1.1.1) — следующий / предыдущий канал, в эфир, в меню.

Кнопки ⏮ / ⏭ медиаплеера заняты передачами (решено пользователем 24.12), поэтому каналы — отдельными кнопками.
"""
from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .entity import ArcTVTvEntity, add_tvs_when_new, send_command

BUTTONS = {"ch_next": ("chnext", "mdi:skip-next-circle-outline"), "ch_prev": ("chprev", "mdi:skip-previous-circle-outline"),
           "to_live": ("live", "mdi:broadcast"), "to_menu": ("menu", "mdi:view-grid-outline")}


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVButton(c, tv, k) for k in BUTTONS])


class ArcTVButton(ArcTVTvEntity, ButtonEntity):
    _domain = "button"

    def __init__(self, coordinator, tv, key: str) -> None:
        super().__init__(coordinator, tv, key)
        self._cmd, self._attr_icon = BUTTONS[key]

    @property
    def available(self) -> bool:
        t = self.tv
        return super().available and bool(t.get("online") and t.get("ctl"))

    async def async_press(self) -> None:
        await send_command(self.coordinator, self.tv_id, self._cmd)
