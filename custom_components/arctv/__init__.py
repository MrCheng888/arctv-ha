"""ArcTV: телевизоры и сервер ArcTV в Home Assistant (наблюдение, уведомления)."""
from __future__ import annotations

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .const import CONF_KEY, CONF_URL, DOMAIN, SERVER_ID
from .coordinator import ArcTVApi, ArcTVCoordinator
from .watch import WatchLog

_LOGGER = logging.getLogger(__name__)

PLATFORMS = [Platform.MEDIA_PLAYER, Platform.SENSOR, Platform.BINARY_SENSOR, Platform.NOTIFY, Platform.BUTTON]

type ArcTVConfigEntry = ConfigEntry[ArcTVCoordinator]


@callback
def _migrate_entity_ids(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """1.0.12 → 1.0.13: коды сущностей с префиксом arctv_ (media_player.kukhnia → media_player.arctv_kukhnia,
    sensor.server_arctv_x → sensor.arctv_server_x)."""
    reg = er.async_get(hass)
    for ent in er.async_entries_for_config_entry(reg, entry.entry_id):
        domain, obj = ent.entity_id.split(".", 1)
        if obj.startswith("arctv_"):
            continue
        new_obj = "arctv_server_" + obj[len("server_arctv_"):] if obj.startswith("server_arctv_") else "arctv_" + obj
        new_id = f"{domain}.{new_obj}"
        if reg.async_get(new_id) is None:
            reg.async_update_entity(ent.entity_id, new_entity_id=new_id)
            _LOGGER.info("ArcTV: %s → %s", ent.entity_id, new_id)
    # 1.0.20 (решено пользователем 24.12): уведомления больше не скрываем — карточку «Уведомители» HA показывает
    # всё равно (с пометкой «Скрыто»), а заголовок карточки — название домена в HA, его не поменять.
    # Снять скрытие, поставленное интеграцией в 1.0.18 (скрытое самим пользователем — не трогаем).
    for ent in er.async_entries_for_config_entry(reg, entry.entry_id):
        if ent.domain == "notify" and ent.hidden_by == er.RegistryEntryHider.INTEGRATION:
            reg.async_update_entity(ent.entity_id, hidden_by=None)


async def _options_changed(hass: HomeAssistant, entry: ArcTVConfigEntry) -> None:
    """Изменили «Настроить» (питание телевизоров) — перезагрузить интеграцию."""
    await hass.config_entries.async_reload(entry.entry_id)


def _tv_id(device: dr.DeviceEntry) -> str | None:
    for dom, ident in device.identifiers:
        if dom == DOMAIN:
            return ident
    return None


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry) -> bool:
    _migrate_entity_ids(hass, entry)
    api = ArcTVApi(hass, entry.data[CONF_URL], entry.data.get(CONF_KEY))
    coordinator = ArcTVCoordinator(hass, api)
    await coordinator.async_config_entry_first_refresh()
    entry.runtime_data = coordinator
    coordinator.power = dict(entry.options.get("power") or {})   # 1.1.1: питание ТВ — объект другой интеграции
    entry.async_on_unload(entry.add_update_listener(_options_changed))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    # Телевизор удалён или запрещён на сервере — убрать его устройство (и сущности) из HA.
    # Только по успешному ответу сервера: сервер не отвечает — ничего не трогаем.
    @callback
    def _prune() -> None:
        data = coordinator.data or {}
        if not coordinator.last_update_success or not isinstance(data.get("tvs"), list):
            return
        ids = {t["id"] for t in data["tvs"]}
        devreg = dr.async_get(hass)
        for device in dr.async_entries_for_config_entry(devreg, entry.entry_id):
            tv = _tv_id(device)
            if tv and tv != SERVER_ID and tv not in ids:
                _LOGGER.info("ArcTV: телевизора %s больше нет на сервере — устройство удалено", device.name)
                devreg.async_remove_device(device.id)

    _prune()
    entry.async_on_unload(coordinator.async_add_listener(_prune))

    # Версия ПО устройства (1.0.20): HA берёт sw_version только при создании устройства — после обновления
    # приложения на ТВ / сервера на странице устройства оставалась старая. Обновляем сами при изменении.
    @callback
    def _versions() -> None:
        data = coordinator.data or {}
        if not coordinator.last_update_success:
            return
        vers = {t["id"]: t.get("ver") for t in data.get("tvs") or [] if t.get("ver")}
        if coordinator.server.get("version"):
            vers[SERVER_ID] = coordinator.server.get("version")
        devreg = dr.async_get(hass)
        for device in dr.async_entries_for_config_entry(devreg, entry.entry_id):
            v = vers.get(_tv_id(device) or "")
            if v and device.sw_version != v:
                devreg.async_update_device(device.id, sw_version=v)

    _versions()
    entry.async_on_unload(coordinator.async_add_listener(_versions))

    # Журнал: «смотрят канал», когда канал продержался больше минуты
    watch = WatchLog(hass, coordinator)
    entry.async_on_unload(coordinator.async_add_listener(watch.update))
    entry.async_on_unload(watch.stop)

    entry.async_create_background_task(hass, coordinator.listen(), "arctv_listen")
    entry.async_on_unload(coordinator.stop)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ArcTVConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


async def async_remove_config_entry_device(hass: HomeAssistant, entry: ArcTVConfigEntry, device: dr.DeviceEntry) -> bool:
    """Кнопка «Удалить» в HA: только для телевизора, которого нет на сервере (иначе он появится снова)."""
    tv = _tv_id(device)
    if tv is None or tv == SERVER_ID:
        return False
    return entry.runtime_data.tv(tv) is None
