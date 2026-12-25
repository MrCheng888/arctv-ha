"""ArcTV: приложения телевизора Tizen — ID, быстрый запуск, что открыто сейчас (1.2.22).

Решено пользователем 25.12:
- приложения открывать быстро — по ID (как Наталкин кинозал): сразу после включения, повторяя, пока не откроется;
- «Аpps» показывает, что открыто на экране, даже если переключили пультом: опрос раз в 15 с, пока ТВ включён;
  1.2.22: приложение не из списка — «Другое», ни одного приложения на экране — «Прямой эфир» (сам телевизор про
  эфир не сообщает, поэтому HDMI и браузер тоже выглядят как «Прямой эфир»).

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
LIVE = "Прямой эфир"
OTHER = "Другое"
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
            if r.status == 404:
                return False   # такого приложения нет
            if r.status != 200:
                return None
            data = await r.json(content_type=None)
            return bool(data.get("visible"))
    except Exception:  # noqa: BLE001
        return None


async def _seen(hass: HomeAssistant, host: str, ids: list[str]) -> tuple[str | None, bool]:
    """(ID приложения на экране или None, все ли ответили). Не больше 4 запросов сразу."""
    sem = asyncio.Semaphore(4)

    async def one(aid: str) -> bool | None:
        async with sem:
            return await visible(hass, host, aid)
    res = await asyncio.gather(*(one(a) for a in ids))
    return next((a for a, v in zip(ids, res) if v), None), all(v is not None for v in res)


async def current_app(hass: HomeAssistant, pw: str, names: list[str]) -> str | None:
    """Что на экране: название из names, OTHER (другое приложение), LIVE (ни одного приложения).
    None — не узнать: телевизор не ответил или список его приложений ещё неизвестен."""
    host = host_of(hass, pw)
    if not host:
        return None
    ids = app_ids(hass, pw)
    mine: dict[str, str] = {}
    for name in names:
        aid = TIZEN_APP_ID if name == "Наталкин кинозал" else find_id(ids, name)
        if aid:
            mine.setdefault(aid, name)
    rest = [a for a in dict.fromkeys(ids.values()) if a not in mine]
    for attempt in range(2):   # «ничего нет» перепроверяем: между двумя приложениями так бывает на секунду
        if attempt:
            await asyncio.sleep(2)
        hit, ok1 = await _seen(hass, host, list(mine))
        if hit:
            return mine[hit]
        hit, ok2 = await _seen(hass, host, rest)
        if hit:
            return OTHER
        if not (ok1 and ok2 and ids):
            return None
    return LIVE


async def live_fast(hass: HomeAssistant, pw: str, limit: float = 60) -> None:
    """Прямой эфир: источник «TV» у Samsung. Телевизор ещё включается — подождать. Если после этого на экране
    осталось приложение (ArcTV сам открывается после включения) — повторить, всего до 3 раз."""
    t = 0.0
    while t < limit:
        st = hass.states.get(pw)
        if st and st.state not in OFF:
            break
        await asyncio.sleep(1)
        t += 1
    else:
        _LOGGER.info("ArcTV: %s — не включился за %s с, эфир не открыт", pw, int(limit))
        return
    if t:
        await asyncio.sleep(3)
    host, ids = host_of(hass, pw), app_ids(hass, pw)
    for _ in range(3):
        st = hass.states.get(pw)
        if not st or st.state in OFF:
            return   # успели выключить
        try:
            await hass.services.async_call("media_player", "select_source", {"entity_id": pw, "source": "TV"}, blocking=True)
        except Exception as e:  # noqa: BLE001
            _LOGGER.info("ArcTV: %s — источник TV: %s", pw, e)
        await asyncio.sleep(4)
        if not host:
            return
        hit, _ok = await _seen(hass, host, list(dict.fromkeys([TIZEN_APP_ID, *ids.values()])))
        if not hit:
            return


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
