"""ArcTV: команды ArcTV для OpenAI и других помощников с LLM (1.2.11).

С HA 2026.11 намерения (intents) сами в LLM не попадают: инструменты даёт каждая интеграция своей платформой llm.py
(24.12: OpenAI не видел команд ArcTV — в списке были только media_player__*, light__*, intent__*).
"""
from __future__ import annotations

import logging

from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import intent, llm

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)

SKIP = {"ArcTVRoom", "ArcTVConfirm"}   # ответы на вопросы ArcTV — только для локального помощника


@callback
def async_get_tools(hass: HomeAssistant, llm_context: llm.LLMContext, api_id: str):
    if api_id != llm.LLM_API_ASSIST:
        return None
    try:
        from homeassistant.components.llm import LLMTools
    except ImportError:
        return None
    tools = []
    for handler in intent.async_get(hass):
        it = getattr(handler, "intent_type", "")
        if not it.startswith("ArcTV") or it in SKIP:
            continue
        try:
            tools.append(llm.IntentTool(f"{DOMAIN}__{it}", handler, integration=DOMAIN))
        except TypeError:   # старая сигнатура
            tools.append(llm.IntentTool(f"{DOMAIN}__{it}", handler))
    if not tools:
        return None
    rooms = ""
    try:
        from .intents import _rooms
        rooms = ", ".join(_rooms(hass))
    except Exception:  # noqa: BLE001
        pass
    prompt = ("Телевизоры ArcTV («Наталкин кинозал»)" + (f" — в комнатах: {rooms}" if rooms else "") +
              ". Управляй ими инструментами arctv__* с room = название комнаты; канал по названию — name.")
    return LLMTools(tools=tools, prompt=prompt)
