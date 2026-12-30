"""ArcTV: телевизоры и сервер ArcTV в Home Assistant (наблюдение, уведомления)."""
from __future__ import annotations

import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import device_registry as dr, entity_registry as er

from .const import CONF_KEY, CONF_LAMPA_TVS, CONF_URL, DOMAIN, SERVER_ID
from .coordinator import ArcTVApi, ArcTVCoordinator
from .watch import WatchLog

_LOGGER = logging.getLogger(__name__)

PLATFORMS = [Platform.MEDIA_PLAYER, Platform.SENSOR, Platform.BINARY_SENSOR, Platform.NOTIFY, Platform.BUTTON, Platform.SELECT]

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
    # 1.4.0: телевизоры только с Lampa — в общем списке голосовых команд, питание — сам выбранный объект
    from .intents import lampa_tv_id
    coordinator.lampa_tvs = {lampa_tv_id(e): e for e in entry.options.get(CONF_LAMPA_TVS) or [] if e not in coordinator.power.values()}
    coordinator.power.update(coordinator.lampa_tvs)
    from .lampa import async_setup_lampa   # 1.3.0: поиск в Lampa; до сущностей — плееру Lampa нужен список телевизоров
    await async_setup_lampa(hass)
    from .music import async_setup_music   # 1.6.0: музыка с NAS на сетевом плеере
    await async_setup_music(hass)
    from .radio import async_setup_radio   # 1.6.5: станции из Music Assistant
    async_setup_radio(hass)
    from .const import CONF_TORR, CONF_TORR_TVS
    from .torr import async_setup_torr   # 1.9.0: фильмы с TorrServer на старых Samsung — короткое оглавление MKV
    entry.async_on_unload(await async_setup_torr(hass, entry.options.get(CONF_TORR), entry.options.get(CONF_TORR_TVS)))
    entry.async_on_unload(entry.add_update_listener(_options_changed))
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    # Телевизор удалён или запрещён на сервере — убрать его устройство (и сущности) из HA.
    # Только по успешному ответу сервера: сервер не отвечает — ничего не трогаем.
    @callback
    def _prune() -> None:
        data = coordinator.data or {}
        if not coordinator.last_update_success or not isinstance(data.get("tvs"), list):
            return
        ids = {t["id"] for t in data["tvs"]} | set(coordinator.lampa_tvs)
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
        devices = dr.async_entries_for_config_entry(devreg, entry.entry_id)
        server = next((d for d in devices if _tv_id(d) == SERVER_ID), None)
        for device in devices:
            tv = _tv_id(device) or ""
            v = vers.get(tv)
            if v and device.sw_version != v:
                devreg.async_update_device(device.id, sw_version=v)
            # телевизор «через» сервер ArcTV (1.1.21: via_device_id вместо устаревшего via_device в DeviceInfo)
            if server and tv and tv != SERVER_ID and device.via_device_id != server.id:
                devreg.async_update_device(device.id, via_device_id=server.id)

    _versions()
    entry.async_on_unload(coordinator.async_add_listener(_versions))

    # 1.2.14: когда менялся экран ArcTV — для снятия скринсейвера Orsay перед командами (entity._wake_saver)
    from .entity import track_activity
    track_activity(coordinator)
    entry.async_on_unload(coordinator.async_add_listener(lambda: track_activity(coordinator)))

    # Журнал: «смотрят канал», когда канал продержался больше минуты
    watch = WatchLog(hass, coordinator)
    entry.async_on_unload(coordinator.async_add_listener(watch.update))
    entry.async_on_unload(watch.stop)

    # Голосовые команды Assist (1.2.0): команды ArcTV и файл фраз custom_sentences/ru/arctv.yaml (каналы — с ТВ)
    from datetime import timedelta
    from homeassistant.helpers.event import async_call_later, async_track_time_interval
    from .intents import SentencesWriter, async_setup_intents
    async_setup_intents(hass)
    from .const import CONF_DOOR_CAMERA, CONF_DOOR_HANGUP, CONF_DOOR_OPEN
    hass.data["arctv_lampa"].camera = entry.options.get(CONF_DOOR_CAMERA) or ""
    hass.data["arctv_lampa"].scripts = {"open": entry.options.get(CONF_DOOR_OPEN) or "", "hangup": entry.options.get(CONF_DOOR_HANGUP) or ""}
    writer = SentencesWriter(hass)

    async def _sentences(_now=None) -> None:
        try:
            await writer.refresh()
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("ArcTV: фразы Assist не записаны: %s", err)
    entry.async_on_unload(async_call_later(hass, 20, _sentences))
    entry.async_on_unload(async_track_time_interval(hass, _sentences, timedelta(minutes=10)))

    entry.async_create_background_task(hass, coordinator.listen(), "arctv_listen")
    entry.async_on_unload(coordinator.stop)
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ArcTVConfigEntry) -> bool:
    return await hass.config_entries.async_unload_platforms(entry, PLATFORMS)


# 1.1.14: без async_remove_config_entry_device — кнопки «Удалить устройство» на странице телевизора нет (просьба
# пользователя 24.12). Удалённые или запрещённые на сервере телевизоры интеграция убирает сама (_prune).
