"""ArcTV: уведомления — строка внизу экрана на одном телевизоре или на всех (с флажком «Уведомления»)."""
from __future__ import annotations

from homeassistant.components.notify import NotifyEntity
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .coordinator import ArcTVError
from .entity import ArcTVServerEntity, ArcTVTvEntity, add_tvs_when_new


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    async_add_entities([ArcTVNotifyAll(c)])
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVNotifyTv(c, tv)])


async def _send(coordinator, message: str, title: str | None, dev: str | None) -> None:
    try:
        await coordinator.api.notify(message, title, dev)
    except (ArcTVError, Exception) as err:  # noqa: BLE001 — показать ошибку в HA
        raise HomeAssistantError(f"ArcTV: уведомление не отправлено: {err}") from err


class ArcTVNotifyAll(ArcTVServerEntity, NotifyEntity):
    _domain = "notify"
    _attr_entity_registry_visible_default = False   # скрыт: только для автоматизаций (1.0.18)
    def __init__(self, coordinator) -> None:
        super().__init__(coordinator, "notify_all")

    async def async_send_message(self, message: str, title: str | None = None) -> None:
        await _send(self.coordinator, message, title, None)


class ArcTVNotifyTv(ArcTVTvEntity, NotifyEntity):
    _domain = "notify"
    _attr_entity_registry_visible_default = False
    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, "notify")

    async def async_send_message(self, message: str, title: str | None = None) -> None:
        await _send(self.coordinator, message, title, self.tv_id)
