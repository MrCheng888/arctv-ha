"""ArcTV: снять системный скринсейвер перед тем, как открыть приложение или включить показ, и при звонке домофона или сообщении (1.6.6).

Решено пользователем 26.12 (Спальня): скринсейвер лежит поверх всех приложений, и открытое по сети играет под ним; уходит от нажатия
кнопки. Нажимаем стрелку вверх — и только там, где она точно ничего не включает: на экране «Кинозал» (меню или пауза) или Lampa (меню
или пауза), и там дольше 2 минут ничего не менялось. Идёт показ, эфир, HDMI, YouTube и другие приложения — не нажимаем.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from homeassistant.core import HomeAssistant

_LOGGER = logging.getLogger(__name__)
IDLE = 120        # с, скринсейвер раньше не включается
SETTLE = 1        # с, пока он уходит
OFF = ("off", "standby", "unavailable", "unknown")


def _quiet_for(hass: HomeAssistant, c: Any, tv: dict) -> float:
    """Сколько секунд на экране «Кинозала» или Lampa ничего не меняется; 0 — нажимать нельзя."""
    from .entity import tv_mode
    from .lampa import KEY as LAMPA
    hub = hass.data.get(LAMPA)
    now = time.monotonic()
    if hub and hub.on_screen(tv):
        s = hub.slots.get(tv["id"])
        if not s or not s.changed or hub.playing(tv["id"]).get("st") == "playing":
            return 0
        return now - s.changed
    if tv_mode(tv) not in ("menu", "paused"):
        return 0
    mark = c.__dict__.get("_screen_marks", {}).get(tv["id"])
    return now - mark[1] if mark else 0


async def wake(hass: HomeAssistant, c: Any, tv_id: str, any_tv: bool = False) -> bool:
    """True — стрелку нажали. any_tv — и на Orsay (звонок, сообщение); перед командами там своё, entity._wake_saver."""
    tv = (c.tv(tv_id) if hasattr(c, "tv") else None) or {}
    pw = (getattr(c, "power", None) or {}).get(tv_id) or ""
    st = hass.states.get(pw) if pw else None
    if not tv or not st or st.state in OFF or (not any_tv and "orsay" in str(tv.get("ver") or "").lower()):
        return False
    remote = "remote." + pw.split(".", 1)[1]
    last = c.__dict__.setdefault("_saver_at", {})
    if hass.states.get(remote) is None or time.monotonic() - last.get(tv_id, -IDLE) < IDLE or _quiet_for(hass, c, tv) < IDLE:
        return False
    last[tv_id] = time.monotonic()
    try:
        async with asyncio.timeout(4):
            await hass.services.async_call("remote", "send_command", {"entity_id": remote, "command": "KEY_UP"}, blocking=True)
    except Exception as err:  # noqa: BLE001 — не вышло: открываем как раньше
        _LOGGER.info("ArcTV: скринсейвер не снять: %s", err)
        return False
    await asyncio.sleep(SETTLE)
    return True
