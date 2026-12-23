"""ArcTV: общее для сущностей — устройства «Сервер ArcTV» и телевизоры."""
from __future__ import annotations

from typing import Any

from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN, SERVER_ID
from .coordinator import ArcTVCoordinator


def server_device(coordinator: ArcTVCoordinator) -> DeviceInfo:
    return DeviceInfo(
        identifiers={(DOMAIN, SERVER_ID)}, name="Сервер ArcTV", manufacturer="ArcTV",
        model="Сервер (дополнение Home Assistant)", sw_version=coordinator.server.get("version") or None,
    )


class ArcTVServerEntity(CoordinatorEntity[ArcTVCoordinator]):
    _attr_has_entity_name = True

    def __init__(self, coordinator: ArcTVCoordinator, key: str) -> None:
        super().__init__(coordinator)
        self._attr_translation_key = key
        self._attr_unique_id = f"{SERVER_ID}_{key}"
        self._attr_device_info = server_device(coordinator)

    @property
    def srv(self) -> dict[str, Any]:
        return self.coordinator.server


class ArcTVTvEntity(CoordinatorEntity[ArcTVCoordinator]):
    _attr_has_entity_name = True

    def __init__(self, coordinator: ArcTVCoordinator, tv: dict[str, Any], key: str | None) -> None:
        super().__init__(coordinator)
        self.tv_id = tv["id"]
        if key:
            self._attr_translation_key = key
        self._attr_unique_id = f"{self.tv_id}_{key or 'player'}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, self.tv_id)}, name=tv.get("name") or self.tv_id, manufacturer="Samsung",
            model=tv.get("model") or None, sw_version=tv.get("ver") or None, via_device=(DOMAIN, SERVER_ID),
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

    _check()
    entry.async_on_unload(coordinator.async_add_listener(_check))
