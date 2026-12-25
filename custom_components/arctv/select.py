"""ArcTV: список «Аpps» — открыть приложение телевизора (1.2.25).

Решено пользователем 25.12: кнопка питания у медиаплеера только включает и выключает; под ней (имя «Аpps» с русской
«А» — встаёт первым) — список приложений. Выбор открывает приложение, телевизор выключен — сначала включится.
Пока ничего не выбрано — пусто; выбранное показывается, пока телевизор не выключат. Только Tizen (Спальня).
Кнопка «АrcTV» убрана — «Наталкин кинозал» первый пункт списка.
1.2.21: пока телевизор включён, раз в 10 с спрашиваем у него, что на экране (REST Tizen) — переключили пультом,
список это покажет. Только что выбранное держим до 60 с, пока приложение открывается.
1.2.22 (решено пользователем 25.12): приложение не из списка — «Другое», приложений на экране нет — «Прямой эфир».
«Прямой эфир» можно выбрать — открытое приложение закроется (1.2.23); «Другое» только показывает.
1.2.23: выбрали приложение и ушли пультом — список покажет это, не дожидаясь 60 с (см. _poll).
1.2.25: выбрали при выключенном телевизоре, а он за 60 с не включился — список снова пустой.
"""
from __future__ import annotations

from homeassistant.components.select import SelectEntity
from homeassistant.core import Event, HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.event import async_track_state_change_event, async_track_time_interval
import time
from datetime import timedelta

from . import ArcTVConfigEntry
from .entity import ArcTVTvEntity, add_tvs_when_new
from .tvapps import LIVE, OTHER, current_app, live_fast

ARCTV = "Наталкин кинозал"
APPS = [ARCTV, "YouTube", "Lampa", "Plex", "OTT Player", "Smart IPTV", "XSMART"]   # порядок — как просил пользователь
OPTIONS = [*APPS, LIVE, OTHER]
OFF = ("off", "standby", "unavailable", "unknown")


async def async_setup_entry(hass: HomeAssistant, entry: ArcTVConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    c = entry.runtime_data
    from homeassistant.helpers import entity_registry as er
    reg = er.async_get(hass)
    orsay = {t["id"] for t in (c.data or {}).get("tvs", []) if "orsay" in str(t.get("ver") or "").lower()}
    for e in list(er.async_entries_for_config_entry(reg, entry.entry_id)):
        if e.domain == "select" and e.unique_id.endswith("_apps") and e.unique_id[:-5] in orsay:
            reg.async_remove(e.entity_id)   # на Orsay приложения не запустить — списка нет совсем
    add_tvs_when_new(entry, c, async_add_entities,
                     lambda tv: [] if "orsay" in str(tv.get("ver") or "").lower() else [ArcTVAppSelect(c, tv)])


class ArcTVAppSelect(ArcTVTvEntity, SelectEntity):
    _domain = "select"
    _attr_icon = "mdi:apps"
    _attr_options = OPTIONS

    def __init__(self, coordinator, tv) -> None:
        super().__init__(coordinator, tv, "apps")
        self._sel: str | None = None
        self._watch: str | None = None
        self._sel_at = 0.0
        self._before: str | None = None   # что было на экране до выбора
        self._live_task = None
        self._busy = False

    @property
    def _power(self) -> str | None:
        return (getattr(self.coordinator, "power", None) or {}).get(self.tv_id)

    @property
    def available(self) -> bool:
        return super().available and bool(self._power) and "orsay" not in str(self.tv.get("ver") or "").lower()

    @property
    def current_option(self) -> str | None:
        return self._sel

    async def async_added_to_hass(self) -> None:
        await super().async_added_to_hass()
        self._track()
        self.async_on_remove(async_track_time_interval(self.hass, self._poll, timedelta(seconds=10)))

    async def _poll(self, _now=None) -> None:
        """Что открыто на экране — раз в 10 с, пока телевизор включён."""
        pw = self._power
        st = self.hass.states.get(pw) if pw else None
        if not st or st.state in OFF:
            # выключен: выбранное держим, пока он включается (до 60 с), потом список пустой
            if self._sel and time.monotonic() - self._sel_at >= 60:
                self._sel = None
                self._sel_at = 0.0
                self.async_write_ha_state()
            return
        if self._busy:
            return
        self._busy = True
        try:
            now = await current_app(self.hass, pw, APPS)
        finally:
            self._busy = False
        st = self.hass.states.get(pw)
        if now is None or not st or st.state in OFF:
            return   # не узнали или уже выключили (список очистит _track)
        if now == self._sel:
            self._sel_at = 0.0   # выбранное открылось — дальше показываем, что есть
            return
        passed = time.monotonic() - self._sel_at
        if self._sel and self._sel_at and passed < 60:
            # только что выбрали: на экране ещё прежнее, или прежнее закрылось, а новое не открылось
            if self._before is None or now == self._before or (now == LIVE and passed < 20):
                return
        self._sel = now
        self._sel_at = 0.0
        self.async_write_ha_state()

    @callback
    def _handle_coordinator_update(self) -> None:
        self._track()
        super()._handle_coordinator_update()

    @callback
    def _track(self) -> None:
        """Телевизор выключили — список снова пустой."""
        pw = self._power
        if not pw or pw == self._watch or not self.hass:
            return
        self._watch = pw

        @callback
        def _changed(event: Event) -> None:
            new = event.data.get("new_state")
            if self._sel and (new is None or new.state in OFF):
                self._sel = None
                self.async_write_ha_state()
        self.async_on_remove(async_track_state_change_event(self.hass, [pw], _changed))

    async def async_select_option(self, option: str) -> None:
        from homeassistant.exceptions import HomeAssistantError
        from .intents import _entity, launch_app, start_arctv
        tv = self.tv
        if not tv:
            raise HomeAssistantError("ArcTV: телевизор не найден")
        if option == OTHER:   # это не приложение, открывать нечего
            self.async_write_ha_state()
            raise HomeAssistantError("ArcTV: «Другое» только показывает, что открыто приложение не из списка")
        if self._live_task and not self._live_task.done():
            self._live_task.cancel()   # передумали: то, что откроют сейчас, закрывать не надо
        self._before = self._sel
        self._sel = option
        self._sel_at = time.monotonic()
        self.async_write_ha_state()
        if option == ARCTV:
            await start_arctv(self.hass, self.tv_id, _entity(self.hass, self.tv_id))
            return
        if option == LIVE:
            pw = self._power
            st = self.hass.states.get(pw) if pw else None
            if not st:
                raise HomeAssistantError("ArcTV: не настроено питание (ArcTV → Настроить)")
            if st.state in OFF:
                await self.hass.services.async_call("media_player", "turn_on", {"entity_id": pw}, blocking=True)
            self._live_task = self.hass.async_create_background_task(live_fast(self.hass, pw), "arctv_live")
            return
        text = await launch_app(self.hass, self.coordinator, tv, option)
        if text.endswith("не запустить") or "нет приложения" in text:
            self._sel = None
            self.async_write_ha_state()
            raise HomeAssistantError(f"ArcTV: {text}")
