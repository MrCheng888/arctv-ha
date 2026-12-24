"""ArcTV: телевизор как медиаплеер.

1.0.12 — только просмотр. 1.1.1 — управление (решено пользователем 24.12), для приложений 1.1.1+:
- пауза / продолжить, стоп — выйти в меню;
- ⏮ / ⏭ — передачи, как треки в музыке: ⏮ дальше 30 с от начала — в начало текущей, иначе — в начало
  предыдущей; ⏭ — начало следующей (догнали эфир — эфир);
- ползунок — место внутри текущей передачи (длина — передача по программе, у каналов без программы — час);
- «Обзор медиа» — группы и каналы этого телевизора (как на экране, без закрытых групп), нажатие включает канал;
- play_media: канал по номеру или названию (media_content_type: channel, media_content_id: «206» или «HGTV»).
Следующий / предыдущий канал, «В эфир», «В меню» — отдельные кнопки (button.py).
Включить / выключить и громкость (1.1.2) — если в «Настроить» выбран объект телевизора из другой интеграции (Samsung):
команда уходит ему; громкость и «без звука» показываются его же.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote, unquote

from homeassistant.components.media_player import (
    BrowseMedia,
    MediaClass,
    MediaPlayerEntity,
    MediaPlayerEntityFeature as F,
    MediaPlayerState,
    MediaType,
)
import asyncio
import logging

from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.event import async_track_state_change_event
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.entity_platform import AddEntitiesCallback

from . import ArcTVConfigEntry
from .const import TIZEN_APP_ID
from .entity import ArcTVTvEntity, add_tvs_when_new, send_command, tv_mode

_LOGGER = logging.getLogger(__name__)
OFF_STATES = ("off", "standby", "unavailable", "unknown")

ROOT = "arctv://root"
GROUP = "arctv://g/"     # + номер группы
CHAN = "arctv://ch/"     # + группа / ключ канала (оба через quote)


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVPlayer(c, tv)])


def _ts(sec: float) -> datetime:
    return datetime.fromtimestamp(sec, tz=timezone.utc)


class ArcTVPlayer(ArcTVTvEntity, MediaPlayerEntity):
    _domain = "media_player"
    _attr_name = None
    _attr_media_image_remotely_accessible = False

    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, None)

    # ----- состояние -----

    @property
    def state(self) -> MediaPlayerState:
        m = tv_mode(self.tv)
        if m == "off":
            # 1.1.3: приложение не запущено, но сам телевизор включён (по объекту питания) — «вкл»: иначе HA
            # прячет громкость в карточке (замечание пользователя 24.12)
            ps = self._pstate()
            if ps and ps.state not in OFF_STATES:
                return MediaPlayerState.ON
            return MediaPlayerState.OFF
        if m == "paused":
            return MediaPlayerState.PAUSED
        if m in ("live", "archive"):
            return MediaPlayerState.PLAYING
        return MediaPlayerState.ON

    def _watching(self) -> bool:
        return tv_mode(self.tv) in ("live", "archive", "paused") and bool(self.tv.get("ch"))

    @property
    def _power(self) -> str | None:
        """Объект питания телевизора из другой интеграции («Настроить», 1.1.1) или None."""
        return (getattr(self.coordinator, "power", None) or {}).get(self.tv_id)

    # Громкость (1.1.2) — тоже у объекта питания: что он умеет (Samsung — шаг и «без звука»), то и у ArcTV
    VOLUME = F.VOLUME_SET | F.VOLUME_STEP | F.VOLUME_MUTE

    def _pstate(self):
        return self.hass.states.get(self._power) if self._power and self.hass else None

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        if self._power:
            @callback
            def _changed(_event: Event) -> None:
                self.async_write_ha_state()   # громкость / вкл-выкл у Samsung изменились — показать
            self.async_on_remove(async_track_state_change_event(self.hass, [self._power], _changed))

    @property
    def volume_level(self) -> float | None:
        s = self._pstate()
        return s.attributes.get("volume_level") if s else None

    @property
    def is_volume_muted(self) -> bool | None:
        s = self._pstate()
        return s.attributes.get("is_volume_muted") if s else None

    async def async_set_volume_level(self, volume: float) -> None:
        """Уровень громкости. Orsay (Кухня) по UPnP часто отвечает «Action Failed» (501, проверено 24.12) —
        тогда шагами: столько нажатий «громче» / «тише», сколько процентов разница (не больше 30)."""
        try:
            await self._power_call("volume_set", volume_level=volume)
            return
        except Exception as err:  # noqa: BLE001 — Samsung отдаёт ошибку UPnP своим типом
            s = self._pstate()
            cur = s.attributes.get("volume_level") if s else None
            if cur is None:
                raise
            _LOGGER.debug("ArcTV: уровень громкости не принят (%s) — шагами", err)
        steps = round((volume - float(cur)) * 100)
        svc = "volume_up" if steps > 0 else "volume_down"
        for _ in range(min(abs(steps), 30)):
            await self._power_call(svc)
            await asyncio.sleep(0.15)

    async def async_volume_up(self) -> None:
        await self._power_call("volume_up")

    async def async_volume_down(self) -> None:
        await self._power_call("volume_down")

    async def async_mute_volume(self, mute: bool) -> None:
        await self._power_call("volume_mute", is_volume_muted=mute)

    @property
    def supported_features(self) -> F:
        t = self.tv
        base = F.TURN_ON | F.TURN_OFF if self._power else F(0)
        s = self._pstate()
        if s and s.state not in ("off", "unavailable", "unknown"):
            base |= F(int(s.attributes.get("supported_features") or 0)) & self.VOLUME
        if not (t.get("online") and t.get("ctl")):
            return base
        f = base | F.PLAY_MEDIA | F.BROWSE_MEDIA
        if self._watching():
            f |= F.PAUSE | F.PLAY | F.STOP
            if t.get("arch"):
                f |= F.PREVIOUS_TRACK | F.NEXT_TRACK
                if t.get("ps") and t.get("pe"):
                    f |= F.SEEK
        return f

    @property
    def media_content_type(self) -> str | None:
        """Канал — только когда он есть (в меню и при выключенном ТВ — пусто, 1.0.20)."""
        return MediaType.CHANNEL if self._watching() else None

    @property
    def media_channel(self) -> str | None:
        return self.tv.get("ch") if self._watching() else None

    @property
    def media_title(self) -> str | None:
        if not self._watching():
            return None
        t = self.tv
        return t.get("prog") or t.get("ch") or None

    @property
    def app_name(self) -> str | None:
        return "ArcTV" if self.tv.get("online") else None

    @property
    def media_image_url(self) -> str | None:
        return (self.tv.get("logo") or None) if self._watching() else None

    # ползунок: длина — передача; место — момент показа минус её начало
    @property
    def media_duration(self) -> int | None:
        t = self.tv
        return t["pe"] - t["ps"] if self._watching() and t.get("ps") and t.get("pe") else None

    @property
    def media_position(self) -> int | None:
        t = self.tv
        if self.media_duration is None:
            return None
        if t.get("paused") and t.get("pos"):
            return max(0, t["pos"] - t["ps"])
        return 0   # отсчёт от «точки ноль» (media_position_updated_at): HA сам прибавляет прошедшее время

    @property
    def media_position_updated_at(self) -> datetime | None:
        t = self.tv
        if self.media_duration is None:
            return None
        if t.get("paused") and t.get("pos"):
            return _ts(t["pos"])
        # показ идёт: место(сейчас) = сейчас + off − ps → 0 в момент ps − off (атрибуты не меняются, пока смотрят)
        return _ts(t["ps"] - (t.get("off") or 0))

    @property
    def extra_state_attributes(self) -> dict:
        t = self.tv
        return {"arctv_mode": tv_mode(t), "lag_minutes": t.get("lag")}

    # ----- управление -----

    async def _cmd(self, cmd: str, **args: Any) -> None:
        await send_command(self.coordinator, self.tv_id, cmd, **args)

    async def _power_call(self, service: str, **data: Any) -> None:
        ent = self._power
        if not ent:
            raise HomeAssistantError("ArcTV: для этого телевизора не выбран объект питания (ArcTV → Настроить)")
        if self.hass.states.get(ent) is None:
            raise HomeAssistantError(f"ArcTV: объект питания {ent} не найден")
        await self.hass.services.async_call("media_player", service, {"entity_id": ent, **data}, blocking=True)

    def _tizen(self) -> bool:
        """Tizen (не Orsay) — приложение можно запустить через интеграцию Samsung."""
        return "orsay" not in str(self.tv.get("ver") or "").lower()

    async def async_turn_on(self) -> None:
        """Включить (1.1.4): выключен — включить (Samsung; Tizen — Wake on LAN через автоматизацию) и на Tizen
        запустить ArcTV; уже включён, а ArcTV не запущено — только запустить (просьба пользователя 24.12).
        Ожидание и запуск — в фоне: кнопка в HA не висит, пока телевизор просыпается."""
        s = self._pstate()
        was_off = s is None or s.state in OFF_STATES
        if was_off:
            await self._power_call("turn_on")
        if self._tizen() and not self.tv.get("online"):
            self.hass.async_create_background_task(self._start_app(was_off), "arctv_start_app")

    async def _start_app(self, was_off: bool) -> None:
        if was_off:
            for _ in range(45):   # ждём, пока Samsung увидит включённый телевизор (WOL + загрузка)
                await asyncio.sleep(1)
                s = self._pstate()
                if s and s.state not in OFF_STATES:
                    break
            else:
                _LOGGER.info("ArcTV: %s не включился за 45 с — приложение не запускаем", self.tv.get("name"))
                return
            await asyncio.sleep(4)   # телевизор ещё загружает домашний экран
        try:
            await self._launch_app()
        except HomeAssistantError as err:
            _LOGGER.warning("%s", err)

    async def _launch_app(self) -> None:
        for attempt in range(3):
            try:
                await self._power_call("play_media", media_content_type="app", media_content_id=TIZEN_APP_ID)
                return
            except Exception as err:  # noqa: BLE001
                _LOGGER.debug("ArcTV: запуск приложения, попытка %s: %s", attempt + 1, err)
                await asyncio.sleep(3)
        raise HomeAssistantError("ArcTV: не удалось запустить приложение на телевизоре")

    async def async_turn_off(self) -> None:
        await self._power_call("turn_off")

    async def async_media_pause(self) -> None:
        await self._cmd("pause")

    async def async_media_play(self) -> None:
        await self._cmd("play")

    async def async_media_stop(self) -> None:
        await self._cmd("menu")

    _prev_at = 0.0
    _prev_ps = 0

    async def async_media_previous_track(self) -> None:
        """⏮ как в музыке. Приложение решает по месту показа (> 30 с от начала — в начало текущей), но сразу после
        перехода телевизор считает место с запасом в десятки секунд (проверено 24.12 на Спальне: через 6 с после
        перехода — «40 с от начала»), и второе нажатие снова вело в начало текущей. Поэтому: второе нажатие в пределах
        30 с после первого (та же передача) — переходим в её последнюю секунду и сразу ⏮ → начало предыдущей."""
        import time
        t = self.tv
        now = time.monotonic()
        ps = int(t.get("ps") or 0)
        if ps and self._prev_ps == ps and now - self._prev_at < 30:
            await self._cmd("seek", t=ps - 1)
            await self._cmd("prev")
            self._prev_at, self._prev_ps = 0.0, 0
            return
        await self._cmd("prev")
        self._prev_at, self._prev_ps = now, ps

    async def async_media_next_track(self) -> None:
        await self._cmd("next")

    async def async_media_seek(self, position: float) -> None:
        t = self.tv
        if not t.get("ps"):
            raise HomeAssistantError("ArcTV: нет данных о передаче — перематывать некуда")
        await self._cmd("seek", t=int(t["ps"] + max(0, position)))

    async def async_play_media(self, media_type: str, media_id: str, **kwargs: Any) -> None:
        mid = str(media_id or "").strip()
        if mid.startswith(CHAN):
            g, _, ck = mid[len(CHAN):].partition("/")
            await self._cmd("ch", ck=unquote(ck), g=unquote(g) or None)
            return
        if not mid:
            raise HomeAssistantError("ArcTV: не указан канал")
        if mid.isdigit():
            await self._cmd("ch", n=mid)
        else:
            await self._cmd("ch", name=mid)

    # ----- обзор медиа: группы → каналы -----

    async def async_browse_media(self, media_content_type: str | None = None, media_content_id: str | None = None) -> BrowseMedia:
        data = await self.coordinator.api.tree(self.tv_id)
        groups = data.get("groups") or []
        name = self.tv.get("name") or "ArcTV"
        if media_content_id and media_content_id.startswith(GROUP):
            try:
                i = int(media_content_id[len(GROUP):])
                g = groups[i]
            except (ValueError, IndexError) as err:
                raise HomeAssistantError("ArcTV: группа не найдена — обновите обзор") from err
            gq = quote(g["name"], safe="")
            children = [
                BrowseMedia(
                    media_class=MediaClass.CHANNEL, media_content_id=f"{CHAN}{gq}/{quote(c[3], safe='')}",
                    media_content_type=MediaType.CHANNEL, title=f"{c[0]} {c[1]}", can_play=True, can_expand=False,
                    thumbnail=c[2] or None,
                )
                for c in g["ch"]
            ]
            return BrowseMedia(
                media_class=MediaClass.DIRECTORY, media_content_id=media_content_id, media_content_type="",
                title=g["name"], can_play=False, can_expand=True, children=children, children_media_class=MediaClass.CHANNEL,
            )
        if not groups:
            raise HomeAssistantError("ArcTV: список каналов ещё не получен — включите приложение на телевизоре (1.1.1+)")
        children = [
            BrowseMedia(
                media_class=MediaClass.DIRECTORY, media_content_id=f"{GROUP}{i}", media_content_type="",
                title=f"{g['name']} ({len(g['ch'])})", can_play=False, can_expand=True,
            )
            for i, g in enumerate(groups)
        ]
        return BrowseMedia(
            media_class=MediaClass.DIRECTORY, media_content_id=ROOT, media_content_type="", title=name,
            can_play=False, can_expand=True, children=children, children_media_class=MediaClass.DIRECTORY,
        )
