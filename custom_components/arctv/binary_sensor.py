"""ArcTV: на связи ли телевизоры и NAS, ошибка обновления на сервере."""
from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .entity import ArcTVServerEntity, ArcTVTvEntity, add_tvs_when_new


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    async_add_entities([ArcTVUpdateProblem(c), ArcTVNasOnline(c)])
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVTvOnline(c, tv)])


class ArcTVTvOnline(ArcTVTvEntity, BinarySensorEntity):
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY

    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, "online")

    @property
    def is_on(self) -> bool:
        return bool(self.tv.get("online"))


class ArcTVUpdateProblem(ArcTVServerEntity, BinarySensorEntity):
    _attr_device_class = BinarySensorDeviceClass.PROBLEM

    def __init__(self, coordinator) -> None:
        super().__init__(coordinator, "update_problem")

    @property
    def is_on(self) -> bool:
        return bool(self.srv.get("error"))

    @property
    def extra_state_attributes(self) -> dict:
        return {"error": self.srv.get("error") or None}


class ArcTVNasOnline(ArcTVServerEntity, BinarySensorEntity):
    _attr_device_class = BinarySensorDeviceClass.CONNECTIVITY

    def __init__(self, coordinator) -> None:
        super().__init__(coordinator, "nas_online")

    @property
    def is_on(self) -> bool | None:
        nas = self.srv.get("nas") or {}
        return bool(nas.get("on")) if nas.get("configured") else None

    @property
    def extra_state_attributes(self) -> dict:
        return {"nas_version": (self.srv.get("nas") or {}).get("ver") or None}
