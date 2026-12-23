"""ArcTV: телевизоры и сервер ArcTV в Home Assistant (наблюдение, уведомления)."""
from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant

from .const import CONF_KEY, CONF_URL
from .coordinator import ArcTVApi, ArcTVCoordinator

PLATFORMS = [Platform.MEDIA_PLAYER, Platform.SENSOR, Platform.BINARY_SENSOR, Platform.NOTIFY]

type ArcTVConfigEntry = ConfigEntry[ArcTVCoordinator]


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry) -> bool:
    api = ArcTVApi(hass, entry.data[CONF_URL], entry.data.get(CONF_KEY))
    coordinator = ArcTVCoordinator(hass, api)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_create_background_task(hass, coordinator.listen(), "arctv_listen")
    entry.async_on_unload(coordinator.stop)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ArcTVConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
