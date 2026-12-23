"""ArcTV: датчики телевизоров и сервера."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from homeassistant.components.sensor import (
    SensorDeviceClass, SensorEntity, SensorEntityDescription, SensorStateClass,
)
from homeassistant.const import EntityCategory, UnitOfTime
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .entity import ArcTVServerEntity, ArcTVTvEntity, add_tvs_when_new, tv_mode


def _ts(ms: Any) -> datetime | None:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc) if ms else None


@dataclass(frozen=True, kw_only=True)
class ArcTVSensorDescription(SensorEntityDescription):
    value: Callable[[dict[str, Any]], Any]


TV_SENSORS: tuple[ArcTVSensorDescription, ...] = (
    ArcTVSensorDescription(key="channel", translation_key="channel", value=lambda t: t.get("ch") or None),
    ArcTVSensorDescription(key="program", translation_key="program", value=lambda t: t.get("prog") or None),
    ArcTVSensorDescription(
        key="mode", translation_key="mode", device_class=SensorDeviceClass.ENUM,
        options=["off", "menu", "cams", "live", "archive", "paused"], value=tv_mode,
    ),
    ArcTVSensorDescription(
        key="lag", translation_key="lag", native_unit_of_measurement=UnitOfTime.MINUTES,
        device_class=SensorDeviceClass.DURATION, value=lambda t: t.get("lag"),
    ),
    ArcTVSensorDescription(
        key="watch_today", translation_key="watch_today", native_unit_of_measurement=UnitOfTime.MINUTES,
        device_class=SensorDeviceClass.DURATION, state_class=SensorStateClass.TOTAL_INCREASING,
        value=lambda t: t.get("today", 0),
    ),
    ArcTVSensorDescription(
        key="server", translation_key="server", device_class=SensorDeviceClass.ENUM, options=["primary", "backup"],
        entity_category=EntityCategory.DIAGNOSTIC, value=lambda t: t.get("srv") or None,
    ),
    ArcTVSensorDescription(
        key="app_version", translation_key="app_version", entity_category=EntityCategory.DIAGNOSTIC,
        value=lambda t: t.get("ver") or None,
    ),
    ArcTVSensorDescription(
        key="last_seen", translation_key="last_seen", device_class=SensorDeviceClass.TIMESTAMP,
        entity_category=EntityCategory.DIAGNOSTIC, value=lambda t: _ts(t.get("seen")),
    ),
)

SERVER_SENSORS: tuple[ArcTVSensorDescription, ...] = (
    ArcTVSensorDescription(
        key="version", translation_key="version", entity_category=EntityCategory.DIAGNOSTIC,
        value=lambda s: s.get("version") or None,
    ),
    ArcTVSensorDescription(
        key="nas_version", translation_key="nas_version", entity_category=EntityCategory.DIAGNOSTIC,
        value=lambda s: (s.get("nas") or {}).get("ver") or None,
    ),
    ArcTVSensorDescription(
        key="playlist_updated", translation_key="playlist_updated", device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda s: _ts(s.get("playlistAt")),
    ),
    ArcTVSensorDescription(
        key="epg_updated", translation_key="epg_updated", device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda s: _ts(s.get("epgAt")),
    ),
    ArcTVSensorDescription(
        key="channels", translation_key="channels", state_class=SensorStateClass.MEASUREMENT,
        value=lambda s: s.get("channels"),
    ),
    ArcTVSensorDescription(
        key="nas_sync", translation_key="nas_sync", device_class=SensorDeviceClass.TIMESTAMP,
        value=lambda s: _ts((s.get("nas") or {}).get("syncAt")),
    ),
)


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    async_add_entities(ArcTVServerSensor(c, d) for d in SERVER_SENSORS)
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVTvSensor(c, tv, d) for d in TV_SENSORS])


class ArcTVTvSensor(ArcTVTvEntity, SensorEntity):
    _domain = "sensor"
    entity_description: ArcTVSensorDescription

    def __init__(self, coordinator, tv, description: ArcTVSensorDescription) -> None:
        super().__init__(coordinator, tv, description.key)
        self.entity_description = description

    @property
    def native_value(self) -> Any:
        return self.entity_description.value(self.tv)


class ArcTVServerSensor(ArcTVServerEntity, SensorEntity):
    _domain = "sensor"
    entity_description: ArcTVSensorDescription

    def __init__(self, coordinator, description: ArcTVSensorDescription) -> None:
        super().__init__(coordinator, description.key)
        self.entity_description = description

    @property
    def native_value(self) -> Any:
        return self.entity_description.value(self.srv)
