"""ArcTV: добавление интеграции — адрес сервера ArcTV (ключ — только если сервер не в дополнении HA)."""
from __future__ import annotations

import asyncio
from typing import Any

import aiohttp
import voluptuous as vol

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import CONF_KEY, CONF_URL, DEFAULT_URL, DOMAIN
from .coordinator import ArcTVApi, ArcTVError


class ArcTVConfigFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        errors: dict[str, str] = {}
        if user_input is not None:
            await self.async_set_unique_id("arctv_primary")
            self._abort_if_unique_id_configured()
            url = user_input[CONF_URL].strip().rstrip("/")
            key = (user_input.get(CONF_KEY) or "").strip()
            try:
                data = await ArcTVApi(self.hass, url, key).state()
                ver = (data.get("server") or {}).get("version", "")
            except ArcTVError as err:
                errors["base"] = "replica" if str(err).startswith("409") else "auth" if str(err).startswith("403") else "cannot_connect"
            except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
                errors["base"] = "cannot_connect"
            else:
                return self.async_create_entry(title=f"ArcTV {ver}".strip(), data={CONF_URL: url, CONF_KEY: key})
        schema = vol.Schema({
            vol.Required(CONF_URL, default=(user_input or {}).get(CONF_URL, DEFAULT_URL)): str,
            vol.Optional(CONF_KEY, default=""): str,
        })
        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)
