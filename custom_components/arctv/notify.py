"""ArcTV: уведомления — строка внизу экрана на одном телевизоре или на всех (с флажком «Уведомления»)."""
from __future__ import annotations

import voluptuous as vol

from homeassistant.components.notify import NotifyEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv, entity_platform
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .coordinator import ArcTVError
from .entity import ArcTVServerEntity, ArcTVTvEntity, add_tvs_when_new


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    async_add_entities([ArcTVNotifyAll(c)])
    # arctv.send_message (1.0.19): то же, что notify.send_message, плюс цвет рамки; цели — эти же объекты notify
    entity_platform.async_get_current_platform().async_register_entity_service(
        "send_message",
        {
            vol.Required("message"): cv.string,
            vol.Optional("title"): cv.string,
            vol.Optional("color"): vol.In(COLORS),
        },
        "async_send_colored",
    )
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVNotifyTv(c, tv)])


COLORS = ["red", "yellow", "green", "blue"]   # без цвета — обычное (белая рамка)


def _record(entity) -> None:
    """Время последней отправки (состояние объекта) — и для arctv.send_message (1.0.20; notify.send_message HA отмечает сам)."""
    f = getattr(entity, "_async_record_notification", None)   # HA новых версий
    if f:
        f()
        return
    f = getattr(entity, "_NotifyEntity__set_state", None)        # HA 2024–2026.2: внутренний метод NotifyEntity
    if f:
        from homeassistant.util import dt as dt_util
        f(dt_util.utcnow().isoformat())
        entity.async_write_ha_state()


async def _send(coordinator, message: str, title: str | None, dev: str | None, color: str | None = None) -> None:
    try:
        await coordinator.api.notify(message, title, dev, color)
    except (ArcTVError, Exception) as err:  # noqa: BLE001 — показать ошибку в HA
        raise HomeAssistantError(f"ArcTV: уведомление не отправлено: {err}") from err


class ArcTVNotifyAll(ArcTVServerEntity, NotifyEntity):
    _domain = "notify"
    def __init__(self, coordinator) -> None:
        super().__init__(coordinator, "notify_all")

    async def async_send_message(self, message: str, title: str | None = None) -> None:
        await _send(self.coordinator, message, title, None)

    async def async_send_colored(self, message: str, title: str | None = None, color: str | None = None) -> None:
        await _send(self.coordinator, message, title, None, color)
        _record(self)


class ArcTVNotifyTv(ArcTVTvEntity, NotifyEntity):
    _domain = "notify"
    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, "notify")

    async def async_send_message(self, message: str, title: str | None = None) -> None:
        await _send(self.coordinator, message, title, self.tv_id)

    async def async_send_colored(self, message: str, title: str | None = None, color: str | None = None) -> None:
        await _send(self.coordinator, message, title, self.tv_id, color)
        _record(self)
