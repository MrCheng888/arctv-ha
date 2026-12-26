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
from .const import DOMAIN, TIZEN_APP_ID
from .entity import ArcTVTvEntity, add_tvs_when_new, send_command, tv_mode

_LOGGER = logging.getLogger(__name__)
OFF_STATES = ("off", "standby", "unavailable", "unknown")

ROOT = "arctv://root"
GROUP = "arctv://g/"     # + номер группы
CHAN = "arctv://ch/"     # + группа / ключ канала (оба через quote) — включить эфир
CHDIR = "arctv://cd/"    # + группа / ключ — папка канала: «Эфир» и дни архива
DAY = "arctv://day/"     # + группа / ключ / начало дня (с) — передачи дня
PROG = "arctv://p/"      # + группа / ключ / начало передачи (с) — с начала из архива
FAV = "Избранное"        # группа «Избранное» на ТВ — список «Источник» (решено пользователем 24.12)
DAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "вс"]


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    add_tvs_when_new(entry, c, async_add_entities, lambda tv: [ArcTVPlayer(c, tv)])
    from .lampa_player import setup_lampa_players   # 1.4.0: плеер Lampa
    setup_lampa_players(hass, entry, async_add_entities)


def _pad_square(data: bytes, size: int = 256, fill: float = 0.72) -> bytes:
    """Логотип — по центру прозрачного квадрата size×size, вписан в fill стороны (без обрезки)."""
    import io
    from PIL import Image
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    box = int(size * fill)
    im.thumbnail((box, box), Image.LANCZOS) if max(im.size) > box else None
    if max(im.size) < box:   # маленький — увеличить до рамки
        k = box / max(im.size)
        im = im.resize((max(1, int(im.width * k)), max(1, int(im.height * k))), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, ((size - im.width) // 2, (size - im.height) // 2), im)
    buf = io.BytesIO()
    out.save(buf, "PNG")
    return buf.getvalue()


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
        self.hass.data.setdefault(DOMAIN + "_players", {})[self.tv_id] = self   # для «Аpps» и голоса (1.2.18)
        if self._power:
            @callback
            def _changed(_event: Event) -> None:
                self.async_write_ha_state()   # громкость / вкл-выкл у Samsung изменились — показать
            self.async_on_remove(async_track_state_change_event(self.hass, [self._power], _changed))

    @property
    def volume_level(self) -> float | None:
        """1.1.17: после установки уровня 10 с показываем заданный — Samsung (Гостиная, Кухня) сообщает новый уровень
        с опозданием, и ползунок «отскакивал» назад, а потом медленно доезжал (замечание пользователя 24.12)."""
        import time
        s = self._pstate()
        cur = s.attributes.get("volume_level") if s else None
        tgt = getattr(self, "_vol_tgt", None)
        if tgt is not None:
            if time.monotonic() - self._vol_at < 10 and (cur is None or abs(float(cur) - tgt) > 0.005):
                return tgt
            self._vol_tgt = None
        return cur

    @property
    def is_volume_muted(self) -> bool | None:
        s = self._pstate()
        return s.attributes.get("is_volume_muted") if s else None

    async def async_set_volume_level(self, volume: float) -> None:
        """Уровень громкости. Orsay (Кухня) по UPnP часто отвечает «Action Failed» (501, проверено 24.12) —
        тогда шагами «громче» / «тише» с проверкой (_vol_steps)."""
        import time
        s = self._pstate()
        start = s.attributes.get("volume_level") if s else None
        self._vol_tgt, self._vol_at = round(float(volume), 2), time.monotonic()
        self.async_write_ha_state()
        if not getattr(self, "_vol_steps_only", False):
            try:
                await self._power_call("volume_set", volume_level=volume)
                return
            except Exception as err:  # noqa: BLE001 — Samsung отдаёт ошибку UPnP своим типом
                _LOGGER.debug("ArcTV: уровень громкости не принят (%s) — шагами", err)
                self._vol_steps_only = True   # Orsay / старые Samsung: дальше сразу шагами
        if start is None:
            self._vol_tgt = None
            raise HomeAssistantError("ArcTV: телевизор не сообщает громкость — уровень не поставить")
        # 1.1.18: шагами с проверкой. Гостиная (ES8000) часть нажатий теряет (24.12: 0,20 → 0,41 дошло до 0,29) —
        # жмём порциями, ждём, пока Samsung сообщит уровень, и добираем остаток. Идёт в фоне; новая установка
        # прерывает прежнюю.
        self._vol_gen = getattr(self, "_vol_gen", 0) + 1
        gen = self._vol_gen
        # 1.1.20: новая установка во время прежней — считаем от того, куда прежняя уже нажала (телевизор отрабатывает
        # нажатия с опозданием, и Samsung сообщает старый уровень), а не от сообщённого (замечание пользователя 24.12)
        est = getattr(self, "_vol_est", None)
        cur = est if est is not None and time.monotonic() - getattr(self, "_vol_est_at", 0) < 15 else round(float(start) * 100)
        self.hass.async_create_background_task(self._vol_steps(gen, round(float(volume) * 100), cur), "arctv_volume")

    def _vol_now(self) -> int | None:
        s = self._pstate()
        v = s.attributes.get("volume_level") if s else None
        return round(float(v) * 100) if v is not None else None

    async def _vol_settled(self, gen: int) -> int | None:
        """Уровень, когда телевизор отработал нажатия: сообщённый уровень не меняется 1,5 с (не дольше 6 с)."""
        import time
        last, since, t0 = self._vol_now(), time.monotonic(), time.monotonic()
        while gen == self._vol_gen and time.monotonic() - t0 < 6:
            await asyncio.sleep(0.5)
            now = self._vol_now()
            if now != last:
                last, since = now, time.monotonic()
            elif time.monotonic() - since >= 1.5:
                break
        return last

    async def _vol_steps(self, gen: int, target: int, cur: int) -> None:
        import time
        t0, pressed, rounds = time.monotonic(), 0, 0
        while gen == self._vol_gen and time.monotonic() - t0 < 40 and pressed < 80 and rounds < 4:
            diff = target - cur
            if diff == 0:
                break
            rounds += 1
            svc = "volume_up" if diff > 0 else "volume_down"
            for _ in range(min(abs(diff), 30)):   # одной серией: с паузой 0,3 с ES8000 не теряет нажатий (замер 24.12)
                if gen != self._vol_gen:
                    return
                try:
                    await self._power_call(svc)
                except Exception:  # noqa: BLE001
                    return
                pressed += 1
                cur += 1 if diff > 0 else -1
                cur = max(0, min(100, cur))
                self._vol_est, self._vol_est_at = cur, time.monotonic()
                self._vol_at = time.monotonic()
                await asyncio.sleep(0.3)
            now = await self._vol_settled(gen)   # что на самом деле — когда телевизор всё отработал
            if gen != self._vol_gen or now is None:
                return
            cur = now
            self._vol_est, self._vol_est_at = cur, time.monotonic()
            self._vol_at = time.monotonic()
        if gen == self._vol_gen:
            self._vol_est = None
            self._vol_at = time.monotonic() - 7   # ещё 3 с показываем заданный, потом — что сообщает Samsung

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
        if self._fav():
            f |= F.SELECT_SOURCE
        if self._watching():
            f |= F.PAUSE | F.PLAY   # без «Стоп» (1.1.12): в меню — кнопка «В меню»; меньше иконок в строке медиаплеера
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

    # ----- «Источник» — каналы «Избранного» (1.1.9) -----

    def _tree(self) -> list:
        c = getattr(self.coordinator, "trees", None) or {}
        return (c.get(self.tv_id) or (0, []))[1]

    def _fav(self) -> list:
        for g in self._tree():
            if g.get("name") == FAV:
                return g.get("ch") or []
        return []

    @property
    def source_list(self) -> list[str] | None:
        fav = self._fav()
        return [f"{c[0]} {c[1]}" for c in fav] or None

    @property
    def source(self) -> str | None:
        cur = self.tv.get("ch") if self._watching() else None
        return cur if cur and cur in (self.source_list or []) else None

    async def async_select_source(self, source: str) -> None:
        for c in self._fav():
            if f"{c[0]} {c[1]}" == source:
                await self._cmd("ch", ck=c[3], g=FAV)
                return
        raise HomeAssistantError(f"ArcTV: нет канала «{source}» в Избранном")

    async def _load_tree(self) -> list:
        import time
        data = await self.coordinator.api.tree(self.tv_id)
        groups = data.get("groups") or []
        if not hasattr(self.coordinator, "trees"):
            self.coordinator.trees = {}
        # 1.1.17: пустое дерево (ТВ только что обновили и он ещё не прислал каналы) — спросить снова через 30 с,
        # а не через 5 мин (Гостиная 24.12: после установки 1.1.5 у медиаплеера не было списка «Источник»)
        self.coordinator.trees[self.tv_id] = (time.monotonic() - (270 if not groups else 0), groups)
        old = getattr(self, "_fav_seen", None)
        self._fav_seen = [c[3] for g in groups if g.get("name") == FAV for c in (g.get("ch") or [])]
        if old is not None and old != self._fav_seen and self.hass:
            self.async_write_ha_state()   # «Обзор медиа» принёс новое Избранное — список «Источник» сразу
        return groups

    def _handle_coordinator_update(self) -> None:
        """Список «Избранного» берём с сервера раз в 5 минут (и при каждом «Обзоре медиа»)."""
        import time
        t = (getattr(self.coordinator, "trees", None) or {}).get(self.tv_id)
        if self.tv.get("ctl") and (t is None or time.monotonic() - t[0] > 300) and not getattr(self, "_tree_busy", False):
            self._tree_busy = True

            async def _go() -> None:
                try:
                    await self._load_tree()
                except Exception:  # noqa: BLE001
                    pass
                finally:
                    self._tree_busy = False
                    self.async_write_ha_state()
            self.hass.async_create_background_task(_go(), "arctv_tree")
        super()._handle_coordinator_update()

    @property
    def extra_state_attributes(self) -> dict:
        t = self.tv
        out = {"arctv_mode": tv_mode(t), "lag_minutes": t.get("lag")}
        return out

    # ----- логотипы (1.1.12): широкие логотипы провайдера HA вписывал в квадрат и обрезал (замечание пользователя
    # 24.12) — отдаём через себя: уменьшенный логотип по центру прозрачного квадрата -----

    _logo_cache: dict = {}

    async def _logo(self, url: str) -> tuple[bytes | None, str | None]:
        if not url:
            return None, None
        hit = ArcTVPlayer._logo_cache.get(url)
        if hit:
            return hit, "image/png"
        data, ctype = await self._async_fetch_image(url)
        if not data:
            return None, None
        try:
            png = await self.hass.async_add_executor_job(_pad_square, data)
        except Exception:  # noqa: BLE001 — не картинка / Pillow не смог — как есть
            return data, ctype
        if len(ArcTVPlayer._logo_cache) > 300:
            ArcTVPlayer._logo_cache.clear()
        ArcTVPlayer._logo_cache[url] = png
        return png, "image/png"

    async def async_get_media_image(self) -> tuple[bytes | None, str | None]:
        return await self._logo(self.media_image_url or "")

    async def async_get_browse_image(self, media_content_type: str, media_content_id: str, media_image_id: str | None = None) -> tuple[bytes | None, str | None]:
        return await self._logo(unquote(media_image_id or ""))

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
        """Включить (1.2.18): только питание (решено пользователем 25.12 — кнопка питания у всех телевизоров только
        включает и выключает; ArcTV и другие приложения — список «Аpps» под медиаплеером, голос)."""
        await self._power_call("turn_on")

    async def async_start_arctv(self) -> None:
        """Запустить ArcTV: выключен — включить (Samsung; Tizen — Wake on LAN через автоматизацию) и запустить
        (событие arctv_power_on → автоматизация «ArcTV контроль», ветка «Запуск ArcTV»); включён, а ArcTV не на
        связи — запустить. Ожидание и запуск — в фоне."""
        s = self._pstate()
        if s is None or s.state in OFF_STATES:
            self.hass.bus.async_fire("arctv_power_on", {"entity_id": self.entity_id, "tv": self.tv_id})
            await self._power_call("turn_on")
            return
        if self._tizen() and not self.tv.get("online"):
            self.hass.async_create_background_task(self._start_app(False), "arctv_start_app")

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
        if not was_off:
            from .saver import wake
            await wake(self.hass, self.coordinator, self.tv_id)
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
        if mid.startswith(PROG):   # передача из архива — с начала (решено пользователем 24.12)
            g, ck, st = mid[len(PROG):].split("/", 2)
            await self._cmd("ch", ck=unquote(ck), g=unquote(g) or None)
            await self._cmd("seek", t=int(st))
            return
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
        """Обзор: группы → каналы → «Эфир» и дни архива → передачи (1.1.9; эфир — с текущего места, передача — с начала)."""
        from homeassistant.util import dt as dt_util
        mid = media_content_id or ROOT
        name = self.tv.get("name") or "ArcTV"

        def node(cid: str, title: str, children=None, *, play=False, expand=True, cls=MediaClass.DIRECTORY, thumb=None, child_cls=None):
            # children_media_class = TRACK: HA показывает такие списки строками, а не сеткой (просьба пользователя 24.12);
            # у самих строк классы свои (папка, канал, передача) — значки остаются
            return BrowseMedia(media_class=cls, media_content_id=cid, media_content_type=MediaType.CHANNEL if play else "",
                               title=title, can_play=play, can_expand=expand, children=children, thumbnail=thumb,
                               children_media_class=MediaClass.TRACK if children is not None else None)

        if mid.startswith(CHDIR) or mid.startswith(DAY):
            is_day = mid.startswith(DAY)
            parts = mid[len(DAY if is_day else CHDIR):].split("/")
            gq, ckq = parts[0], parts[1]
            ck = unquote(ckq)
            data = await self.coordinator.api.progs(ck)
            progs = data.get("progs") or []
            title_ch = ck.split("|", 1)[-1]
            if is_day:
                d0 = int(parts[2])
                items = [p for p in progs if d0 <= p[0] < d0 + 86400]
                kids = [
                    node(f"{PROG}{gq}/{ckq}/{p[0]}", f"{dt_util.as_local(_ts(p[0])).strftime('%H:%M')} {p[2] or 'Без названия'}",
                         play=True, expand=False, cls=MediaClass.EPISODE)
                    for p in reversed(items)   # сверху — последние
                ]
                day = dt_util.as_local(_ts(d0))
                return node(mid, f"{title_ch} — {day.strftime('%d.%m')}", kids, child_cls=MediaClass.EPISODE)
            kids = [node(f"{CHAN}{gq}/{ckq}", "Эфир", play=True, expand=False, cls=MediaClass.CHANNEL)]
            today = dt_util.as_local(dt_util.utcnow()).date()
            starts: dict = {}
            for p in progs:
                loc = dt_util.as_local(_ts(p[0]))
                d = loc.date()
                if d not in starts:
                    starts[d] = int(loc.replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
            for d in sorted(starts, reverse=True):
                delta = (today - d).days
                label = "Сегодня" if delta == 0 else "Вчера" if delta == 1 else ""
                label = (label + ", " if label else "") + f"{DAYS[d.weekday()]} {d.strftime('%d.%m')}"
                kids.append(node(f"{DAY}{gq}/{ckq}/{starts[d]}", label))
            return node(mid, title_ch, kids)

        groups = await self._load_tree()
        if mid.startswith(GROUP):
            try:
                g = groups[int(mid[len(GROUP):])]
            except (ValueError, IndexError) as err:
                raise HomeAssistantError("ArcTV: группа не найдена — обновите обзор") from err
            gq = quote(g["name"], safe="")
            kids = [
                node(f"{CHDIR}{gq}/{quote(c[3], safe='')}", f"{c[0]} {c[1]}", play=False, expand=True,
                     cls=MediaClass.CHANNEL,
                     thumb=self.get_browse_image_url(MediaType.CHANNEL, "logo", quote(c[2], safe="")) if c[2] else None)
                for c in g["ch"]
            ]
            return node(mid, g["name"], kids, child_cls=MediaClass.CHANNEL)
        if not groups:
            raise HomeAssistantError("ArcTV: список каналов ещё не получен — включите приложение на телевизоре (1.1.1+)")
        kids = [node(f"{GROUP}{i}", f"{g['name']} ({len(g['ch'])})") for i, g in enumerate(groups)]
        return node(ROOT, name, kids, child_cls=MediaClass.DIRECTORY)
