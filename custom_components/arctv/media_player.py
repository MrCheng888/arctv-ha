"""ArcTV: телевизор как медиаплеер (пока только для просмотра — управление будет вторым шагом)."""
from __future__ import annotations

from homeassistant.components.media_player import MediaPlayerEntity, MediaPlayerState, MediaType
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .entity import ArcTVTvEntity, add_tvs_when_new, tv_mode


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVPlayer(c, tv)])


class ArcTVPlayer(ArcTVTvEntity, MediaPlayerEntity):
    _domain = "media_player"
    _attr_name = None
    _attr_media_image_remotely_accessible = False

    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, None)

    @property
    def state(self) -> MediaPlayerState:
        m = tv_mode(self.tv)
        if m == "off":
            return MediaPlayerState.OFF
        if m == "paused":
            return MediaPlayerState.PAUSED
        if m in ("live", "archive"):
            return MediaPlayerState.PLAYING
        return MediaPlayerState.ON

    @property
    def media_content_type(self) -> str | None:
        """Канал — только когда он есть (в меню и при выключенном ТВ — пусто, 1.0.20)."""
        return MediaType.CHANNEL if self.tv.get("ch") and tv_mode(self.tv) not in ("off", "menu", "cams") else None

    @property
    def media_channel(self) -> str | None:
        return self.tv.get("ch") if self.media_content_type else None

    @property
    def media_title(self) -> str | None:
        t = self.tv
        if not self.media_content_type:
            return None
        return t.get("prog") or t.get("ch") or None

    @property
    def app_name(self) -> str | None:
        return "ArcTV" if self.tv.get("online") else None

    @property
    def media_image_url(self) -> str | None:
        return self.tv.get("logo") or None

    @property
    def extra_state_attributes(self) -> dict:
        t = self.tv
        return {"arctv_mode": tv_mode(t), "lag_minutes": t.get("lag")}
