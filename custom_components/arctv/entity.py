"""ArcTV: общее для сущностей — устройства «Сервер ArcTV» и телевизоры."""
from __future__ import annotations

from typing import Any

from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity
from homeassistant.util import slugify

from .const import DOMAIN, SERVER_ID
from .coordinator import ArcTVCoordinator


def server_device(coordinator: ArcTVCoordinator) -> DeviceInfo:
    return DeviceInfo(
        identifiers={(DOMAIN, SERVER_ID)}, name="Сервер ArcTV", manufacturer="ArcTV",
        model="Сервер (дополнение Home Assistant)", sw_version=coordinator.server.get("version") or None,
    )


# Коды сущностей: домен.arctv_<устройство>_<что> (1.0.13) — чтобы исключения журнала по шаблону
# (sensor.arctv_*_channel и т. п.) не задевали чужие сущности
OBJ = {
    "channel": "channel", "program": "program", "mode": "mode", "lag": "behind_live", "watch_today": "watch_time_today",
    "server": "server", "app_version": "app_version", "last_seen": "last_seen", "online": "online", "notify": "notification",
    "version": "server_version", "nas_version": "nas_version", "playlist_updated": "playlist_updated",
    "epg_updated": "program_guide_updated", "channels": "channels", "nas_sync": "last_sync_to_nas",
    "update_problem": "update_error", "nas_online": "nas_online", "notify_all": "notification_to_all_tvs",
    "start_app": "start_app", "apps": "apps", "ch_next": "next_channel", "ch_prev": "previous_channel", "to_live": "to_live", "to_menu": "to_menu",
}


class ArcTVServerEntity(CoordinatorEntity[ArcTVCoordinator]):
    _attr_has_entity_name = True
    _domain = ""

    def __init__(self, coordinator: ArcTVCoordinator, key: str) -> None:
        super().__init__(coordinator)
        if self._domain:
            self.entity_id = f"{self._domain}.arctv_server_{OBJ.get(key, key)}"
        self._attr_translation_key = key
        self._attr_unique_id = f"{SERVER_ID}_{key}"
        self._attr_device_info = server_device(coordinator)

    @property
    def srv(self) -> dict[str, Any]:
        return self.coordinator.server


class ArcTVTvEntity(CoordinatorEntity[ArcTVCoordinator]):
    _attr_has_entity_name = True
    _domain = ""

    def __init__(self, coordinator: ArcTVCoordinator, tv: dict[str, Any], key: str | None) -> None:
        super().__init__(coordinator)
        self.tv_id = tv["id"]
        if self._domain:
            dev = slugify(tv.get("name") or self.tv_id) or slugify(self.tv_id)
            self.entity_id = f"{self._domain}.arctv_{dev}" + (f"_{OBJ.get(key, key)}" if key else "")
        if key:
            self._attr_translation_key = key
        self._attr_unique_id = f"{self.tv_id}_{key or 'player'}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, self.tv_id)}, name=tv.get("name") or self.tv_id, manufacturer="Samsung",
            model=tv.get("model") or None, sw_version=tv.get("ver") or None,   # связь с сервером — via_device_id в __init__._versions (1.1.21)
        )

    @property
    def tv(self) -> dict[str, Any]:
        return self.coordinator.tv(self.tv_id) or {}

    @property
    def available(self) -> bool:
        return super().available and self.coordinator.tv(self.tv_id) is not None


def tv_mode(tv: dict[str, Any]) -> str:
    """off, menu, cams, live, archive, paused."""
    if not tv.get("online"):
        return "off"
    if tv.get("scr") == "cams":
        return "cams"
    if tv.get("mode") in ("live", "archive"):
        return "paused" if tv.get("paused") else tv["mode"]
    return "menu"


def add_tvs_when_new(entry, coordinator: ArcTVCoordinator, async_add_entities, make) -> None:
    """Сущности телевизоров: сразу и для новых телевизоров, когда они появятся на сервере."""
    known: set[str] = set()

    def _check() -> None:
        new = []
        for tv in (coordinator.data or {}).get("tvs", []):
            if tv["id"] not in known:
                known.add(tv["id"])
                new.extend(make(tv))
        if new:
            async_add_entities(new)

    def _check_all() -> None:
        # телевизор удалён / запрещён на сервере — забыть, чтобы после «Разрешить» создать заново
        if coordinator.last_update_success and "tvs" in (coordinator.data or {}):
            known.intersection_update(t["id"] for t in coordinator.data["tvs"])
        _check()

    _check()
    entry.async_on_unload(coordinator.async_add_listener(_check_all))


# 1.2.14: Orsay (Гостиная ES8000) — ArcTV долго стоит в меню → системный скринсейвер; канал, включённый по сети,
# играет под ним, а скринсейвер не уходит (пользователь 24.12; нажатие KEY_UP через remote Samsung его снимает).
# Перед командой, которая включает показ, если на Orsay экран ArcTV не менялся дольше SAVER_IDLE_S, — KEY_UP.
SAVER_IDLE_S = 120
SHOW_CMDS = {"ch", "play", "live", "seek", "chnext", "chprev", "prev", "next", "toggle"}


def track_activity(coordinator: ArcTVCoordinator) -> None:
    """Запомнить, когда у каждого ТВ последний раз менялось то, что на экране (вызывается при каждом обновлении)."""
    import time
    marks = coordinator.__dict__.setdefault("_screen_marks", {})
    for t in (coordinator.data or {}).get("tvs", []):
        key = (t.get("online"), t.get("scr"), t.get("mode"), t.get("paused"), t.get("chN"))
        old = marks.get(t["id"])
        if not old or old[0] != key:
            marks[t["id"]] = (key, time.monotonic())


async def _wake_saver(coordinator: ArcTVCoordinator, dev: str, cmd: str) -> bool:
    """True — команда уже выполнена кнопкой пульта (продолжить после долгой паузы), по сети слать не надо."""
    import asyncio
    import time
    if cmd not in SHOW_CMDS:
        return False
    t = coordinator.tv(dev) or {}
    mode = tv_mode(t)
    if "orsay" not in str(t.get("ver") or "").lower() or mode not in ("menu", "paused"):
        return False
    mark = coordinator.__dict__.get("_screen_marks", {}).get(dev)
    if not mark or time.monotonic() - mark[1] < SAVER_IDLE_S:
        return False
    pw = (getattr(coordinator, "power", None) or {}).get(dev) or ""
    remote = "remote." + pw.split(".", 1)[1] if pw.startswith("media_player.") else ""
    hass = coordinator.hass
    if not remote or hass.states.get(remote) is None:
        return False
    # меню — KEY_UP (проверено пользователем 24.12); долгая пауза — KEY_PLAY кнопкой пульта (предложение пользователя
    # 24.12): снимает скринсейвер и продолжает показ; не продолжил (кнопку съел скринсейвер) — дошлём по сети
    key = "KEY_PLAY" if mode == "paused" else "KEY_UP"
    try:
        await hass.services.async_call("remote", "send_command", {"entity_id": remote, "command": key}, blocking=True)
    except Exception:  # noqa: BLE001
        return False
    if mode != "paused":
        await asyncio.sleep(1)
        return False
    for _ in range(6):
        await asyncio.sleep(0.5)
        if not (coordinator.tv(dev) or {}).get("paused"):
            return cmd in ("play", "toggle")   # уже играет — «продолжить» выполнено
    return False


async def send_command(coordinator: ArcTVCoordinator, dev: str, cmd: str, **args: Any) -> None:
    """Команда телевизору (1.1.1); ошибка — понятным текстом в HA."""
    from homeassistant.exceptions import HomeAssistantError
    from .coordinator import ArcTVError
    if await _wake_saver(coordinator, dev, cmd):
        return
    if cmd in SHOW_CMDS:
        from .saver import wake   # Tizen
        await wake(coordinator.hass, coordinator, dev)
    try:
        await coordinator.api.command(dev, cmd, **args)
    except ArcTVError as err:
        raise HomeAssistantError(f"ArcTV: {err}") from err
    except Exception as err:  # noqa: BLE001
        raise HomeAssistantError(f"ArcTV: сервер не отвечает ({err})") from err
