'use strict';
// Управление телевизорами из Home Assistant (1.1.1): интеграция шлёт команду (POST /api/ha/cmd), сервер
// передаёт её нужному телевизору по каналу домофона (ответ /api/door/wait: cmds, cid) — как уведомления.
// Команда живёт на сервере KEEP_MS — только чтобы включённый ТВ не потерял её при переподключении запроса;
// телевизор выполняет пришедшие, пока приложение на экране (не старше 30 с). Команды — см. ArcTV/js/remote.js.
const KEEP_MS = 30000;
const MAX_ITEMS = 50;
const CMDS = ['ch', 'chnext', 'chprev', 'pause', 'play', 'toggle', 'prev', 'next', 'seek', 'live', 'menu'];

// номера растут и после перезапуска сервера (как у уведомлений, 1.0.17)
let items = [], lastId = Date.now(), onNew = null;

const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);
function prune() { const t = Date.now() - KEEP_MS; items = items.filter((x) => x.at >= t); }

// {dev, cmd, ck?, n?, name?, g?, t?}
function add(dev, b) {
  b = b || {};
  const cmd = String(b.cmd || '');
  if (!dev) { return { ok: false, error: 'Нет телевизора (dev)' }; }
  if (CMDS.indexOf(cmd) < 0) { return { ok: false, error: 'Неизвестная команда: ' + cmd }; }
  const c = { cmd };
  if (cmd === 'ch') {
    if (b.ck) { c.ck = str(b.ck, 300); }
    if (b.n != null && b.n !== '') { c.n = str(b.n, 80); }
    if (b.name) { c.name = str(b.name, 120); }
    if (b.g) { c.g = str(b.g, 120); }
    if (!c.ck && !c.n && !c.name) { return { ok: false, error: 'Нет канала (ck, n или name)' }; }
  }
  if (cmd === 'seek') {
    c.t = Math.round(+b.t || 0);
    if (!(c.t > 1e9)) { return { ok: false, error: 'Нет момента (t, секунды Unix)' }; }
  }
  prune();
  lastId++;
  items.push(Object.assign({ id: lastId, at: Date.now(), dev: String(dev) }, c));
  if (items.length > MAX_ITEMS) { items = items.slice(-MAX_ITEMS); }
  if (onNew) { setImmediate(onNew); }
  return { ok: true, id: lastId };
}

// Для телевизора: его свежие команды и последний номер
function view(dev) {
  prune();
  return { cid: lastId, cmds: items.filter((x) => x.dev === dev).map((x) => { const o = Object.assign({}, x); delete o.dev; return o; }) };
}

module.exports = { add, view, CMDS, KEEP_MS, setOnNew: (f) => { onNew = f; } };
