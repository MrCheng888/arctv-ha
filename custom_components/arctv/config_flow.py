"""ArcTV: добавление интеграции — адрес сервера ArcTV (ключ — только если сервер не в дополнении HA)."""
from __future__ import annotations

import asyncio
from typing import Any

import aiohttp
import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers.selector import EntitySelector, EntitySelectorConfig

from .const import CONF_DOOR_CAMERA, CONF_DOOR_HANGUP, CONF_DOOR_OPEN, CONF_KEY, CONF_LAMPA_TVS, CONF_TORR, CONF_TORR_TVS, CONF_URL, DEFAULT_URL, DOMAIN
from .coordinator import ArcTVApi, ArcTVError
from .torr import parse_routes


class ArcTVConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return ArcTVOptionsFlow()

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            await self.async_set_unique_id("arctv_primary")
            self._abort_if_unique_id_configured()
            url = user_input[CONF_URL].strip().rstrip("/")
            key = (user_input.get(CONF_KEY) or "").strip()
            try:
                await ArcTVApi(self.hass, url, key).state()
            except ArcTVError as err:
                errors["base"] = "replica" if str(err).startswith("409") else "auth" if str(err).startswith("403") else "cannot_connect"
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
                errors["base"] = "cannot_connect"
            else:
                return self.async_create_entry(title="ArcTV", data={CONF_URL: url, CONF_KEY: key})
        schema = vol.Schema({
            vol.Required(CONF_URL, default=(user_input or {}).get(CONF_URL, DEFAULT_URL)): str,
            vol.Optional(CONF_KEY, default=""): str,
        })
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)


class ArcTVOptionsFlow(OptionsFlow):
    """«Настроить» (1.1.1): питание телевизора — его объект из другой интеграции (Samsung Smart TV).

    Медиаплеер ArcTV получает «Включить» / «Выключить» и передаёт их этому объекту (включение Tizen по сети —
    через автоматизацию Samsung «Устройство просят включить» → Wake on LAN). Поле — имя телевизора.
    """

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self.config_entry
        c = getattr(entry, "runtime_data", None)
        tvs = list(((c.data if c else None) or {}).get("tvs") or [])
        names = {tv["id"]: (tv.get("name") or tv["id"]) for tv in tvs}
        cur = dict(entry.options.get("power") or {})
        errors: dict[str, str] = {}
        torr = entry.options.get(CONF_TORR) or ""
        if user_input is not None:
            torr = (user_input.get(CONF_TORR) or "").strip()
            try:
                parse_routes(torr)
            except ValueError:
                errors[CONF_TORR] = "torr"
        if user_input is not None and not errors:
            power = {tid: user_input[n] for tid, n in names.items() if user_input.get(n)}
            return self.async_create_entry(data={**entry.options, "power": power, CONF_LAMPA_TVS: user_input.get(CONF_LAMPA_TVS) or [], CONF_TORR: torr,
                                                 CONF_TORR_TVS: user_input.get(CONF_TORR_TVS) or [],
                                                 **{k: user_input.get(k) or "" for k in (CONF_DOOR_CAMERA, CONF_DOOR_OPEN, CONF_DOOR_HANGUP)}})
        fields: dict[Any, Any] = {}
        for tid, n in names.items():
            fields[vol.Optional(n, description={"suggested_value": cur.get(tid)})] = EntitySelector(
                EntitySelectorConfig(domain="media_player")
            )
        fields[vol.Optional(CONF_LAMPA_TVS, description={"suggested_value": entry.options.get(CONF_LAMPA_TVS) or []})] = EntitySelector(
            EntitySelectorConfig(domain="media_player", multiple=True)
        )
        for key, domain in ((CONF_DOOR_CAMERA, "camera"), (CONF_DOOR_OPEN, "script"), (CONF_DOOR_HANGUP, "script")):
            fields[vol.Optional(key, description={"suggested_value": entry.options.get(key) or None})] = EntitySelector(
                EntitySelectorConfig(domain=domain)
            )
        fields[vol.Optional(CONF_TORR, description={"suggested_value": torr})] = str
        fields[vol.Optional(CONF_TORR_TVS, description={"suggested_value": entry.options.get(CONF_TORR_TVS) or []})] = EntitySelector(
            EntitySelectorConfig(domain="media_player", multiple=True)
        )
        schema = vol.Schema(fields)
        if errors:   # введённое остаётся в полях
            schema = self.add_suggested_values_to_schema(schema, user_input)
        return self.async_show_form(step_id="init", data_schema=schema, errors=errors)
