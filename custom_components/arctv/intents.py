"""ArcTV: голосовые команды Assist (1.2.0).

Решено пользователем 24.12:
- работать с локальным помощником (встроенный разбор фраз HA); что он не узнал — уходит дальше (Alexa / OpenAI,
  «Предпочитать локальную обработку»), и те же команды ArcTV видны OpenAI как действия;
- комната: названа в фразе → она; не названа, а фраза сказана в колонку (помощник) в комнате с телевизором —
  эта комната (как у музыкальных плееров); иначе Assist переспрашивает «В какой комнате…?» и ждёт ответа
  («на кухне», «спальня») 30 с.

Фразы — файл `custom_sentences/ru/arctv.yaml`: интеграция пишет его сама (список каналов берёт с телевизоров и
обновляет, когда он меняется) и перезагружает разбор фраз (`conversation.reload`).
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any

import voluptuous as vol

from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar, config_validation as cv, device_registry as dr, entity_registry as er, intent
from homeassistant.util import dt as dt_util

from .const import DOMAIN

_LOGGER = logging.getLogger(__name__)

# 1.2.8: комнаты — из имён телевизоров на сервере (решено пользователем 24.12: новый телевизор — без правки фраз и
# инструкции OpenAI). Формы слова — по окончанию + псевдонимы комнаты HA с тем же именем + известные слова ниже.
EXTRA_WORDS = {"гостиная": ["зал", "зале"]}
PENDING_S = 30
SAT_START = 2      # AssistSatelliteEntityFeature.START_CONVERSATION
SAT_FREE_S = 15    # с, ждать, пока колонка закончит текущую команду
SAT_GAP_S = 0.3
SAT_ASK_S = 40


def _forms(name: str) -> list[str]:
    """Падежи названия комнаты (грубо, по окончанию): спальня → спальне, спальню, спальни; гостиная → гостиной…"""
    w = name.strip().lower()
    out = {w}
    if " " in w:   # «детская комната» — склоняем последнее слово
        head, last = w.rsplit(" ", 1)
        return sorted({w} | {f"{head} {f}" for f in _forms(last)})
    if w.endswith(("ая", "яя")):
        out |= {w[:-2] + "ой", w[:-2] + "ую", w[:-2] + "ей"}
    elif w.endswith("ия"):
        out |= {w[:-1] + "и", w[:-1] + "ю"}
    elif w.endswith(("ня", "ля", "я")):
        out |= {w[:-1] + "е", w[:-1] + "ю", w[:-1] + "и"}
    elif w.endswith("а"):
        out |= {w[:-1] + "е", w[:-1] + "у", w[:-1] + "ы", w[:-1] + "и"}
    elif w.endswith(("ий", "ый", "ой")):
        out |= {w[:-2] + "ом", w[:-2] + "ого"}
    elif w and w[-1] not in "аеёиоуыэюяь":
        out |= {w + "е", w + "а"}
    elif w.endswith("ь"):
        out |= {w[:-1] + "и", w[:-1] + "е"}
    return sorted(out)


def _rooms(hass: HomeAssistant) -> dict[str, list[str]]:
    """{имя телевизора: [как называют]} — по телевизорам ArcTV на сервере."""
    areas = ar.async_get(hass)
    out: dict[str, list[str]] = {}
    for _c, t in _tvs(hass):
        name = str(t.get("name") or "").strip()
        if not name:
            continue
        words = set(_forms(name)) | set(EXTRA_WORDS.get(name.lower(), []))
        an = _area_name_of_tv(hass, t["id"]) or name
        a = next((x for x in areas.async_list_areas() if x.name.lower() in (an.lower(), name.lower())), None)
        if a:
            words |= set(_forms(a.name))
            for al in a.aliases or []:
                words |= set(_forms(al))
        out[name] = sorted(w for w in words if w and not re.search(r"[\[\]{}()<>|\"]", w))
    return out


def _ask(hass: HomeAssistant) -> str:
    return "В какой комнате?"   # 1.9.3: без списка комнат (решено пользователем 31.12)


_pending: dict[str, Any] = {}
_pending_off: list[Any] = []   # что снять, когда вопрос больше не ждёт ответа


def _forget() -> None:
    """Вопрос закрыт: ответы «в гостиной», «да», «нет» снова не наши."""
    _pending.clear()
    while _pending_off:
        _pending_off.pop()()


async def _await_answer(hass: HomeAssistant, **p: Any) -> None:
    """Запомнить вопрос и слушать ответ на него PENDING_S секунд (1.8.2). Постоянных фраз «<комната>», «да», «нет» нет:
    они перехватывали ответы на чужие вопросы — других команд и облака (29.12)."""
    from homeassistant.helpers import trigger as trg
    from homeassistant.helpers.script import ScriptRunResult
    _forget()
    _pending.update({**p, "at": time.monotonic(), "id": object()})
    if p.get("confirm"):
        answers = {"yes": "(да|да останови|да остановить|останови|остановить)", "no": "(нет|нет не надо|не надо|не останавливай)"}
    else:
        words = sorted({w for ws in _rooms(hass).values() for w in ws} | {n.lower() for n in _rooms(hass)})
        answers = {"room": f"[там|это|ну] [в|во|на] ({'|'.join(words)}) [пожалуйста]"} if words else {}
        if p.get("kind") == "notify":
            answers["all"] = "(на всех|на всех телевизорах|на всех тв|на всех экранах|на все телевизоры|везде|всем)"

    def _listener(what: str) -> Any:
        async def _heard(variables: dict, _context: Any = None) -> Any:
            t = variables.get("trigger") or {}
            text = await _answered(hass, what, str(t.get("sentence") or ""))
            text = _aloud(hass, t.get("device_id"), text)   # ответ мог привести к новому вопросу («Остановить и искать?»)
            return ScriptRunResult(conversation_response=text, service_response=None, variables={})
        return _heard

    for what, sentence in answers.items():
        try:
            conf = await trg.async_validate_trigger_config(hass, [{"platform": "conversation", "command": [sentence]}])
            off = await trg.async_initialize_triggers(hass, conf, _listener(what), DOMAIN, "arctv_answer", _LOGGER.log)
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("ArcTV: ответ на вопрос слушать не получится: %s", err)
            continue
        if off:
            _pending_off.append(off)
    _arm(hass)


def _arm(hass: HomeAssistant, sec: float = PENDING_S) -> None:
    """Ждать ответа sec секунд с этой минуты."""
    _pending["at"] = time.monotonic()
    if old := _pending.pop("timer", None):
        old.cancel()
    timer = _pending["timer"] = hass.loop.call_later(sec, _forget)
    _pending_off.append(timer.cancel)


def _satellite(hass: HomeAssistant, device_id: str | None) -> str | None:
    """Колонка (assist_satellite) этого устройства, если умеет сама начать разговор. У телефона и чата её нет."""
    if not device_id:
        return None
    for e in er.async_entries_for_device(er.async_get(hass), device_id):
        st = hass.states.get(e.entity_id) if e.domain == "assist_satellite" else None
        if st and st.state not in ("unavailable", "unknown") and int(st.attributes.get("supported_features") or 0) & SAT_START:
            return e.entity_id
    return None


def _aloud(hass: HomeAssistant, device_id: str | None, text: str) -> str:
    """1.9.3 (решено пользователем 31.12): вопрос с колонки задаёт сама колонка и сразу слушает ответ — кодового слова не
    нужно. Возвращает, что сказать обычным ответом: пусто, чтобы вопрос не прозвучал дважды."""
    qid = _pending.get("id")
    if not qid or _pending.get("said") or not text.endswith("?"):
        return text
    sat = _satellite(hass, device_id)
    if not sat or not hass.services.has_service("assist_satellite", "start_conversation"):
        return text
    _pending["said"] = True
    _arm(hass, SAT_FREE_S + 2 * SAT_ASK_S)   # пока вопрос звучит, время на ответ не идёт
    hass.async_create_background_task(_ask_aloud(hass, sat, text, qid), "arctv_question")
    return ""


async def _ask_aloud(hass: HomeAssistant, sat: str, text: str, qid: object) -> None:
    """Дождаться, пока колонка закончит текущую команду, и задать вопрос. Ответ придёт обычной фразой — её ждёт _await_answer."""
    async def _call(service: str, data: dict) -> bool:
        try:
            async with asyncio.timeout(SAT_ASK_S):
                await hass.services.async_call("assist_satellite", service, {"entity_id": sat, "preannounce": False, **data},
                                               blocking=True)
            return True
        except Exception as err:  # noqa: BLE001
            _LOGGER.warning("ArcTV: %s — вопрос не задать (%s): %s: %s", sat, service, type(err).__name__, err)
            return False

    try:
        end = time.monotonic() + SAT_FREE_S
        await asyncio.sleep(SAT_GAP_S)   # обработчик должен успеть вернуть ответ
        while (st := hass.states.get(sat)) and st.state != "idle" and time.monotonic() < end:
            await asyncio.sleep(0.1)
        await asyncio.sleep(SAT_GAP_S)
        if _pending.get("id") is not qid:   # пока ждали, сказали другую команду
            return
        if not st or st.state != "idle":
            _LOGGER.warning("ArcTV: %s не освободилась, вопрос не задан", sat)
        elif not await _call("start_conversation", {"start_message": text}) and _pending.get("id") is qid:
            await _call("announce", {"message": text})   # хотя бы произнести: ответить можно с кодовым словом
    finally:
        if _pending.get("id") is qid:
            _arm(hass)   # время на ответ — с конца вопроса


async def _answered(hass: HomeAssistant, what: str, sentence: str) -> str:
    """Ответ на вопрос ArcTV — что сказать."""
    p = dict(_pending)
    _forget()
    if not p:
        return "Повторите команду целиком"
    if what == "no":
        return "Хорошо, фильм не трогаю"
    slots = dict(p.get("slots") or {})
    room = p.get("room")
    if what == "all":
        slots["all"] = "all"
    elif what == "room":
        low = " " + re.sub(r"[^0-9a-zа-яёіїє]+", " ", sentence.lower()).strip() + " "
        words = sorted({w for ws in _rooms(hass).values() for w in ws} | {n.lower() for n in _rooms(hass)}, key=len, reverse=True)
        room = next((w for w in words if f" {w} " in low), None)
    if what == "yes" or p["kind"] == "lampa_search":
        slots["named"] = True   # комнату уже назвали: «Кухня» в запросе — название
    return await _run(hass, p["kind"], room, slots)


def _coordinators(hass: HomeAssistant) -> list:
    return [e.runtime_data for e in hass.config_entries.async_entries(DOMAIN) if getattr(e, "runtime_data", None)]


def _tvs(hass: HomeAssistant) -> list[tuple[Any, dict]]:
    out = []
    for c in _coordinators(hass):
        for t in (c.data or {}).get("tvs", []):
            out.append((c, t))
        for tid, ent in (getattr(c, "lampa_tvs", None) or {}).items():   # 1.4.0: телевизоры только с Lampa
            st = hass.states.get(ent)
            name = _area_name_of(hass, ent) or (st.name if st else "") or ent.split(".", 1)[-1]
            out.append((c, {"id": tid, "name": name, "online": False, "ver": "lampa", "only_lampa": True}))
    return out


def lampa_tv_id(entity_id: str) -> str:
    return "lampa_" + entity_id.split(".", 1)[-1]


def _tv_by_room(hass: HomeAssistant, room: str) -> tuple[Any, dict] | None:
    room = re.sub(r"^(в|во|на)\s+", "", (room or "").strip().lower())   # «на кухне» (так может сказать OpenAI)
    if not room:
        return None
    for c, t in _tvs(hass):
        name = str(t.get("name") or "")
        words = [name.lower()] + _rooms(hass).get(name, [])
        if room in words:
            return c, t
    # комната HA (область) с таким именем
    for c, t in _tvs(hass):
        if _area_name_of_tv(hass, t["id"]).lower() == room:
            return c, t
    return None


def _entity(hass: HomeAssistant, tv_id: str, key: str = "player", domain: str = "media_player") -> str | None:
    return er.async_get(hass).async_get_entity_id(domain, DOMAIN, f"{tv_id}_{key}")


def _area_name_of_tv(hass: HomeAssistant, tv_id: str) -> str:
    ent = _entity(hass, tv_id)
    if not ent:
        ent = next((c.lampa_tvs[tv_id] for c in _coordinators(hass) if tv_id in (getattr(c, "lampa_tvs", None) or {})), None)
    return _area_name_of(hass, ent)


def _area_name_of(hass: HomeAssistant, ent: str | None) -> str:
    if not ent:
        return ""
    e = er.async_get(hass).async_get(ent)
    area_id = e.area_id if e else None
    if not area_id and e and e.device_id:
        d = dr.async_get(hass).async_get(e.device_id)
        area_id = d.area_id if d else None
    a = ar.async_get(hass).async_get_area(area_id) if area_id else None
    return a.name if a else ""


def _room_of_device(hass: HomeAssistant, device_id: str | None) -> str | None:
    """Комната колонки (помощника), с которой сказали фразу — если в ней есть телевизор ArcTV."""
    if not device_id:
        return None
    d = dr.async_get(hass).async_get(device_id)
    if not d or not d.area_id:
        return None
    a = ar.async_get(hass).async_get_area(d.area_id)
    if not a:
        return None
    for _c, t in _tvs(hass):
        if _area_name_of_tv(hass, t["id"]) == a.name or str(t.get("name") or "") == a.name:
            return str(t.get("name"))
    return None


# ----- числа словами («двести восемьдесят») — распознавание речи часто пишет так -----
_NUM = {
    "ноль": 0, "один": 1, "одна": 1, "первый": 1, "два": 2, "две": 2, "второй": 2, "три": 3, "третий": 3, "четыре": 4,
    "пять": 5, "шесть": 6, "семь": 7, "восемь": 8, "девять": 9, "десять": 10, "одиннадцать": 11, "двенадцать": 12,
    "тринадцать": 13, "четырнадцать": 14, "пятнадцать": 15, "шестнадцать": 16, "семнадцать": 17, "восемнадцать": 18,
    "девятнадцать": 19, "двадцать": 20, "тридцать": 30, "сорок": 40, "пятьдесят": 50, "шестьдесят": 60,
    "семьдесят": 70, "восемьдесят": 80, "девяносто": 90, "сто": 100, "двести": 200, "триста": 300, "четыреста": 400,
    "пятьсот": 500, "шестьсот": 600, "семьсот": 700, "восемьсот": 800, "девятьсот": 900, "полчаса": 30,
}


def _number(text: Any) -> int | None:
    if isinstance(text, (int, float)):
        return int(text)
    s = str(text or "").strip().lower()
    if not s:
        return None
    if re.fullmatch(r"\d+", s):
        return int(s)
    total, any_word = 0, False
    for w in re.split(r"[\s-]+", s):
        w = re.sub(r"(ого|ая|ой|ую|ые|ый|ий|ом|ым)$", "", w) if w not in _NUM else w
        v = _NUM.get(w)
        if v is None:
            # «двухсотый», «восьмидесятый» и т. п. — грубо по началу слова
            for k, kv in _NUM.items():
                if len(k) > 3 and w.startswith(k[:-1]):
                    v = kv
                    break
        if v is None:
            continue
        total += v
        any_word = True
    return total if any_word else None


# ----- выполнение команд -----

_W1 = ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать",
       "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать"]
_W10 = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"]
_W100 = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"]


def _num_words(n: int) -> str:
    """Число 0–999 словами (именительный): 24 → «двадцать четыре»."""
    if n < 20:
        return _W1[n]
    parts = []
    if n >= 100:
        parts.append(_W100[n // 100])
        n %= 100
    if n >= 20:
        parts.append(_W10[n // 10])
        n %= 10
        if n:
            parts.append(_W1[n])
    elif n:
        parts.append(_W1[n])
    return " ".join(parts)


def _words_to_digits(text: str) -> str:
    """«один плюс один» → «1 + 1», «двадцать четыре канал» → «24 канал» (1.2.13: так пишет распознавание речи)."""
    out, acc = [], None
    for w in re.split(r"\s+", text.strip()):
        lw = w.lower()
        v = _NUM.get(lw) if lw not in ("первый", "второй", "третий", "полчаса") else None
        if v is not None:
            acc = (acc or 0) + v
            continue
        if acc is not None:
            out.append(str(acc))
            acc = None
        out.append("+" if lw == "плюс" else w)
    if acc is not None:
        out.append(str(acc))
    return " ".join(out)


def _norm(x: str) -> str:
    x = _words_to_digits(str(x or "").replace("+", " + "))
    x = re.sub(r"\b(F?HD|UHD|4K|SD|UA|int|orig|канал|телеканал)\b", " ", x, flags=re.I)
    x = re.sub(r"[^0-9a-zа-яёіїє+]+", " ", x.lower())
    return re.sub(r"\s*\+\s*", "+", x).strip()


async def _resolve(c: Any, tv_id: str, name: str) -> str | None:
    """Канал по названию словами (от OpenAI) → ключ: точное совпадение без HD / «канал», затем начало слова.
    Не «первое вхождение»: «еда» не должно попасть в «Победа HD»."""
    want = _norm(name)
    if not want:
        return None
    try:
        data = await c.api.tree(tv_id)
    except Exception:  # noqa: BLE001
        return None
    chans = [ch for g in data.get("groups") or [] for ch in g.get("ch") or [] if len(ch) >= 4 and ch[3]]
    for ch in chans:
        if _norm(ch[1]) == want:
            return ch[3]
    for ch in chans:
        if re.search(r"(^|\s)" + re.escape(want) + r"(\s|$)", _norm(ch[1])):
            return ch[3]
    for ch in chans:
        if _norm(ch[1]).startswith(want):
            return ch[3]
    return None


async def start_arctv(hass: HomeAssistant, tv_id: str, mp: str | None) -> None:
    """Запустить ArcTV (1.2.18: кнопка питания больше не запускает — метод проигрывателя)."""
    from .lampa import cancel_search
    from .tvapps import cancel_live
    cancel_search(hass, tv_id=tv_id)
    cancel_live(hass)
    p = hass.data.get(DOMAIN + "_players", {}).get(tv_id)
    if p is not None:
        await p.async_start_arctv()
    elif mp:
        await _svc(hass, "media_player", "turn_on", mp)


async def _bg(hass: HomeAssistant, *steps: Any) -> None:
    """Включение и всё, что после него, — одной фоновой задачей (1.8.1). Включение длится до 13 с; телефон мог закрыть
    окно ассистента раньше, HA тогда обрывает фразу — и приложение не открывалось (28.12). Ждём 1 с: сразу не вышло —
    ошибка уйдёт в ответ, позже — в журнал."""
    async def run() -> None:
        for step in steps:
            await step()

    task = hass.async_create_background_task(run(), "arctv_power_on")
    done, _ = await asyncio.wait({task}, timeout=1)
    if done:
        task.result()
        return

    def _late(t: Any) -> None:
        if not t.cancelled() and t.exception():
            _LOGGER.warning("ArcTV: включение голосом: %s", t.exception())
    task.add_done_callback(_late)


async def launch_app(hass: HomeAssistant, c: Any, tv: dict, want: str) -> str:
    """Открыть приложение телевизора (источник Samsung); выключен — включить и открыть. Возвращает текст ответа."""
    tv_id, name = tv["id"], _say(tv)
    pw = (getattr(c, "power", None) or {}).get(tv_id)
    st = hass.states.get(pw) if pw else None
    if not pw or not st or "orsay" in str(tv.get("ver") or "").lower():
        return f"{name}: на этом телевизоре приложения не запустить"
    from .tvapps import app_ids, cancel_live, find_id, launch_fast
    cancel_live(hass, pw)
    app = _match_app(_apps_of(hass, pw), want)
    if _app_key(app or want) != "lampa":
        from .lampa import cancel_search
        cancel_search(hass, tv_id=tv_id)
    aid = find_id(app_ids(hass, pw), app or want)   # 1.2.21: по ID — быстро, как Наталкин кинозал
    if st.state in ("off", "unavailable", "unknown"):
        await _bg(hass, lambda: _svc(hass, "media_player", "turn_on", pw),
                  lambda: launch_fast(hass, pw, aid, app or want) if aid else _source_when_on(hass, pw, app or want))
        return f"{name}: включаю телевизор, потом {app or want}"
    from .saver import wake
    await wake(hass, c, tv_id)
    if aid:
        await _svc(hass, "media_player", "play_media", pw, media_content_type="app", media_content_id=aid)
        return f"{name}: {app or want}"
    src = _find_source(st, (app or want).lower())
    if not src:
        return f"{name}: нет приложения «{want}»"
    await _svc(hass, "media_player", "select_source", pw, source=src)
    return f"{name}: {_app_key(src) if len(src) > 25 else src}"


async def _svc(hass: HomeAssistant, domain: str, service: str, entity_id: str, **data: Any) -> None:
    await hass.services.async_call(domain, service, {"entity_id": entity_id, **data}, blocking=True)


def _say(tv: dict | None) -> str:
    return str((tv or {}).get("name") or "телевизор")


def _clean_msg(m: Any) -> str:
    return re.sub(r"\s+", " ", str(m or "")).strip(" ,.:—-\"«»")


async def _do(hass: HomeAssistant, kind: str, c: Any, tv: dict, slots: dict) -> str:
    from .entity import send_command, tv_mode
    if tv is None:   # сообщение на все телевизоры
        tv_id, name, mp = "", "Все телевизоры", None
    else:
        tv_id, name = tv["id"], _say(tv)
        mp = _entity(hass, tv_id)
    if kind == "power":
        # 1.2.5: «включи телевизор» — только питание (объект Samsung), ArcTV не запускаем (решено пользователем 24.12:
        # телевизор, «Наталкин кинозал» и канал — три разные команды)
        on = slots.get("state") != "off"
        pw = (getattr(c, "power", None) or {}).get(tv_id)
        if not pw:
            return f"{name}: не настроено питание (ArcTV → Настроить)"
        await _bg(hass, lambda: _svc(hass, "media_player", "turn_on" if on else "turn_off", pw))
        return f"{name}: включаю телевизор" if on else f"{name}: выключаю телевизор"
    if tv and tv.get("only_lampa"):   # телевизор без ArcTV
        if kind == "notify":   # 1.5.0: строка поверх Lampa
            from .lampa import relay_message
            msg = _clean_msg(slots.get("message"))
            if not msg:
                return "Какой текст показать?"
            return f"{name}: " + ("показываю сообщение" if relay_message(hass, msg, None, tv_id, slots.get("color")) else "Lampa не на экране, показать негде")
        if kind in ("start", "channel", "chnext", "chprev", "menu"):
            return f"{name}: на этом телевизоре нет Наталкиного кинозала"
        mp = (getattr(c, "power", None) or {}).get(tv_id)
    if kind == "notify":
        msg, color = _clean_msg(slots.get("message")), slots.get("color")
        if not msg:
            return "Какой текст показать?"
        await c.api.notify(msg, None, None if tv is None else tv_id, color if color in ("red", "yellow", "green", "blue") else None)
        return f"{name}: показываю сообщение"
    if kind == "lampa_search":
        return await _lampa_search(hass, tv, slots)
    if kind in ("lampa", "app"):
        # 1.2.9: Lampa; 1.2.17: любое приложение телевизора (источник Samsung). Выключен — включить (только питание,
        # без ArcTV) и запустить, когда Samsung получит список приложений
        want = "lampa" if kind == "lampa" else str(slots.get("app") or "")
        return await launch_app(hass, c, tv, want)
    if kind == "appclose":
        return await _close_app(hass, c, tv, str(slots.get("app") or ""))
    if kind == "start":
        # «Включи Наталкин кинозал» — запустить ArcTV (выключен — включить и запустить, как кнопка «Включить»)
        # и выйти в меню; уже запущено — в меню
        if tv.get("online"):
            await send_command(c, tv_id, "menu")
            return f"{name}: Наталкин кинозал, меню"
        if "orsay" in str(tv.get("ver") or "").lower():
            return f"{name}: на этом телевизоре Наталкин кинозал запускается только пультом"
        await _bg(hass, lambda: start_arctv(hass, tv_id, mp), lambda: _menu_when_online(hass, c, tv_id))
        return f"{name}: запускаю Наталкин кинозал"
    if kind == "broadcast" or (kind == "live" and tv_mode(tv) not in ("live", "archive", "paused")):
        # 1.2.26 (решено пользователем 25.12): «эфирное телевидение» — всегда эфирное ТВ; «прямой эфир» — эфир канала,
        # который идёт в ArcTV, а если ArcTV не на экране или в меню — тоже эфирное ТВ. Orsay пока не умеем.
        if "orsay" in str(tv.get("ver") or "").lower():
            return f"{name}: на этом телевизоре эфирное телевидение включается только пультом"
        pw = (getattr(c, "power", None) or {}).get(tv_id)
        if not pw:
            return f"{name}: не настроено питание (ArcTV → Настроить)"
        from .tvapps import open_live
        return f"{name}: включаю телевизор, эфирное телевидение" if await open_live(hass, pw) else f"{name}: эфирное телевидение"
    if kind == "volume":
        # 1.2.16: громкость — у телевизора (Samsung), ArcTV для неё не нужно (24.12: в Lampa ответ «ArcTV не запущено»)
        pw = (getattr(c, "power", None) or {}).get(tv_id)
        pst = hass.states.get(pw) if pw else None
        if not pst or pst.state in ("off", "unavailable", "unknown"):
            return f"{name}: телевизор выключен"
        st = hass.states.get(mp)
        cur = st.attributes.get("volume_level") if st else None
        if slots.get("mute") in ("on", "off"):
            await _svc(hass, "media_player", "volume_mute", mp, is_volume_muted=slots["mute"] == "on")
            return f"{name}: без звука" if slots["mute"] == "on" else f"{name}: звук включён"
        lvl = _number(slots.get("level"))
        if lvl is None and slots.get("dir") in ("up", "down"):
            step = _number(slots.get("step")) or 5
            if cur is None:
                return f"{name}: громкость не известна"
            lvl = round(float(cur) * 100) + (step if slots["dir"] == "up" else -step)
        if lvl is None:
            return "Какую громкость поставить?"
        lvl = max(0, min(100, lvl))
        await _svc(hass, "media_player", "volume_set", mp, volume_level=lvl / 100)
        return f"{name}: громкость {lvl}"
    if kind in SHOW:   # 1.4.0: «фильм», «кино», «передача», «телевизор» — Lampa или ArcTV: что на экране
        from .lampa import KEY as LAMPA
        hub = hass.data.get(LAMPA)
        if hub and hub.on_screen(tv):
            return f"{name}: " + await _lampa_ctl(hub, tv_id, kind, slots)
        if not tv.get("online"):
            return f"{name}: " + _why_not(hass, c, tv)
    if not tv.get("online"):
        # 1.2.4: «включи канал …» при выключенном телевизоре — включить (Tizen: питание + запуск ArcTV, как кнопка
        # «Включить»), дождаться ArcTV на связи и включить канал (просьба пользователя 24.12). Orsay по сети не
        # включается и приложение на нём не запустить — только сказать.
        if kind == "channel" and mp and "orsay" not in str(tv.get("ver") or "").lower():
            what = slots.get("name") or (slots.get("ck", "").split("|", 1)[-1] if slots.get("ck") else (f"канал {_number(slots.get('number'))}" if slots.get("number") is not None else ""))
            await _bg(hass, lambda: start_arctv(hass, tv_id, mp), lambda: _channel_when_online(hass, c, tv_id, dict(slots)))
            return f"{name}: включаю телевизор" + (f", потом {what}" if what else "")
        return f"{name}: ArcTV не запущено"
    if kind == "channel":
        ck, n = slots.get("ck"), _number(slots.get("number"))
        nm = slots.get("name") or (ck if ck and "|" not in ck else None)   # OpenAI называет канал словами
        if nm and not n:
            ck = await _resolve(c, tv_id, nm)
            if not ck:
                return f"{name}: не нашёл канал «{nm}»"
            await send_command(c, tv_id, "ch", ck=ck)
            return f"{name}: {ck.split('|', 1)[-1]}"
        if ck:
            await send_command(c, tv_id, "ch", ck=ck)
            return f"{name}: {ck.split('|', 1)[-1]}"
        if n:
            await send_command(c, tv_id, "ch", n=str(n))
            return f"{name}: канал {n}"
        return "Какой канал включить?"
    if kind in ("chnext", "chprev", "live", "menu", "pause", "play"):
        await send_command(c, tv_id, kind)
        return {"chnext": f"{name}: следующий канал", "chprev": f"{name}: предыдущий канал", "live": f"{name}: эфир",
                "menu": f"{name}: меню", "pause": f"{name}: пауза", "play": f"{name}: продолжаю"}[kind]
    if kind in ("prognext", "progprev"):
        await _svc(hass, "media_player", "media_next_track" if kind == "prognext" else "media_previous_track", mp)
        return f"{name}: следующая передача" if kind == "prognext" else f"{name}: предыдущая передача"
    if kind == "progstart":
        ps = tv.get("ps") or 0
        if not ps or not tv.get("arch"):
            return f"{name}: у этого канала нет архива" if ps else f"{name}: сейчас не идёт передача"
        await send_command(c, tv_id, "seek", t=int(ps))
        return f"{name}: с начала передачи"
    if kind == "seek":
        m = _number(slots.get("minutes")) or 1
        back = slots.get("dir") != "fwd"
        now = int(time.time())
        pos = int(tv.get("pos") or 0) if tv.get("paused") and tv.get("pos") else now + int(tv.get("off") or 0)
        t = pos - m * 60 if back else pos + m * 60
        if not back and t >= now - 5:
            await send_command(c, tv_id, "live")
            return f"{name}: эфир"
        if back and not tv.get("arch"):
            return f"{name}: у этого канала нет архива"
        await send_command(c, tv_id, "seek", t=int(t))
        return f"{name}: {'назад' if back else 'вперёд'} на {m} мин"
    if kind == "close":
        await send_command(c, tv_id, "menu")
        return f"{name}: меню"
    if kind in ("seekto", "left"):
        ps, pe = int(tv.get("ps") or 0), int(tv.get("pe") or 0)
        if tv_mode(tv) not in ("live", "archive", "paused") or not ps or not pe:
            return f"{name}: сейчас не идёт передача"
        now = int(time.time())
        pos = int(tv.get("pos") or 0) if tv.get("paused") and tv.get("pos") else now + int(tv.get("off") or 0)
        if kind == "left":
            return f"{name}: до конца передачи {_hm(max(0, pe - pos))}"
        m = _minutes(slots)
        if m is None or ps + m * 60 >= pe:
            return f"{name}: передача короче"
        if ps + m * 60 >= now - 5:
            return f"{name}: до этого места эфир ещё не дошёл"
        if not tv.get("arch"):
            return f"{name}: у этого канала нет архива"
        await send_command(c, tv_id, "seek", t=ps + m * 60)
        return f"{name}: {_hm(m * 60)} от начала"
    if kind == "what":
        if tv.get("mode") in (None, "", "stop") or not tv.get("ch"):
            return f"{name}: меню ArcTV" if tv.get("online") else f"{name}: ArcTV не запущено"
        prog = tv.get("prog") or ""
        lag = tv.get("lag") or 0
        s = f"{name}: {tv.get('chName') or tv.get('ch')}" + (f", {prog}" if prog else "")
        if tv.get("paused"):
            s += ", на паузе"
        elif tv.get("mode") == "archive" and lag:
            s += f", архив, отставание {lag} мин"
        return s
    return "Не понял команду"


# Команды показа: выполняет то приложение, которое на экране (1.4.0, решено пользователем 26.12)
SHOW = ("pause", "play", "prognext", "progprev", "progstart", "seek", "seekto", "close", "left", "what")


def _plural(n: int, one: str, few: str, many: str) -> str:
    if 11 <= n % 100 <= 14:
        return many
    return one if n % 10 == 1 else few if 2 <= n % 10 <= 4 else many


def _hm(sec: float) -> str:
    """5040 → «1 час 24 минуты»."""
    m = int(round(sec / 60))
    if m < 1:
        return "меньше минуты"
    h, m = divmod(m, 60)
    out = [f"{h} {_plural(h, 'час', 'часа', 'часов')}"] if h else []
    if m:
        out.append(f"{m} {_plural(m, 'минута', 'минуты', 'минут')}")
    return " ".join(out)


def _minutes(slots: dict) -> int | None:
    h, m = _number(slots.get("hours")), _number(slots.get("minutes"))
    return None if h is None and m is None else (h or 0) * 60 + (m or 0)


def _why_not(hass: HomeAssistant, c: Any, tv: dict) -> str:
    """Ни ArcTV, ни Lampa не на экране — что ответить."""
    from .tvapps import OFF
    pw = (getattr(c, "power", None) or {}).get(tv["id"])
    st = hass.states.get(pw) if pw else None
    if st and st.state in OFF:
        return "телевизор выключен"
    ent = _entity(hass, tv["id"], "apps", "select")
    app = hass.states.get(ent) if ent else None
    app = app.state if app and app.state not in ("unknown", "unavailable", "") else ""
    if app.lower() == "lampa":
        return "Lampa не отвечает, закройте и откройте её"
    if app and app != "Другое" and "кинозал" not in app.lower():
        return f"сейчас открыто: {app}, этим управлять не могу"
    return "Наталкин кинозал и Lampa не запущены"


async def _lampa_ctl(hub: Any, tv_id: str, kind: str, slots: dict) -> str:
    from .lampa_player import title_of
    if hub.slot(tv_id).ver in ("", "1.0.0"):
        return "Lampa работает со старым плагином, закройте и откройте её"
    p = hub.playing(tv_id)
    if not p:
        return "в Lampa сейчас ничего не идёт"
    if kind == "what":
        s = title_of(p) + (", на паузе" if p["st"] == "paused" else "")
        return s + (f", прошло {_hm(p['pos'])}, осталось {_hm(p['dur'] - p['pos'])}" if p["dur"] else "")
    if kind == "left":
        return f"до конца {_hm(p['dur'] - p['pos'])}" if p["dur"] else "длительность не известна"
    cmd, val, text = {"pause": ("pause", None, "пауза"), "play": ("play", None, "продолжаю"), "close": ("stop", None, "закрываю"),
                      "prognext": ("next", None, "следующая серия"), "progprev": ("prev", None, "предыдущая серия"),
                      "progstart": ("seek", 0, "сначала")}.get(kind, ("", None, ""))
    if kind == "seek":
        m = _number(slots.get("minutes")) or 1
        back = slots.get("dir") != "fwd"
        if not back and p["dur"] and p["pos"] + m * 60 >= p["dur"]:
            return "до конца осталось меньше"
        cmd, val, text = "seekby", (-m if back else m) * 60, f"{'назад' if back else 'вперёд'} на {m} мин"
    if kind == "seekto":
        m = _minutes(slots)
        if m is None:
            return "на какую минуту?"
        if p["dur"] and m * 60 >= p["dur"]:
            return f"всего идёт {_hm(p['dur'])}"
        cmd, val, text = "seek", m * 60, f"{_hm(m * 60)} от начала"
    r = await hub.command(tv_id, cmd, val)
    if r == "no":
        return {"prognext": "следующей серии нет", "progprev": "предыдущей серии нет"}.get(kind, "это видео не перемотать")
    return {"ok": text, "idle": "в Lampa сейчас ничего не идёт"}.get(r, "Lampa не ответила")


# 1.9.2 (решено пользователем 31.12): «найди фильм, где мужик живёт в аэропорту» — это описание, а не название: название
# узнаём у голосового помощника (служба golos_stt.sprosit, отвечает только текстом), его и ищем. Обычные названия не трогаем.
DESCRIBED = re.compile("|".join((
    r"\bгде\b", r"^там\b", r"\bтам ещ[её]\b", r"^про\s+\S", r"\bпро то\b", r"\bкотор(?:ый|ая|ое|ые|ого|ой|ому|ым|ом|ую|ых|ыми)\b",
    r".\b(?:акт[её]р|актрис|режисс[её]р)\w*", r"^(?:акт[её]р|актрис|режисс[её]р)\w* .",   # одно слово «Актриса» — название
    r"\b(?:играет|играют|играл[аи]?|снимал(?:ся|ась|ись)|снял(?:ся|ась|ись))\b", r"\bв главн\w+ рол\w+", r"\bс участием\b",
    r"\bне помню\b", r"\bзабыл[аи]?\b", r"\bкак(?:ой|ая|ое|ие|ого|ую|ом|их)[- ]то\b", r"\bпохож\w* на\b", r"^(?:типа|вроде)\b")), re.I)
# 1.9.3 (решено пользователем 31.12): знания Gemini кончаются январём 2025, поэтому новинки ищем в интернете. Признаки
# проверяем только внутри описаний: «Новые амазонки» — название. «Под Новый год» — не новинка.
FRESH = re.compile("|".join((
    r"\bнов(?:ый|ая|ое|ую|ого|ой|ом)\b(?!\s+(?:год|орлеан|зеланди|йорк|завет))", r"\bновинк\w*", r"\bсвеж(?:ий|ая|ее|ую|его|ей|ем)\b",
    r"\bнедавн(?:ий|яя|ее|юю|его|ей|ем)\b", r"\bнедавно (?:вышел|вышла|вышло|вышедш\w+|снят\w*)\b", r"\b(?:этого|прошлого) года\b",
    r"\bв (?:этом|прошлом) году\b")), re.I)
YEAR_WORDS = {"пят": 2025, "шест": 2026, "седьм": 2027, "восьм": 2028, "девят": 2029}
WEB_AGENT = "conversation.openai_bez_doma"   # умеет искать в интернете, к дому доступа нет; запросы платные — не больше одного на команду
TITLE_SEC = 20       # с, на весь поиск названия: через 30 с колонка скажет «Не успела, повторите»
WEB_SEC = 13         # с, на интернет (замер 31.12: 5–7 с), чтобы осталось время спросить Gemini
MODEL_SEC = 6


def _is_fresh(query: str) -> bool:
    """В описании сказано, что фильм новый. Год — с 2025 по следующий: «в 2049 году» — это сюжет, а не дата выхода."""
    if FRESH.search(query):
        return True
    years = [int(y) for y in re.findall(r"\b20\d\d\b", query)]
    years += [YEAR_WORDS[w.lower()] for w in re.findall(r"\bдвадцать (пят|шест|седьм|восьм|девят)\w* год", query, flags=re.I)]
    return any(2025 <= y <= dt_util.now().year + 1 for y in years)


def _clean_title(text: Any) -> str:
    """Название из ответа модели: без ссылок, сносок, кавычек и года; «нет» и пустое — ""."""
    t = str(text or "").strip()
    bare = re.sub(r"\(?\[[^\]]*\]\([^)]*\)\)?", " ", t)
    t = bare if _plain(bare) else re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", t)   # всё название — ссылка: берём её текст
    t = re.sub(r"\[\d+\]|【[^】]*】|https?://\S+", " ", t).strip()
    t = re.sub(r"[\"«»“”„*]", "", t.split("\n")[0]).strip(" .")
    t = re.sub(r"\s+", " ", re.sub(r"\s*\(\d{4}\)$", "", t)).strip(" .")
    return "" if _plain(t) in ("", "нет") or len(t) > 100 else t


def _plain(text: str) -> str:
    return re.sub(r"[^a-zа-я0-9]+", " ", text.lower().replace("ё", "е")).strip()


async def _title_by_story(hass: HomeAssistant, query: str) -> str | None:
    """Название по описанию; "" — не узнали; None — спросить не вышло, искать как сказано.
    Новинка — сразу интернет; иначе Gemini, а сказала «нет» — интернет."""
    end = time.monotonic() + TITLE_SEC

    async def _call(domain: str, service: str, data: dict, sec: float) -> dict | None:
        sec = min(sec, end - time.monotonic())
        if sec < 1:
            return None
        try:
            async with asyncio.timeout(sec):
                return await hass.services.async_call(domain, service, data, blocking=True, return_response=True) or {}
        except Exception as err:  # noqa: BLE001 — любая беда со службой: идём дальше без неё
            _LOGGER.warning("ArcTV: название фильма по описанию, %s.%s: %s: %s", domain, service, type(err).__name__, err)
            return None

    async def _web() -> str | None:
        """Интернет: название, "" — не нашёл, None — не ответил."""
        if not hass.states.get(WEB_AGENT) or not hass.services.has_service("conversation", "process"):
            return None
        ask = (f"Сегодня {dt_util.now():%d.%m.%Y}. Найди в интернете фильм, мультфильм или сериал по описанию: «{query}». "
               "Ответь только прокатным названием на русском, без кавычек, года, ссылок и пояснений. Если не уверен, ответь: нет.")
        got = ((await _call("conversation", "process", {"agent_id": WEB_AGENT, "language": "ru", "text": ask}, WEB_SEC)) or {}).get("response") or {}
        text = ((got.get("speech") or {}).get("plain") or {}).get("speech")
        return None if got.get("response_type") == "error" or not str(text or "").strip() else _clean_title(text)

    async def _model(spare: bool) -> dict | None:
        """Gemini; spare — при её отказе спросить OpenAI (служба сделает это сама)."""
        if not hass.services.has_service("golos_stt", "sprosit"):
            return None
        # без слов про новинку и «каждую деталь» Gemini уверенно называла похожий старый фильм (замер 31.12: 3 из 3)
        ask = (f"Человек описывает фильм, мультфильм или сериал: «{query}». Это может быть и новинка 2025–{dt_util.now().year} годов, "
               "которой ты не знаешь. Назови фильм, только если каждая деталь описания точно совпадает с его сюжетом. Если совпадает "
               "лишь отчасти или это просто похожий фильм, ответь: нет. Ответь только прокатным названием на русском, без кавычек "
               "и года, или словом: нет.")
        return await _call("golos_stt", "sprosit", {"vopros": ask, "zhdat": MODEL_SEC, **({"zapasnoi": WEB_AGENT} if spare else {})}, TITLE_SEC)

    if _is_fresh(query):
        title = await _web()
        if title is None:   # второй раз OpenAI не спрашиваем
            title = _clean_title((await _model(False) or {}).get("data"))
        return title
    got = await _model(True)
    if got is None:
        return None
    title = _clean_title(got.get("data"))
    if not title and got.get("kto") == "Gemini":
        title = await _web() or ""
    return title


async def _lampa_search(hass: HomeAssistant, tv: dict, slots: dict) -> str:
    """1.3.0 (решено пользователем 26.12): «найди в Лампе …» — включить телевизор и Lampa, если надо, и открыть поиск.
    Идёт фильм — спросить, прерывать ли."""
    from .lampa import KEY as LAMPA, clean_query
    name, q = _say(tv), clean_query(slots.get("query"))
    if not q:
        return "Что найти в Lampa?"
    hub = hass.data.get(LAMPA)
    x = next((x for x in hub._all() if x[1]["id"] == tv["id"]), None) if hub else None
    if not x or not hub.can(tv):
        return f"{name}: на этом телевизоре Lampa нет, назовите другую комнату"
    story = False
    if not slots.get("force") and DESCRIBED.search(q):   # force — повтор после «Остановить и искать?», название уже известно
        # «найди новый фильм, где …»: «новый» стоит до слова «фильм» и в запрос не попало
        title = await _title_by_story(hass, f"новый фильм, {q}" if slots.get("fresh") else q)
        if title == "":
            return "Не поняла, что это за фильм"
        if title and _plain(title) != _plain(q):
            q, story = clean_query(title), True
    req = hub.search(*x, q, str(slots.get("force") or "").lower() in ("yes", "true", "1", "да"))
    await hub._wait(req, 5)
    if req.status == "busy":
        await _await_answer(hass, kind="lampa_search", slots={"query": q, "force": "yes"}, room=name, confirm=True)
        return f"{name}: идёт фильм. Остановить и искать «{q}»?"
    if req.status in ("turning_on", "opening"):
        return f"{name}: {'включаю телевизор' if req.status == 'turning_on' else 'открываю Lampa'}, ищу «{q}»"
    if story and req.status == "opened":
        return f"Ищу фильм «{q}»"
    return {"opened": f"{name}: ищу в Lampa «{q}»", "manual": f"{name}: откройте Lampa пультом и повторите",
            "tv_off": f"{name}: телевизор не включился"}.get(req.status, f"{name}: Lampa не ответила")


# 1.2.17: приложения телевизора голосом (решено пользователем 25.12): «включи YouTube в спальне», «… на телевизоре»,
# «запусти Нетфликс». Spotify и Lampa — только со словами «на телевизоре» / «на тв» / «приложение» (без них «включи
# Spotify» — музыка, «включи лампа» — свет). Списки приложений Samsung даёт только у включённого ТВ — запоминаем.
NOT_APPS = {"tv", "hdmi", "internet", "e-manual", "наталкин кинозал", "arctv"}
AMBIGUOUS_APPS = {"spotify", "lampa"}
APP_ALIASES = {
    "youtube": ["ютуб", "ютьюб", "ютюб", "youtube"], "netflix": ["нетфликс", "нэтфликс"], "megogo": ["мегого"],
    "plex": ["плекс"], "sweet.tv": ["свит тв", "свиттв", "свит ти ви"], "spotify": ["спотифай", "спотифи"],
    "lampa": ["лампа", "лампу"], "ott player": ["отт плеер", "от плеер", "ott плеер"], "киевстар тв": ["киевстар"],
    "vimeo": ["вимео"], "smart iptv": ["смарт айпитиви", "смарт iptv"], "media station x": ["медиа стейшн икс", "мсх"],
    "xsmart": ["икс смарт"], "apple tv": ["эпл тв", "эппл тв", "apple tv"], "кинотеатр tvzavr": ["твзавр", "тв завр"],
}
_LAT = {"a": "а", "b": "б", "c": "к", "d": "д", "e": "е", "f": "ф", "g": "г", "h": "х", "i": "и", "j": "дж", "k": "к",
        "l": "л", "m": "м", "n": "н", "o": "о", "p": "п", "q": "к", "r": "р", "s": "с", "t": "т", "u": "у", "v": "в",
        "w": "в", "x": "кс", "y": "й", "z": "з"}


def _app_key(name: str) -> str:
    """Ключ названия приложения: до « - », «:» (MEGOGO: ТВ, Кино…; Spotify - музыка…), нижний регистр."""
    n = re.split(r"\s[-–—:]\s|:", str(name))[0]
    return re.sub(r"\s+", " ", n).strip().lower()


def _app_words(name: str) -> list[str]:
    k = _app_key(name)
    out = {k} | set(APP_ALIASES.get(k, []))
    if re.search(r"[a-z]", k):
        out.add("".join(_LAT.get(ch, ch) for ch in k))   # грубый транслит: plex → плекс
    return sorted(w for w in out if w and len(w) > 1 and not re.search(r"[\[\]{}()<>|\"]", w))


def _apps_of(hass: HomeAssistant, pw: str) -> list[str]:
    """Источники-приложения телевизора: сейчас (если включён) или запомненные."""
    st = hass.states.get(pw)
    cur = [str(x) for x in ((st.attributes.get("source_list") or []) if st else [])]
    seen = hass.data.setdefault(DOMAIN + "_apps", {})
    if len(cur) > 2:
        seen[pw] = cur
    return [x for x in (seen.get(pw) or cur) if _app_key(x) not in NOT_APPS]


def _match_app(apps: list[str], want: str) -> str | None:
    w = re.sub(r"\s+", " ", str(want or "")).strip().lower()
    if not w:
        return None
    for a in apps:
        if w == a.lower() or w == _app_key(a) or w in _app_words(a):
            return a
    for a in apps:   # «spotify музыка», «youtube приложение» и т. п.
        if any(x and (x in w or w in x) for x in _app_words(a) if len(x) > 3):
            return a
    return None


def _find_source(st: Any, want: str) -> str | None:
    lst = [str(x) for x in ((st.attributes.get("source_list") or []) if st else [])]
    return next((x for x in lst if x.lower() == want), None) or _match_app(lst, want)


async def _source_when_on(hass: HomeAssistant, pw: str, want: str) -> None:
    """Ждём, пока Samsung увидит включённый телевизор и список его приложений (до 90 с), и запускаем (до 3 попыток)."""
    src = None
    for _ in range(90):
        await asyncio.sleep(1)
        st = hass.states.get(pw)
        if st and st.state not in ("off", "unavailable", "unknown"):
            src = _find_source(st, str(want).lower())
            if src:
                break
    if not src:
        _LOGGER.info("ArcTV: %s — приложения «%s» нет в источниках телевизора", pw, want)
        return
    await asyncio.sleep(4)   # домашний экран ещё загружается
    for attempt in range(3):
        try:
            await _svc(hass, "media_player", "select_source", pw, source=src)
            return
        except Exception as err:  # noqa: BLE001
            _LOGGER.debug("ArcTV: запуск %s, попытка %s: %s", src, attempt + 1, err)
            await asyncio.sleep(4)


async def _menu_when_online(hass: HomeAssistant, c: Any, tv_id: str) -> None:
    """После запуска ArcTV — в меню (приложение само продолжает прежний канал)."""
    from .entity import send_command
    for _ in range(90):
        await asyncio.sleep(1)
        t = c.tv(tv_id) or {}
        if t.get("online") and t.get("ctl"):
            break
    else:
        return
    for attempt in range(3):
        await asyncio.sleep(3 if attempt == 0 else 6)
        try:
            await send_command(c, tv_id, "menu")
        except Exception:  # noqa: BLE001
            continue
        await asyncio.sleep(4)
        if (c.tv(tv_id) or {}).get("mode") in (None, "", "stop"):
            return


async def _channel_when_online(hass: HomeAssistant, c: Any, tv_id: str, slots: dict) -> None:
    """Ждём, пока ArcTV выйдет на связь (до 90 с), и включаем канал."""
    from .entity import send_command
    for _ in range(90):
        await asyncio.sleep(1)
        t = c.tv(tv_id) or {}
        if t.get("online") and t.get("ctl"):
            break
    else:
        _LOGGER.info("ArcTV: %s не вышел на связь за 90 с — канал голосом не включён", tv_id)
        return
    want = slots["ck"].split("|", 1)[-1] if slots.get("ck") and "|" in slots["ck"] else ""
    n = _number(slots.get("number"))
    for attempt in range(3):   # приложение могло ещё грузиться (экран программы передач) — проверяем и повторяем
        await asyncio.sleep(3 if attempt == 0 else 6)
        try:
            if slots.get("name") or (slots.get("ck") and "|" not in slots["ck"]):
                ck = await _resolve(c, tv_id, slots.get("name") or slots["ck"])
                if not ck:
                    return
                slots = {**slots, "ck": ck}
                want = ck.split("|", 1)[-1]
            if slots.get("ck"):
                await send_command(c, tv_id, "ch", ck=slots["ck"])
            elif n:
                await send_command(c, tv_id, "ch", n=str(n))
            else:
                return
        except Exception as err:  # noqa: BLE001
            _LOGGER.debug("ArcTV: канал после включения, попытка %s: %s", attempt + 1, err)
            continue
        await asyncio.sleep(5)
        t = c.tv(tv_id) or {}
        if t.get("mode") not in (None, "", "stop") and ((want and t.get("chName") == want) or (n and t.get("chN") == n)):
            return
    _LOGGER.info("ArcTV: %s — канал после включения не подтвердился", tv_id)


class ArcTVHandler(intent.IntentHandler):
    """Одна команда ArcTV. Комната: из фразы → колонки → переспросить."""

    # без platforms: иначе OpenAI не видит команды ArcTV (1.2.3 — плееры ArcTV скрыты от Assist, а фильтр по
    # platforms сверяет с доменами открытых объектов)

    def __init__(self, intent_type: str, kind: str, description: str, extra: dict | None = None) -> None:
        self.intent_type = intent_type
        self.kind = kind
        self._desc = description
        self._extra = extra or {}

    @property
    def description(self) -> str:
        names = ", ".join(_rooms(self._hass)) if getattr(self, "_hass", None) else ""
        return self._desc + (f". room — одна из комнат с телевизором ArcTV: {names}" if names else "")

    @description.setter
    def description(self, v: str) -> None:
        self._desc = v

    @property
    def slot_schema(self) -> dict:
        return {vol.Optional("room"): cv.string, **{vol.Optional(k): v for k, v in self._extra.items()}}

    async def async_handle(self, intent_obj: intent.Intent) -> intent.IntentResponse:
        hass = intent_obj.hass
        slots = {k: v.get("value") for k, v in (intent_obj.slots or {}).items()}
        hund = slots.pop("hund", None)   # «сто пятый канал»: сотни отдельно
        if hund:
            slots["number"] = (_number(hund) or 0) + (_number(slots.get("number")) or 0)
        named = slots.pop("room", None)
        if named and self.kind == "lampa_search":
            slots["named"] = True
        room = named or _room_of_device(hass, intent_obj.device_id)
        # «останови фильм» сразу после вопроса «Идёт фильм. Остановить и искать?» — это «да» (1.4.0)
        p = dict(_pending)
        if self.kind == "pause" and p.get("confirm") and time.monotonic() - p.get("at", 0) <= PENDING_S:
            same = not named or (_tv_by_room(hass, named) or (None, {}))[1].get("name") == p["room"]
            if same:
                _forget()
                return await run(hass, intent_obj, p["kind"], p["room"], {**p["slots"], "named": True})
        return await run(hass, intent_obj, self.kind, room, slots)


_ALL = r"(на всех (телевизорах|тв|экранах)|на все телевизоры|везде|всем)"


def _split_msg(hass: HomeAssistant, slots: dict, room: str | None) -> tuple[dict, str | None]:
    """Текст сообщения (свободный) мог захватить «на кухне» / «на всех телевизорах» в начале или в конце — вынимаем."""
    msg = _clean_msg(slots.get("message"))
    words = sorted({w for ws in _rooms(hass).values() for w in ws} | {n.lower() for n in _rooms(hass)}, key=len, reverse=True)
    changed = True
    while changed and msg:
        changed = False
        m = re.search(r"(^|\s)" + _ALL + r"$", msg, flags=re.I) or re.match(r"^" + _ALL + r"(\s|$)", msg, flags=re.I)
        if m:
            slots["all"] = "all"
            msg = _clean_msg(msg[:m.start()] if m.start() > 0 else msg[m.end():])
            changed = True
            continue
        for w in words:
            m = re.search(r"(^|\s)(в|во|на)\s+" + re.escape(w) + r"$", msg, flags=re.I) or \
                re.match(r"^(в|во|на)\s+" + re.escape(w) + r"(\s|$)", msg, flags=re.I)
            if m:
                room = room or w
                msg = _clean_msg(msg[:m.start()] if m.start() > 0 else msg[m.end():])
                changed = True
                break
    slots["message"] = msg
    return slots, room


def _split_query(hass: HomeAssistant, slots: dict, room: str | None) -> tuple[dict, str | None]:
    """Комната в начале или в конце запроса — только с предлогом: «в спальне Кухня» — сериал «Кухня» в Спальне.
    Названная комната важнее комнаты колонки."""
    q = _clean_msg(slots.get("query"))
    # 1.4.1: «найди фильм Мумия (в Лампе) в спальне» — без слова «Лампа» нужно «фильм», «мультфильм», «сериал» или
    # «передача» (решено пользователем 26.12); «в Лампе» из названия убираем, где бы ни стояло — в начале или в конце
    lamp = r"(?:в|на)\s+(?:лампе|лампу|лампа|lampa)"
    q = re.sub(rf"^{lamp}\s+", "", q, flags=re.I)
    tail = re.compile(rf"\s+(?:{lamp}|на телевизоре|по телевизору|на тв)$", re.I)
    q = tail.sub("", q)
    words = sorted({w for ws in _rooms(hass).values() for w in ws}, key=len, reverse=True)
    alt = "|".join(re.escape(w) for w in words)
    if alt and not slots.get("named"):
        m = re.match(rf"^(?:в|во|на)\s+({alt})\s+(.+)$", q, flags=re.I)
        if m:
            room, q = m.group(1), m.group(2)
        else:
            m = re.match(rf"^(.+?)\s+(?:в|во|на)\s+({alt})$", q, flags=re.I)
            if m:
                q, room = tail.sub("", m.group(1)), m.group(2)
    m = re.match(r"^(?:фильм|кино|сериал|мультфильм|мультик|передачу)\s+(.+)$", q, flags=re.I)
    slots["query"] = _clean_msg(m.group(1) if m else q)
    slots.pop("named", None)
    return slots, room


async def run(hass: HomeAssistant, intent_obj: intent.Intent, kind: str, room: str | None, slots: dict) -> intent.IntentResponse:
    resp = intent_obj.create_response()
    text = await _run(hass, kind, room, slots)
    if intent_obj.platform == "conversation":   # команду от облачного помощника (Gemini, OpenAI) он озвучит и переспросит сам
        text = _aloud(hass, intent_obj.device_id, text)
    resp.async_set_speech(text)
    return resp


async def _run(hass: HomeAssistant, kind: str, room: str | None, slots: dict) -> str:
    """Выполнить команду (или спросить комнату) — что сказать в ответ."""
    _forget()
    if kind == "lampa_search":
        slots, room = _split_query(hass, dict(slots), room)
    if kind == "notify":
        slots, room = _split_msg(hass, dict(slots), room)
        if slots.get("all") or str(room or "").lower() in ("все", "всех", "all"):
            c = (_coordinators(hass) or [None])[0]
            if not c:
                return "Нет связи с сервером ArcTV"
            try:
                return await _do(hass, "notify", c, None, slots)
            except Exception as err:  # noqa: BLE001
                return f"Не получилось ({err})"
    found = _tv_by_room(hass, room) if room else None
    if not found and not room:
        tvs = _tvs(hass)
        if kind == "appclose":   # закрыть приложение: включён один телевизор, где это можно, — спрашивать не о чем
            tvs = [x for x in tvs if _app_tv_on(hass, *x)] or tvs
        if len(tvs) == 1:
            found = tvs[0]
    if not found:
        await _await_answer(hass, kind=kind, slots=slots)
        q = _ask(hass)
        if kind == "notify":
            q = q[:-1] + ", или на всех?"
        return q if not room else f"Не нашёл телевизор «{room}». {q}"
    c, tv = found
    try:
        return await _do(hass, kind, c, tv, slots)
    except Exception as err:  # noqa: BLE001
        return f"{_say(tv)}: не получилось ({err})"


def _app_tv_on(hass: HomeAssistant, c: Any, tv: dict) -> bool:
    """Tizen и включён: приложение на нём можно закрыть по сети."""
    from .tvapps import OFF
    pw = (getattr(c, "power", None) or {}).get(tv["id"])
    st = hass.states.get(pw) if pw else None
    return bool(st) and st.state not in OFF and "orsay" not in str(tv.get("ver") or "").lower()


async def _close_app(hass: HomeAssistant, c: Any, tv: dict, want: str) -> str:
    """«Закрой ютуб» (1.8.2): закрыть, если это приложение на экране; дальше как «Прямой эфир» — остаётся эфирное ТВ."""
    from .const import TIZEN_APP_ID
    from .tvapps import OFF, app_ids, find_id, host_of, open_live, visible
    name = _say(tv)
    if "orsay" in str(tv.get("ver") or "").lower():
        return f"{name}: на этом телевизоре приложение закрывается только пультом"
    pw = (getattr(c, "power", None) or {}).get(tv["id"])
    st = hass.states.get(pw) if pw else None
    if not st or st.state in OFF:
        return f"{name}: телевизор выключен"
    if not want:
        await open_live(hass, pw)
        return f"{name}: закрываю приложение"
    app = "Наталкин кинозал" if re.search("кинозал|arctv", want, re.I) else _match_app(_apps_of(hass, pw), want) or want
    aid = TIZEN_APP_ID if app == "Наталкин кинозал" else find_id(app_ids(hass, pw), app)
    host = host_of(hass, pw)
    if not aid or not host:
        return f"{name}: нет приложения «{want}»"
    vis = await visible(hass, host, aid)
    if vis is None:
        return f"{name}: телевизор не ответил"
    if not vis:
        return f"{name}: {app} сейчас не открыт"
    await open_live(hass, pw)
    return f"{name}: закрываю {app}"


HANDLERS = [
    ("ArcTVPower", "power", "Включить или выключить сам телевизор (только питание, без приложения; state: on / off)", {"state": cv.string}),
    ("ArcTVNotify", "notify", "Показать сообщение на телевизоре ArcTV: message — текст; room — комната, или all = \"all\" — на всех телевизорах; color — red / yellow / green / blue (необязательно)",
     {"message": cv.string, "all": cv.string, "color": cv.string}),
    ("ArcTVLampa", "lampa", "Запустить приложение Lampa на телевизоре (где оно есть); телевизор выключен — включить", None),
    ("ArcTVLampaSearch", "lampa_search", "Найти фильм или сериал в приложении Lampa на телевизоре: query — название; телевизор и Lampa включатся сами. force = \"yes\" — только если идёт фильм и пользователь подтвердил, что его остановить",
     {"query": cv.string, "force": cv.string, "fresh": cv.string}),
    ("ArcTVApp", "app", "Запустить приложение на телевизоре (YouTube, Netflix, MEGOGO, Spotify, Plex, SWEET.TV, Киевстар ТВ…): app — название; телевизор выключен — включить. Spotify и Lampa — только если просят на телевизоре (иначе это музыка / свет)",
     {"app": cv.string}),
    ("ArcTVAppClose", "appclose", "Закрыть приложение на телевизоре (YouTube, Netflix, Lampa, «Наталкин кинозал»…), останется эфирное ТВ: app — название, без app — то, что открыто", {"app": cv.string}),
    ("ArcTVStart", "start", "Запустить «Наталкин кинозал» (приложение ArcTV) на телевизоре и выйти в его меню; телевизор выключен — включить", None),
    ("ArcTVChannel", "channel", "Включить телеканал на телевизоре ArcTV (Спальня, Кухня, Гостиная) по названию (name, например «Еда», «HGTV») или номеру (number). Для телевизора и телеканалов — эта команда, а не музыка и не радио",
     {"name": cv.string, "ck": cv.string, "number": vol.Any(cv.string, int), "hund": vol.Any(cv.string, int)}),
    ("ArcTVChannelNext", "chnext", "Следующий канал на телевизоре ArcTV", None),
    ("ArcTVChannelPrev", "chprev", "Предыдущий канал на телевизоре ArcTV", None),
    ("ArcTVProgNext", "prognext", "Следующая передача (архив) или следующая серия на телевизоре (ArcTV или Lampa — что на экране)", None),
    ("ArcTVProgPrev", "progprev", "Предыдущая передача (архив) или предыдущая серия на телевизоре (ArcTV или Lampa)", None),
    ("ArcTVProgStart", "progstart", "Текущая передача, фильм или серия с начала на телевизоре (ArcTV или Lampa)", None),
    ("ArcTVSeekTo", "seekto", "Перейти на время от начала фильма или передачи на телевизоре: hours — часов, minutes — минут",
     {"hours": vol.Any(cv.string, int), "minutes": vol.Any(cv.string, int)}),
    ("ArcTVLeft", "left", "Сколько осталось до конца фильма или передачи на телевизоре", None),
    ("ArcTVClose", "close", "Закрыть фильм или передачу на телевизоре (телевизор остаётся включён)", None),
    ("ArcTVSeek", "seek", "Перемотка фильма или передачи на телевизоре (ArcTV или Lampa): minutes — минут, dir — back / fwd", {"minutes": vol.Any(cv.string, int), "dir": cv.string}),
    ("ArcTVLive", "live", "«Прямой эфир»: если в ArcTV идёт канал — вернуться в эфир этого канала, иначе — включить эфирное телевидение; телевизор выключен — включить", None),
    ("ArcTVBroadcast", "broadcast", "«Эфирное телевидение» (эфирное ТВ, антенна): закрыть приложение, что бы ни было открыто, и включить эфирное ТВ; телевизор выключен — включить", None),
    ("ArcTVMenu", "menu", "Выйти в меню ArcTV на телевизоре", None),
    ("ArcTVPause", "pause", "Пауза фильма, передачи или канала на телевизоре (ArcTV или Lampa — что на экране)", None),
    ("ArcTVPlay", "play", "Продолжить показ (снять с паузы) на телевизоре (ArcTV или Lampa)", None),
    ("ArcTVVolume", "volume", "Громкость телевизора ArcTV: level 0–100, или dir up / down (step), или mute on / off",
     {"level": vol.Any(cv.string, int), "dir": cv.string, "step": vol.Any(cv.string, int), "mute": cv.string}),
    ("ArcTVWhat", "what", "Что сейчас показывает телевизор (канал и передача в ArcTV или фильм в Lampa)", None),
]

_registered = False


def async_setup_intents(hass: HomeAssistant) -> None:
    global _registered
    if _registered:
        return
    _registered = True
    for it, kind, desc, extra in HANDLERS:
        h = ArcTVHandler(it, kind, desc, extra)
        h._hass = hass
        intent.async_register(hass, h)


# ----- файл фраз -----

def _variants(name: str) -> list[str]:
    """Как канал могут назвать: полностью, без HD / UA / int, без «канал»; 1.2.13 — и с числами словами («1+1» →
    «один плюс один», «24 канал» → «двадцать четыре канал»: так пишет распознавание речи)."""
    base = re.sub(r"\s+", " ", name.replace("+", " плюс ").replace("&", " и ")).strip()
    out = {name.strip(), base}
    worded = re.sub(r"\d{1,3}", lambda m: _num_words(int(m.group(0))), base)
    if worded != base:
        out.add(worded)
        ws = re.sub(r"\b(F?HD|UHD|4K|SD|UA|int|orig)\b", "", worded, flags=re.I)
        ws = re.sub(r"\s+", " ", ws).strip(" .-")
        if ws:
            out.add(ws)
            out.add(re.sub(r"\bканал\b", "", ws, flags=re.I).strip() or ws)
    short = re.sub(r"\b(F?HD|UHD|4K|SD|UA|int|orig)\b", "", base, flags=re.I)
    short = re.sub(r"\s+", " ", short).strip(" .-")
    if short:
        out.add(short)
        out.add(re.sub(r"\bканал\b", "", short, flags=re.I).strip() or short)
    numw = set(_W1) | set(_W10) | set(_W100) | {"плюс"}
    # только число («24», «пять») — это номер канала, а не название: такие варианты не берём
    return sorted(v for v in out if v and len(v) > 1 and not re.fullmatch(r"[\d\s]+", v)
                  and not all(w in numw for w in v.lower().split()) or "плюс" in v.lower())


_O1 = ["", "первый", "второй", "третий", "четвёртый", "пятый", "шестой", "седьмой", "восьмой", "девятый", "десятый",
       "одиннадцатый", "двенадцатый", "тринадцатый", "четырнадцатый", "пятнадцатый", "шестнадцатый", "семнадцатый",
       "восемнадцатый", "девятнадцатый"]
_O10 = ["", "", "двадцатый", "тридцатый", "сороковой", "пятидесятый", "шестидесятый", "семидесятый", "восьмидесятый", "девяностый"]
_O100 = ["", "сотый", "двухсотый", "трёхсотый", "четырёхсотый", "пятисотый", "шестисотый", "семисотый", "восьмисотый", "девятисотый"]


def _ord_values() -> str:
    """«пятый канал» → 5, «двадцать седьмой» → 27, «сотый» → 100 (1.8.2). Сотни впереди («сто пятый») — отдельный
    список arctv_hund: одним списком до 999 разбор каждой фразы был медленнее в девять раз."""
    words = {n: _O1[n] if n < 20 else _O10[n // 10] if n % 10 == 0 else f"{_W10[n // 10]} {_O1[n % 10]}" for n in range(1, 100)}
    words.update({h * 100: _O100[h] for h in range(1, 10)})
    return "\n".join(f'        - in: "({w}|{w.replace("ё", "е")})"\n          out: {n}' if "ё" in w else f'        - in: "{w}"\n          out: {n}'
                     for n, w in words.items())


def _yaml_str(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _app_values(apps: list[str]) -> str:
    lines, seen = [], set()
    for a in sorted(set(apps), key=str.lower):
        words = [w for w in _app_words(a) if w not in seen]
        seen |= set(words)
        if words:
            lines.append(f"        - in: \"({'|'.join(words)})\"\n          out: {_yaml_str(a)}")
    return "\n".join(lines) or '        - in: "нет приложений"\n          out: ""'


def build_sentences(channels: dict[str, str], rooms_map: dict[str, list[str]], apps: list[str] | None = None) -> str:
    """channels: {ключ канала: название}. Шаблон фраз — константа ниже, список каналов — с телевизоров."""
    lines = []
    seen: set[str] = set()
    for ck, name in sorted(channels.items(), key=lambda x: x[1].lower()):
        for v in _variants(name):
            low = v.lower()
            if low in seen or re.search(r"[\[\]{}()<>|]", v):
                continue
            seen.add(low)
            lines.append(f"        - in: {_yaml_str(v)}\n          out: {_yaml_str(ck)}")
    ch_values = "\n".join(lines) if lines else '        - in: "нет каналов"\n          out: ""'
    rooms = "\n".join(
        f"        - in: \"({'|'.join(sorted(set(words + [n.lower()])))})\"\n          out: {_yaml_str(n)}" for n, words in rooms_map.items()) \
        or '        - in: "нет комнаты"\n          out: ""'
    apps = [a for a in (apps or []) if _app_key(a) not in NOT_APPS]
    free = [a for a in apps if _app_key(a) not in AMBIGUOUS_APPS]
    return _room_anywhere(SENTENCES).replace("@ROOMS@", rooms).replace("@CHANNELS@", ch_values) \
        .replace("@ORD@", _ord_values()).replace("@HUND@", "\n".join(f'        - in: "{w}"\n          out: {h * 100}' for h, w in enumerate(_W100) if h)).replace("@APPS@", _app_values(free)).replace("@APPS_TV@", _app_values(apps))


def _room_anywhere(text: str) -> str:
    """1.2.3: комната — в любом месте фразы («в гостиной выйди в меню», «выйди в гостиной в меню», «выйди в меню
    в гостиной»), и можно добавить «на телевизоре» в конце (24.12: «выйди в меню на телевизоре в гостиной» не узнал).
    Каждую фразу превращаем в «[алекса] [<room>] начало [<room>] остальное [<ontv>] [<room>]»."""
    out, intent_name, in_intents = [], "", False
    seen: set[str] = set()
    for line in text.split("\n"):
        if line.startswith("intents:"):
            in_intents = True
        elif line and not line.startswith(" "):
            in_intents = False
        m = re.match(r"^  (\w+):$", line)
        if in_intents and m:
            intent_name, seen = m.group(1), set()
        m = re.match(r'^(\s+- )"(.*)"$', line)
        if in_intents and m and intent_name != "ArcTVLampaSearch" and not re.search(r"(?<!\[)<room>(?!\])", m.group(2)):
            core = re.sub(r"\s*\[?<room>\]?\s*", " ", m.group(2)).strip()
            toks, depth, cur = [], 0, ""
            for ch in core:   # слова верхнего уровня (скобки не разрываем)
                if ch in "([":
                    depth += 1
                elif ch in ")]":
                    depth -= 1
                if ch == " " and depth == 0:
                    if cur:
                        toks.append(cur)
                    cur = ""
                else:
                    cur += ch
            if cur:
                toks.append(cur)
            k = 0
            while k < len(toks) - 1 and toks[k].startswith("["):   # «[<please>]» и т. п. — комнату после глагола
                k += 1
            body = " ".join(toks[:k + 1] + (["[<room>]"] + toks[k + 1:] if k + 1 < len(toks) else []))
            # 1.9.1: у сообщения текст свободный — «на телевизор», «на экран» в конце не должны в него попасть
            tail = "[(<where>|<room>)]" if intent_name == "ArcTVNotify" else "[<ontv>] [<room>]"
            sent = f"[алекса] [<room>] {body} {tail}"
            if sent in seen:
                continue
            seen.add(sent)
            line = f'{m.group(1)}"{sent}"'
        elif in_intents and m:
            line = f'{m.group(1)}"[алекса] {m.group(2)}"'   # 1.8.2: слово-обращение могло попасть в распознанный текст
        out.append(line)
    return "\n".join(out)


SENTENCES = """# ArcTV — голосовые команды (локальный помощник). Файл пишет интеграция ArcTV сама — правки затрутся.
# Список каналов — с телевизоров, обновляется при изменении. Подробно — /config/manuals/arctv.md, «Голосовые команды».
language: ru
intents:
  ArcTVPower:
    data:
      - sentences:
          - "[<please>] <vklyuchi> (телевизор|телек|телик|тв) [<room>]"
        slots:
          state: "on"
      - sentences:
          - "[<please>] <vyklyuchi> (телевизор|телек|телик|тв) [<room>]"
        slots:
          state: "off"
  ArcTVNotify:
    data:
      - sentences:
          - "(покажи|(выведи|вывести)|(напиши|написать)|отправь|передай) [<onall>] [{arctv_color:color}] (сообщение|уведомление|надпись|текст) [<onall>] {arctv_message:message}"
          - "(покажи|(выведи|вывести)|(напиши|написать)|отправь|передай) [{arctv_color:color}] (сообщение|уведомление|надпись|текст) <where> {arctv_message:message}"
          - "(покажи|(выведи|вывести)|(напиши|написать)|отправь|передай) <where> [{arctv_color:color}] (сообщение|уведомление|надпись|текст) {arctv_message:message}"
          - "(напиши|написать) <where> {arctv_message:message}"
          - "(выведи|вывести) (на телевизоре|на тв|на экране) {arctv_message:message}"
          - "((напиши|написать)|(выведи|вывести)|покажи) <onall> {arctv_message:message}"
  ArcTVApp:
    data:
      - sentences:
          - "[<please>] (<vklyuchi>|(запусти|запустить)|запускай|(открой|открыть)|давай) [приложение] {arctv_app:app}"
          - "[<please>] (<vklyuchi>|(запусти|запустить)|запускай|(открой|открыть)|давай) [приложение] {arctv_app_tv:app} <ontv>"
          - "[<please>] (<vklyuchi>|(запусти|запустить)|запускай|(открой|открыть)|давай) приложение {arctv_app_tv:app}"
  ArcTVAppClose:
    data:
      - sentences:
          - "[<please>] ((закрой|закрыть)|закрывай) [приложение] {arctv_app:app}"
          - "[<please>] ((закрой|закрыть)|закрывай) [приложение] {arctv_app_tv:app} <ontv>"
          - "[<please>] ((закрой|закрыть)|закрывай) приложение {arctv_app_tv:app}"
          - "[<please>] ((закрой|закрыть)|закрывай) приложение"
      - sentences:
          - "[<please>] ((закрой|закрыть)|закрывай) [приложение] (лампу|лампа|lampa)"
        slots:
          app: "Lampa"
      - sentences:
          - "[<please>] ((закрой|закрыть)|закрывай) [приложение] (наталкин кинозал|наташин кинозал|кинозал|арк тв|ark tv|arctv|арктв)"
        slots:
          app: "Наталкин кинозал"
  ArcTVLampa:
    data:
      - sentences:
          - "[<please>] ((запусти|запустить)|запускай|(открой|открыть)|<vklyuchi>|давай) [приложение] (лампу|лампа|lampa) <ontv>"
          - "[<please>] ((запусти|запустить)|запускай|(открой|открыть)) [приложение] (лампу|лампа|lampa)"
          - "[<please>] (<vklyuchi>|(открой|открыть)|давай) приложение (лампу|лампа|lampa)"
  ArcTVLampaSearch:
    data:
      - sentences:
          - "[<please>] (найди|найти|ищи|поищи|отыщи|поиск) (в|на) (лампе|лампу|лампа|lampa) {arctv_query:query}"
          - "[<please>] (найди|найти|ищи|поищи|отыщи) {arctv_query:query} (в|на) (лампе|лампа|lampa)"
          - "[<please>] (найди|найти|ищи|поищи|отыщи) {arctv_query:query} (в|на) (лампе|лампа|lampa) (в|во|на) {room}"
          - "(в|во|на) {room} (найди|найти|ищи|поищи|отыщи) (в|на) (лампе|лампа|lampa) {arctv_query:query}"
          - "[<please>] (найди|найти|ищи|поищи|отыщи) (в|во|на) {room} (в|на) (лампе|лампа|lampa) {arctv_query:query}"
          - "[<please>] (найди|найти|ищи|поищи|отыщи|поиск) [мне] <what> {arctv_query:query}"
          - "[<please>] (найди|найти|ищи|поищи|отыщи|поиск) [мне] {arctv_fresh:fresh} <what> {arctv_query:query}"
          - "(в|во|на) {room} (найди|найти|ищи|поищи|отыщи) [мне] {arctv_fresh:fresh} <what> {arctv_query:query}"
          - "[<please>] (найди|найти|ищи|поищи|отыщи) (в|во|на) {room} {arctv_fresh:fresh} <what> {arctv_query:query}"
          - "(в|во|на) {room} (найди|найти|ищи|поищи|отыщи) [мне] <what> {arctv_query:query}"
          - "[<please>] (найди|найти|ищи|поищи|отыщи) (в|во|на) {room} <what> {arctv_query:query}"
  ArcTVStart:
    data:
      - sentences:
          - "[<please>] (<vklyuchi>|(запусти|запустить)|(открой|открыть)|давай) (наталкин кинозал|наташин кинозал|кинозал|арк тв|ark tv|arctv|арктв) [<room>]"
          - "(наталкин кинозал|кинозал) [<room>]"
  ArcTVChannel:
    data:
      - sentences:
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw> [на]|давай|покажи) [канал] {arctv_channel:ck} [<room>]"
          - "<room> (<vklyuchi>|(поставь|поставить)|<sw> [на]|покажи) [канал] {arctv_channel:ck}"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw>|давай|покажи) <room> [на] [канал] {arctv_channel:ck}"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw>|давай) <room> [на] канал [номер|№] {arctv_number:number}"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw>|давай) <room> [на] {arctv_number:number} канал"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw> [на]|давай) канал (номер|№) {arctv_number:number} [<room>]"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw> [на]|давай) {arctv_number:number} канал [<room>]"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw> на) канал {arctv_number:number} [<room>]"
          - "канал {arctv_number:number} [<room>]"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw> [на]|давай|покажи) <nth> канал [<room>]"
          - "[<please>] (<vklyuchi>|(поставь|поставить)|<sw>|давай|покажи) <room> [на] <nth> канал"
          - "<nth> канал [<room>]"
  ArcTVChannelNext:
    data:
      - sentences:
          - "[<please>] [<vklyuchi>|<sw> на|давай] следующий канал [<room>]"
          - "[<please>] (<vklyuchi>|<sw>|давай) <room> [на] следующий канал"
          - "канал (вперёд|вперед|дальше|плюс) [<room>]"
  ArcTVChannelPrev:
    data:
      - sentences:
          - "[<please>] [<vklyuchi>|<sw> на|верни|давай] (предыдущий|прошлый) канал [<room>]"
          - "[<please>] (<vklyuchi>|<sw>|верни|давай) <room> [на] (предыдущий|прошлый) канал"
          - "канал (назад|минус) [<room>]"
  ArcTVProgNext:
    data:
      - sentences:
          - "[<please>] [<vklyuchi>|давай] следующ(ая|ую) (передача|передачу|программа|программу|серия|серию) [<room>]"
  ArcTVProgPrev:
    data:
      - sentences:
          - "[<please>] [<vklyuchi>|давай|верни] (предыдущ(ая|ую)|прошл(ая|ую)) (передача|передачу|программа|программу|серия|серию) [<room>]"
  ArcTVProgStart:
    data:
      - sentences:
          - "[<please>] [<vklyuchi>|(поставь|поставить)|давай|(перемотай|перемотать)] [в|на] (начало|сначала|с начала) (<filmg>|<film>) [<room>]"
          - "[<please>] [<vklyuchi>|(поставь|поставить)|давай|(перемотай|перемотать)] <film> (сначала|с начала|в начало|на начало) [<room>]"
          - "(сначала|с начала) [<room>]"
  ArcTVSeek:
    data:
      - sentences:
          - "[<please>] ((перемотай|перемотать)|отмотай|верни|давай) [<film>] назад на {arctv_number:minutes} (минуту|минуты|минут) [<room>]"
          - "[<please>] назад на {arctv_number:minutes} (минуту|минуты|минут) [<room>]"
          - "[<please>] ((перемотай|перемотать)|отмотай|верни|давай) [<film>] на {arctv_number:minutes} (минуту|минуты|минут) назад [<room>]"
          - "[<please>] ((перемотай|перемотать)|отмотай|верни|давай) [<film>] (на минуту|минуту) назад [<room>]"
          - "[<please>] ((перемотай|перемотать)|отмотай|верни|давай) [<film>] назад на минуту [<room>]"
          - "[<please>] (на минуту назад|назад на минуту) [<room>]"
        slots:
          dir: "back"
      - sentences:
          - "[<please>] ((перемотай|перемотать)|промотай|давай) [<film>] (вперёд|вперед) на {arctv_number:minutes} (минуту|минуты|минут) [<room>]"
          - "[<please>] (вперёд|вперед) на {arctv_number:minutes} (минуту|минуты|минут) [<room>]"
          - "[<please>] ((перемотай|перемотать)|промотай|давай) [<film>] на {arctv_number:minutes} (минуту|минуты|минут) (вперёд|вперед) [<room>]"
          - "[<please>] ((перемотай|перемотать)|промотай|давай) [<film>] (на минуту|минуту) (вперёд|вперед) [<room>]"
          - "[<please>] ((перемотай|перемотать)|промотай|давай) [<film>] (вперёд|вперед) на минуту [<room>]"
          - "[<please>] (на минуту (вперёд|вперед)|(вперёд|вперед) на минуту) [<room>]"
        slots:
          dir: "fwd"
  ArcTVSeekTo:
    data:
      - sentences:
          - "[<please>] ((перемотай|перемотать)|промотай|отмотай|<vklyuchi>|(поставь|поставить)) <film> (на|с) {arctv_number:minutes} (минуту|минуте|минуты|й минуте|ю минуту)"
          - "[<please>] ((перемотай|перемотать)|промотай|отмотай|<vklyuchi>|(поставь|поставить)) <film> (на|с) {arctv_number:hours} (час|часа|часов) [{arctv_number:minutes} (минуту|минуты|минут)]"
  ArcTVLeft:
    data:
      - sentences:
          - "сколько [ещё|еще] (осталось|остаётся|остается) (до конца|до конца <filmg>|<filmg>|<film>)"
          - "сколько [ещё|еще] до конца [<filmg>]"
          - "сколько ещё [будет] (идёт|идет|идти) <film>"
          - "когда (закончится|кончится|конец) (<film>|<filmg>)"
  ArcTVClose:
    data:
      - sentences:
          - "[<please>] ((закрой|закрыть)|закрывай|<vyklyuchi>) <film>"
  ArcTVLive:
    data:
      - sentences:
          - "[<please>] [вернись|верни|<vklyuchi>|<sw>] (в эфир|на эфир|прямой эфир|в прямой эфир) [<room>]"
          - "эфир [<room>]"
  ArcTVBroadcast:
    data:
      - sentences:
          - "[<please>] (<vklyuchi>|(поставь|поставить)|(открой|открыть)|давай|покажи|<sw> [на]|вернись [на]|верни) (эфирное|обычное) (телевидение|телевиденье|тв) [<room>]"
          - "эфирное (телевидение|телевиденье|тв) [<room>]"
  ArcTVMenu:
    data:
      - sentences:
          - "[<please>] (выйди|вернись|(открой|открыть)|перейди|покажи) [в] меню [арк тв|ark tv] [<room>]"
          - "в меню [<room>]"
  ArcTVPause:
    data:
      - sentences:
          - "[<please>] (пауза|(поставь|поставить) на паузу|паузу|(останови|остановить)|стоп) <tv> [<room>]"
          - "[<please>] ((поставь|поставить)|(поставь|поставить) мне) <tv> на паузу [<room>]"
          - "<tv> (пауза|на паузу|стоп) [<room>]"
          - "[<please>] ((поставь|поставить)|(поставь|поставить) мне) <room> <tv> на паузу"
  ArcTVPlay:
    data:
      - sentences:
          - "[<please>] ((продолжи|продолжить)|продолжай|сними с паузы|сними паузу|играй) <tv> [<room>]"
          - "[<please>] (сними|убери) <tv> с паузы [<room>]"
          - "<tv> ((продолжи|продолжить)|продолжай|играй|дальше) [<room>]"
          - "[<please>] ((продолжи|продолжить)|сними с паузы) <room> <tv>"
  ArcTVVolume:
    data:
      - sentences:
          - "[<please>] [(поставь|поставить)|(сделай|сделать)|установи] громкость <ontvv> [на] {arctv_number:level} [<pct>] [<room>]"
          - "[<please>] [(поставь|поставить)|(сделай|сделать)|установи] громкость [на] {arctv_number:level} [<pct>] <ontvv> [<room>]"
          - "[<please>] [(поставь|поставить)|(сделай|сделать)|установи] <ontvv> громкость [на] {arctv_number:level} [<pct>] [<room>]"
          - "<tv> громкость [на] {arctv_number:level} [<pct>] [<room>]"
          - "[<please>] [(поставь|поставить)|(сделай|сделать)|установи] громкость <ontvv> <room> [на] {arctv_number:level} [<pct>]"
          - "[<please>] [(поставь|поставить)|(сделай|сделать)|установи] громкость <room> <ontvv> [на] {arctv_number:level} [<pct>]"
      - sentences:
          - "[<please>] ((сделай|сделать)|сделай-ка) <tv> (громче|погромче) [на {arctv_number:step}] [<room>]"
          - "<tv> (громче|погромче) [на {arctv_number:step}] [<room>]"
          - "[<please>] [(сделай|сделать)|сделай-ка] (громче|погромче) <tv> [на {arctv_number:step}] [<room>]"
          - "[<please>] (прибавь|увеличь) (громкость|звук) (телевизора|на телевизоре|телека|телика|тв) [на {arctv_number:step}] [<room>]"
        slots:
          dir: "up"
      - sentences:
          - "[<please>] ((сделай|сделать)|сделай-ка) <tv> (тише|потише) [на {arctv_number:step}] [<room>]"
          - "<tv> (тише|потише) [на {arctv_number:step}] [<room>]"
          - "[<please>] [(сделай|сделать)|сделай-ка] (тише|потише) <tv> [на {arctv_number:step}] [<room>]"
          - "[<please>] (убавь|уменьши) (громкость|звук) (телевизора|на телевизоре|телека|телика|тв) [на {arctv_number:step}] [<room>]"
        slots:
          dir: "down"
      - sentences:
          - "[<please>] (<vyklyuchi>|убери|отключи) звук (телевизора|на телевизоре|телека|телика|тв) [<room>]"
          - "<tv> без звука [<room>]"
        slots:
          mute: "on"
      - sentences:
          - "[<please>] (<vklyuchi>|верни) звук (телевизора|на телевизоре|телека|телика|тв) [<room>]"
        slots:
          mute: "off"
  ArcTVWhat:
    data:
      - sentences:
          - "что (идёт|идет|показывают|сейчас идёт|сейчас идет|сейчас показывают|смотрят) [по телевизору|по телеку|по телику|по тв] [<room>]"
          - "<room> что (идёт|идет|показывают|смотрят)"
          - "что <room> (идёт|идет|показывают|смотрят) [по телевизору|по телеку|по телику|по тв]"
          - "какой (канал|сейчас канал) [<room>]"
          - "(какой|какая|что за) <film> [сейчас] (идёт|идет|показывают)"
lists:
  room:
    values:
@ROOMS@
  arctv_channel:
    values:
@CHANNELS@
  arctv_app:
    values:
@APPS@
  arctv_app_tv:
    values:
@APPS_TV@
  arctv_message:
    wildcard: true
  arctv_query:
    wildcard: true
  arctv_fresh:
    values:
      - in: "(новый|новую|нового|новое|свежий|свежую|свежего|свежее|недавний|недавнюю|недавнего|недавнее)"
        out: "новый"
  arctv_color:
    values:
      - in: "(красное|красным|красный|красного)"
        out: "red"
      - in: "(жёлтое|желтое|жёлтым|желтым|жёлтый|желтый)"
        out: "yellow"
      - in: "(зелёное|зеленое|зелёным|зеленым|зелёный|зеленый)"
        out: "green"
      - in: "(синее|синим|синий|голубое)"
        out: "blue"
  arctv_all:
    values:
      - in: "(на всех (телевизорах|тв|экранах)|на все телевизоры|везде|всем)"
        out: "all"
  arctv_ord:
    values:
@ORD@
  arctv_hund:
    values:
@HUND@
  arctv_number:
    range:
      from: 0
      to: 999
expansion_rules:
  room: "[в|во|на] {room}"
  please: "(пожалуйста|будь добр|ну|можешь|ты|ты можешь|можешь ты)"   # «можешь», «пожалуйста» HA и сам выбрасывает: «ты можешь включить» → «ты включить»
  vklyuchi: "(включи|включай|включить|включите|вруби|врубай|врубить)"
  vyklyuchi: "(выключи|выключай|выключить|выключите|выруби|вырубай|вырубить|отключи|отключай|отключить|отключите)"
  nth: "([{arctv_hund:hund}] {arctv_ord:number}|{arctv_number:number}-й|{arctv_number:number}й|{arctv_number:number} й)"
  sw: "(переключи|переключай|переключить|переключите)"
  tv: "(телевизор|телевизоре|на телевизоре|телек|телеке|телик|телике|тв|арк тв|ark tv|фильм|сериал|кино|мультфильм|мультик|серию|передачу|передача)"
  film: "(фильм|сериал|кино|мультфильм|мультик|серию|серия|передачу|передача|программу)"
  what: "(фильм|фильма|кино|кинофильм|мультфильм|мультфильма|мультик|сериал|сериала|мультсериал|передачу|передача|передачи)"
  filmg: "(фильма|сериала|кино|мультфильма|мультика|серии|передачи|программы)"
  ontv: "(на телевизоре|по телевизору|телевизора|на телеке|на телике|на тв)"
  ontvm: "((на|в) (телевизор|телевизоре|телек|телеке|телик|телике|тв|экран|экране) [телевизора]|по телевизору)"   # 1.9.1: куда показать сообщение
  where: "(<ontvm> [<room>]|<room> <ontvm>)"
  onall: "{arctv_all:all}"
  ontvv: "(телевизора|на телевизоре|телека|на телеке|телика|на телике|тв|на тв|в телевизоре|у телевизора)"
  pct: "(процентов|процента|процент|%)"
"""


class SentencesWriter:
    """Пишет custom_sentences/ru/arctv.yaml по каналам телевизоров; при изменении — conversation.reload."""

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass
        self._last = ""
        self._busy = False
        self._apps_saved: list[str] = []
        self._store = None

    async def _apps_store(self, apps: list[str]) -> None:
        """Приложения телевизоров между перезапусками HA (у выключенного Samsung их не видно)."""
        from homeassistant.helpers.storage import Store
        if self._store is None:
            self._store = Store(self.hass, 1, f"{DOMAIN}_apps")
            data = await self._store.async_load() or {}
            self._apps_saved = list(data.get("apps") or [])
            for pw, lst in (data.get("by_tv") or {}).items():
                self.hass.data.setdefault(DOMAIN + "_apps", {}).setdefault(pw, lst)
            for pw, ids in (data.get("ids") or {}).items():
                self.hass.data.setdefault(DOMAIN + "_app_ids", {}).setdefault(pw, ids)
        from .tvapps import app_ids
        for c2, t2 in _tvs(self.hass):
            pw = (getattr(c2, "power", None) or {}).get(t2["id"])
            if pw:
                app_ids(self.hass, pw)   # свежие ID у включённого телевизора
        new = sorted(set(apps) | set(self._apps_saved))
        by_tv = self.hass.data.get(DOMAIN + "_apps", {})
        if new != self._apps_saved:
            self._apps_saved = new
        await self._store.async_save({"apps": self._apps_saved, "by_tv": by_tv, "ids": self.hass.data.get(DOMAIN + "_app_ids", {})})

    async def refresh(self) -> None:
        if self._busy:
            return
        self._busy = True
        try:
            channels: dict[str, str] = {}
            for c, t in _tvs(self.hass):
                if not t.get("ctl"):
                    continue
                try:
                    data = await c.api.tree(t["id"])
                except Exception:  # noqa: BLE001
                    continue
                for g in data.get("groups") or []:
                    for ch in g.get("ch") or []:
                        if len(ch) >= 4 and ch[3]:
                            channels.setdefault(ch[3], ch[1])
            if not channels:
                return
            apps: list[str] = []
            for c2, t2 in _tvs(self.hass):
                pw = (getattr(c2, "power", None) or {}).get(t2["id"])
                if pw:
                    apps += _apps_of(self.hass, pw)
            await self._apps_store(apps)
            apps = sorted(set(apps) | set(self._apps_saved))
            text = build_sentences(channels, _rooms(self.hass), apps)
            if text == self._last:
                return
            path = self.hass.config.path("custom_sentences", "ru", "arctv.yaml")

            def _write() -> bool:
                import os
                os.makedirs(os.path.dirname(path), exist_ok=True)
                try:
                    with open(path, encoding="utf-8") as f:
                        if f.read() == text:
                            return False
                except OSError:
                    pass
                with open(path, "w", encoding="utf-8") as f:
                    f.write(text)
                return True

            changed = await self.hass.async_add_executor_job(_write)
            self._last = text
            if changed and self.hass.services.has_service("conversation", "reload"):
                await self.hass.services.async_call("conversation", "reload", {}, blocking=False)
                _LOGGER.info("ArcTV: фразы Assist обновлены (%s каналов)", len(channels))
        finally:
            self._busy = False
