'use strict';
// Уведомления на телевизорах (1.0.9): Home Assistant присылает текст (служба notify.arctv → POST /notify?key=…,
// ключ тот же, что у домофона), сервер передаёт его телевизорам с флажком «Уведомления» по каналу домофона
// (ожидающий запрос /api/door/wait). Телевизор показывает строку внизу экрана, длинный текст прокручивается.
// Не пришедшие вовремя не показываются: сообщение живёт на сервере KEEP_MS — только чтобы включённый
// телевизор не потерял его в момент переподключения ожидающего запроса.
const store = require('./store');

const KEEP_MS = 60000;
const MAX_ITEMS = 20;
const MAX_LEN = 500;

// Номера растут и после перезапуска сервера (1.0.17): начинаем с текущего времени в мс — телевизор помнит
// последний номер и меньшие считает старыми (с 0 после перезапуска уведомления пропадали бы)
let items = [], lastId = Date.now(), lastAt = 0, lastText = '', onNew = null;

function cfg() { return store.getSettings().NOTIFY || { speed: 4 }; }
function speed() { const s = +cfg().speed; return isNaN(s) ? 4 : Math.min(8, Math.max(2, s)); }
function log() { try { require('./cache').log.apply(null, ['Уведомление:'].concat(Array.from(arguments))); } catch (e) {} }

function prune() { const t = Date.now() - KEEP_MS; items = items.filter((x) => x.at >= t); }

// Эмодзи (1.0.16): Orsay рисует их квадратиками, а Tizen не показывает строку с ними вовсе (проверено 23.12).
// Частые — заменяем простыми символами, которые есть в шрифтах телевизоров; остальные эмодзи вырезаем.
const EMOJI_MAP = [
  [/[\u2764\u2763\u{1F493}-\u{1F49F}\u{1F5A4}\u{1F90D}\u{1F90E}\u{1F9E1}\u{1FA75}-\u{1FA77}]/gu, '\u2665'],   // сердца → ♥
  [/[\u2705\u2714\u2611]/gu, '\u2713'],                              // ✅ ✔ ☑ → ✓
  [/[\u274C\u274E\u2716]/gu, '\u2717'],                              // ❌ ❎ ✖ → ✗
  [/[\u2B50\u{1F31F}\u{1F320}]/gu, '\u2605'],                         // ⭐ 🌟 🌠 → ★
  [/[\u{1F600}-\u{1F60A}\u{1F60D}\u{1F642}\u{1F643}\u{1F917}\u{1F970}\u{1F60C}]/gu, '\u263A'],  // улыбки → ☺
  [/[\u{1F31E}\u{1F324}]/gu, '\u2600'],                                // 🌞 🌤 → ☀
  [/[\u2614\u{1F302}]/gu, '\u2602'],                                   // ☔ 🌂 → ☂
  [/[\u{1F3B5}\u{1F3B6}]/gu, '\u266A'],                                // 🎵 🎶 → ♪
];
function plainSymbols(t) {
  for (const [re, to] of EMOJI_MAP) { t = t.replace(re, to); }
  // остальное: всё вне основной плоскости (U+10000+: смайлы, пиктограммы, флаги), селекторы вида, ZWJ, «клавиша»
  return t.replace(/[\u{10000}-\u{10FFFF}]/gu, '').replace(/[\uFE0E\uFE0F\u200D\u20E3]/g, '');
}

// Текст в одну строку: переводы строк и табуляции — пробелы, без управляющих символов, эмодзи — простыми символами
function clean(t) {
  return plainSymbols(String(t == null ? '' : t)).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
}

// Цвет (1.0.19, решено пользователем 23.12): по умолчанию — обычное (белая рамка); только из этого списка,
// иначе — обычное. Можно {color} или {data: {color}} (служба notify.arctv на платформе rest передаёт data)
const COLORS = ['red', 'yellow', 'green', 'blue'];
function color(b) {
  let c = b.color != null ? b.color : (b.data && typeof b.data === 'object' ? b.data.color : '');
  c = String(c || '').trim().toLowerCase();
  return COLORS.indexOf(c) >= 0 ? c : '';
}

// От HA: {message, title?, color?}. Заголовок, если пришёл, — перед текстом через «: »
// to — номера телевизоров (из интеграции HA: уведомление на один ТВ); нет — всем с флажком
function add(b, to) {
  b = b || {};
  let text = clean(b.message != null ? b.message : b.text);
  const title = clean(b.title);
  if (title && title !== 'Home Assistant') { text = clean(title + ': ' + text); }
  if (!text) { return { ok: false, error: 'Нет текста (message)' }; }
  prune();
  lastId++; lastAt = Date.now(); lastText = text;
  items.push({ id: lastId, at: lastAt, text, color: color(b), to: Array.isArray(to) && to.length ? to.map(String) : null });
  if (items.length > MAX_ITEMS) { items = items.slice(-MAX_ITEMS); }
  log(text.length > 80 ? text.slice(0, 80) + '…' : text);
  if (onNew) { setImmediate(onNew); }
  return { ok: true, id: lastId };
}

// Для телевизора: свежие сообщения (общие — только с флажком «Уведомления»; адресованные этому ТВ из HA — всегда), последний номер и скорость прокрутки
function view(dev) {
  prune();
  const on = store.notifyAllowed(dev);
  return { nid: lastId, notes: items.filter((x) => (x.to ? x.to.indexOf(dev) >= 0 : on)).map((x) => (x.color ? { id: x.id, at: x.at, text: x.text, color: x.color } : { id: x.id, at: x.at, text: x.text })), nspeed: speed() };
}

function status() {
  return { lastAt, lastText, speed: speed() };
}

module.exports = { COLORS, clean, add, view, status, speed, setOnNew: (f) => { onNew = f; }, KEEP_MS };
