"""ArcTV: приложения телевизора Tizen — ID, быстрый запуск, что открыто сейчас (1.2.21).

Решено пользователем 25.12:
- приложения открывать быстро — по ID (как Наталкин кинозал): сразу после включения, повторяя, пока не откроется;
- «Аpps» показывает, что открыто на экране, даже если переключили пультом: опрос раз в 15 с, пока ТВ включён;
  приложение не из списка — пусто.

ID берём у интеграции Samsung (у её объекта `_app_list` {название: ID}, есть, пока ТВ включён) и запоминаем.
Что открыто — REST Tizen: GET http://<ТВ>:8001/api/v2/applications/<ID> → {"visible": true, …}.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import DOMAIN, TIZEN_APP_ID

_LOGGER = logging.getLogger(__name__)
OFF = ("off", "standby", "unavailable", "unknown")
KEY = DOMAIN + "_app_ids"   # hass.data: {объект питания: {название: ID}}


def _samsung_entity(hass: HomeAssistant, pw: str) -> Any:
    comp = hass.data.get("media_player")
    try:
        return comp.get_entity(pw) if comp else None
    except Exception:  # noqa: BLE001
        return None


def app_ids(hass: HomeAssistant, pw: str) -> dict[str, str]:
    """{название: ID} — свежие у интеграции Samsung (телевизор включён) или запомненные."""
    store = hass.data.setdefault(KEY, {})
    ent = _samsung_entity(hass, pw)
    lst = getattr(ent, "_app_list", None) if ent else None
    if isinstance(lst, dict) and lst:
        store[pw] = {str(k): str(v) for k, v in lst.items()}
    return store.get(pw, {})


def host_of(hass: HomeAssistant, pw: str) -> str | None:
    e = er.async_get(hass).async_get(pw)
    if not e or not e.config_entry_id:
        return None
    entry = hass.config_entries.async_get_entry(e.config_entry_id)
    return (entry.data.get("host") if entry else None) or None


def find_id(ids: dict[str, str], name: str) -> str | None:
    n = name.strip().lower()
    for k, v in ids.items():
        if k.lower() == n:
            return v
    for k, v in ids.items():
        if k.lower().replace(" ", "").startswith(n.replace(" ", "")):
            return v
    return None


async def visible(hass: HomeAssistant, host: str, app_id: str) -> bool | None:
    """Приложение на экране? None — телевизор не ответил."""
    try:
        async with async_get_clientsession(hass).get(f"http://{host}:8001/api/v2/applications/{app_id}", timeout=3) as r:
            if r.status != 200:
                return False
            data = await r.json(content_type=None)
            return bool(data.get("visible"))
    except Exception:  # noqa: BLE001
        return None


async def current_app(hass: HomeAssistant, pw: str, names: list[str]) -> str | None:
    """Какое из names сейчас на экране (по ID); не из списка / не узнать — None."""
    host = host_of(hass, pw)
    if not host:
        return None
    ids = app_ids(hass, pw)
    for name in names:
        aid = TIZEN_APP_ID if name == "Наталкин кинозал" else find_id(ids, name)
        if not aid:
            continue
        if await visible(hass, host, aid):
            return name
    return None


async def launch_fast(hass: HomeAssistant, pw: str, app_id: str, name: str, limit: float = 60) -> None:
    """Открыть по ID: сразу и каждые 2,5 с, пока не откроется (или limit с). Телевизор ещё спит — попытки не
    проходят, это нормально."""
    host = host_of(hass, pw)
    t = 0.0
    while t < limit:
        st = hass.states.get(pw)
        if st and st.state not in OFF:
            try:
                await hass.services.async_call("media_player", "play_media",
                                               {"entity_id": pw, "media_content_type": "app", "media_content_id": app_id},
                                               blocking=True)
            except Exception:  # noqa: BLE001
                pass
            await asyncio.sleep(1.5)
            if host:
                if await visible(hass, host, app_id):
                    return
            else:
                return
            t += 1.5
        await asyncio.sleep(1)
        t += 1
    _LOGGER.info("ArcTV: %s — «%s» не открылось за %s с", pw, name, int(limit))
