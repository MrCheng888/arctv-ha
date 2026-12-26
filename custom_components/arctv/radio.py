"""ArcTV: избранные радиостанции — список радио Music Assistant (1.6.5, решено пользователем 26.12).

Свой список не держим: что есть в Music Assistant, то и на пульте (arctv-music-card), «Добавить» пополняет его же. Готовая кнопка
Music Assistant «в избранное» для радио не годится — она добавляет песню, а не станцию.
"""
from __future__ import annotations

import logging
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback

_LOGGER = logging.getLogger(__name__)
MASS = "music_assistant"
URI = vol.All(str, vol.Match(r"^[\w.\-]+://radio/\S+$"))


class NoMass(Exception):
    """Music Assistant не подключён."""


def _entry(hass: HomeAssistant) -> Any:
    entries = hass.config_entries.async_loaded_entries(MASS)
    if not entries:
        raise NoMass("Music Assistant не подключён")
    return entries[0]


async def _ask(hass: HomeAssistant, service: str, **data: Any) -> list[dict]:
    r = await hass.services.async_call(MASS, service, {"config_entry_id": _entry(hass).entry_id, **data}, blocking=True, return_response=True)
    items = r.get("items") if service == "get_library" else r.get("radio")
    return [{"uri": x["uri"], "name": str(x["name"]).strip(), "image": x.get("image") or ""} for x in items or []]


async def _library(hass: HomeAssistant) -> list[dict]:
    return sorted(await _ask(hass, "get_library", media_type="radio", limit=500), key=lambda x: x["name"].lstrip("#. ").casefold())


async def _answer(connection: Any, msg: dict, job: Any) -> None:
    try:
        connection.send_result(msg["id"], await job)
    except Exception as err:  # noqa: BLE001 — причину показать на пульте
        _LOGGER.info("ArcTV: радио: %s", err)
        connection.send_error(msg["id"], "radio", str(err) or type(err).__name__)


@websocket_api.websocket_command({vol.Required("type"): "arctv/radio/list"})
@websocket_api.async_response
async def ws_list(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    await _answer(connection, msg, _library(hass))


@websocket_api.websocket_command({vol.Required("type"): "arctv/radio/search", vol.Required("query"): vol.All(str, vol.Length(min=1, max=120))})
@websocket_api.async_response
async def ws_search(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    await _answer(connection, msg, _ask(hass, "search", name=msg["query"], media_type=["radio"], limit=30))


@websocket_api.websocket_command({vol.Required("type"): "arctv/radio/add", vol.Required("uri"): URI})
@websocket_api.async_response
async def ws_add(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    async def _add() -> list[dict]:
        await _entry(hass).runtime_data.mass.music.add_item_to_favorites(msg["uri"])
        return await _library(hass)
    await _answer(connection, msg, _add())


@callback
def async_setup_radio(hass: HomeAssistant) -> None:
    if hass.data.setdefault("arctv_radio", False):
        return
    hass.data["arctv_radio"] = True
    for cmd in (ws_list, ws_search, ws_add):
        websocket_api.async_register_command(hass, cmd)
