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
    from homeassistant.helpers import entity_registry as er
    from .const import DOMAIN
    reg = er.async_get(hass)
    for e in list(er.async_entries_for_config_entry(reg, entry.entry_id)):
        if e.domain == "button" and e.unique_id.endswith("_start_app"):
            reg.async_remove(e.entity_id)   # 1.2.18: кнопка «АrcTV» заменена списком «Аpps»
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVButton(c, tv, k) for k in BUTTONS])   # «АrcTV» — убрана в 1.2.18 (список «Аpps»)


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


class ArcTVStartApp(ArcTVTvEntity, ButtonEntity):
    """Кнопка «ArcTV» — запустить приложение (1.1.5; с 1.1.10 «АrcTV» с русской «А» (U+0410): латинская A сортируется после кириллицы, кнопка была последней — просьба пользователя 24.12): у медиаплеера в карточке HA одна кнопка питания — у включённого телевизора она
    выключает, а запустить приложение нечем (замечание пользователя 24.12). Кнопка: телевизор выключен — включить
    и запустить; включён — запустить. Только Tizen с объектом питания («Настроить»)."""
    _domain = "button"
    _attr_icon = "mdi:television-play"

    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, "start_app")

    @property
    def available(self) -> bool:
        t = self.tv
        power = (getattr(self.coordinator, "power", None) or {}).get(self.tv_id)
        return super().available and bool(power) and "orsay" not in str(t.get("ver") or "").lower()

    async def async_press(self) -> None:
        from homeassistant.helpers import entity_registry as er
        from .const import DOMAIN
        ent = er.async_get(self.hass).async_get_entity_id("media_player", DOMAIN, f"{self.tv_id}_player")
        if not ent:
            return
        await self.hass.services.async_call("media_player", "turn_on", {"entity_id": ent}, blocking=True)
