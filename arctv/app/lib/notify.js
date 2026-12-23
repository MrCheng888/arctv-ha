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

let items = [], lastId = 0, lastAt = 0, lastText = '', onNew = null;

function cfg() { return store.getSettings().NOTIFY || { speed: 4 }; }
function speed() { const s = +cfg().speed; return isNaN(s) ? 4 : Math.min(8, Math.max(2, s)); }
function log() { try { require('./cache').log.apply(null, ['Уведомление:'].concat(Array.from(arguments))); } catch (e) {} }

function prune() { const t = Date.now() - KEEP_MS; items = items.filter((x) => x.at >= t); }

// Текст в одну строку: переводы строк и табуляции — пробелы, без управляющих символов
function clean(t) {
  return String(t == null ? '' : t).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
}

// От HA: {message, title?}. Заголовок, если пришёл, — перед текстом через «: »
// to — номера телевизоров (из интеграции HA: уведомление на один ТВ); нет — всем с флажком
function add(b, to) {
  b = b || {};
  let text = clean(b.message != null ? b.message : b.text);
  const title = clean(b.title);
  if (title && title !== 'Home Assistant') { text = clean(title + ': ' + text); }
  if (!text) { return { ok: false, error: 'Нет текста (message)' }; }
  prune();
  lastId++; lastAt = Date.now(); lastText = text;
  items.push({ id: lastId, at: lastAt, text, to: Array.isArray(to) && to.length ? to.map(String) : null });
  if (items.length > MAX_ITEMS) { items = items.slice(-MAX_ITEMS); }
  log(text.length > 80 ? text.slice(0, 80) + '…' : text);
  if (onNew) { setImmediate(onNew); }
  return { ok: true, id: lastId };
}

// Для телевизора: свежие сообщения (общие — только с флажком «Уведомления»; адресованные этому ТВ из HA — всегда), последний номер и скорость прокрутки
function view(dev) {
  prune();
  const on = store.notifyAllowed(dev);
  return { nid: lastId, notes: items.filter((x) => (x.to ? x.to.indexOf(dev) >= 0 : on)).map((x) => ({ id: x.id, at: x.at, text: x.text })), nspeed: speed() };
}

function status() {
  return { lastAt, lastText, speed: speed() };
}

module.exports = { add, view, status, speed, setOnNew: (f) => { onNew = f; }, KEEP_MS };
