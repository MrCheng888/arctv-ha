'use strict';
// Телевизоры для Home Assistant (1.0.12): что сейчас на каждом ТВ, на связи ли он, время просмотра за сегодня.
// Телевизор сообщает своё состояние (POST /api/tv/state) при каждом изменении; «на связи» — по ожидающему
// запросу домофона (/api/door/wait), который включённый ТВ держит постоянно. Интеграция HA (custom_components/arctv)
// берёт всё через /api/ha/state и ждёт изменений на /api/ha/wait. Работает только на основном сервере:
// когда телевизоры ушли на запасной (NAS), основной их не видит — в HA они «не на связи».
const fs = require('fs');
const path = require('path');
const store = require('./store');

const ONLINE_MS = 45000;   // без ожидающего запроса дольше — «не на связи» (ТВ переподключается каждые ≤25 с)
const WAIT_MS = 25000;
const FILE = () => path.join(store.DIR, 'tvstate.json');

let T = {}, seq = 1, waiters = [], saveTimer = null;
const conn = {};           // открытые ожидающие запросы по ТВ
const lastWait = {};       // когда ТВ последний раз был на ожидающем запросе

try { T = JSON.parse(fs.readFileSync(FILE(), 'utf8')) || {}; } catch (e) { T = {}; }

function dayKey(ms) { const d = new Date(ms); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }

function save() {
  if (saveTimer) { return; }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { fs.writeFileSync(FILE() + '.tmp', JSON.stringify(T)); fs.renameSync(FILE() + '.tmp', FILE()); } catch (e) {}
  }, 10000);
}

function bump() {
  seq++;
  const w = waiters; waiters = [];
  for (const f of w) { try { f(); } catch (e) {} }
}

function online(dev, now) { return (conn[dev] || 0) > 0 || (now || Date.now()) - (lastWait[dev] || 0) < ONLINE_MS; }

// Смотрят ли сейчас: канал играет, не пауза, ТВ на связи и не спит
function watching(x, dev, now) { return !!(x && x.scr === 'player' && x.mode !== 'stop' && !x.paused && !x.sleep && online(dev, now)); }

// Время просмотра: копится, пока смотрят; в полночь (по часам сервера) — с нуля
function account(dev, now) {
  const x = T[dev];
  if (!x) { return; }
  const day = dayKey(now);
  if (x.day !== day) {
    // переход через полночь: остаток до полуночи — вчерашний, не считаем
    x.day = day; x.today = 0; x.accAt = now; save();
    return;
  }
  // состояние ТВ — в x.v (1.0.14: проверялось x — время не копилось)
  if (x.accAt && watching(x.v, dev, x.accAt)) { x.today = (x.today || 0) + Math.max(0, Math.min(now - x.accAt, 120000)); }
  x.accAt = now;
}

const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, n);

// От телевизора: {scr, mode, paused, ch: {n, name, logo}, prog, lag (мин), srv, ver, sleep}
function report(dev, b, ip) {
  b = b || {};
  const now = Date.now();
  account(dev, now);
  const x = T[dev] || (T[dev] = { day: dayKey(now), today: 0, accAt: now });
  const ch = b.ch && typeof b.ch === 'object' ? b.ch : null;
  const v = {
    scr: str(b.scr, 20), mode: ['live', 'archive', 'stop'].indexOf(b.mode) >= 0 ? b.mode : 'stop', paused: !!b.paused,
    chN: ch ? (+ch.n || 0) : 0, chName: ch ? str(ch.name, 80) : '', logo: ch && /^https?:\/\//.test(String(ch.logo || '')) ? str(ch.logo, 500) : '',
    prog: str(b.prog, 200), lag: Math.max(0, Math.round(+b.lag || 0)), srv: b.srv === 'backup' ? 'backup' : 'primary', ver: str(b.ver, 20), sleep: !!b.sleep
  };
  const changed = JSON.stringify(v) !== JSON.stringify(x.v);
  x.v = v; x.at = now; x.ip = str(ip, 60);
  if (changed) { save(); bump(); }
  return { ok: true };
}

// Ожидающий запрос домофона: ТВ на связи
function connOpen(dev) {
  const was = online(dev);
  conn[dev] = (conn[dev] || 0) + 1; lastWait[dev] = Date.now();
  if (!was) { account(dev, Date.now()); bump(); }
}
function connClose(dev) { conn[dev] = Math.max(0, (conn[dev] || 0) - 1); lastWait[dev] = Date.now(); }

// Раз в 15 с: кто пропал со связи — сообщить; время просмотра — досчитать
let lastOnline = {}, lastMin = {};
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const d of store.listDevices()) {
    if (!d.allowed) { continue; }
    account(d.id, now);
    const on = online(d.id, now);
    if (lastOnline[d.id] !== on) { lastOnline[d.id] = on; changed = true; }
    // время просмотра выросло на минуту — сообщить интеграции (1.0.14; без этого датчик стоял до следующего изменения)
    const x = T[d.id], min = x ? Math.round((x.today || 0) / 60000) : 0;
    if (lastMin[d.id] !== undefined && lastMin[d.id] !== min) { changed = true; }
    lastMin[d.id] = min;
  }
  if (changed) { bump(); }
  save();
}, 15000).unref();

// Для HA: все разрешённые ТВ
function list() {
  const now = Date.now();
  return store.listDevices().filter((d) => d.allowed).map((d) => {
    account(d.id, now);
    const x = T[d.id] || {}, v = x.v || {}, on = online(d.id, now) && !v.sleep;
    // отставание: эфир — 0 (1.0.18: было «неизвестно»), архив — минуты, меню / выключен — нет значения
    const lag = on && v.mode === 'archive' ? v.lag || 0 : on && v.mode === 'live' ? 0 : null;
    return {
      id: d.id, name: d.name || d.model || d.id, model: d.model || '', online: on,
      scr: on ? (v.scr || '') : '', mode: on ? (v.mode || 'stop') : 'stop', paused: on && !!v.paused,
      ch: on && v.mode !== 'stop' && v.chN ? v.chN + ' ' + v.chName : '', chName: on ? v.chName || '' : '', chN: on ? v.chN || 0 : 0,
      logo: on && v.mode !== 'stop' ? v.logo || '' : '', prog: on && v.mode !== 'stop' ? v.prog || '' : '', lag,
      srv: v.srv || '', ver: v.ver || d.ver || '',
      seen: Math.floor(Math.max(lastWait[d.id] || 0, x.at || 0, d.seen || 0) / 60000) * 60000,   // до минуты (1.0.13): «Последняя связь» меняется раз в минуту
      today: Math.round((x.day === dayKey(now) ? x.today || 0 : 0) / 60000)
    };
  });
}

// Ожидающий запрос интеграции: ответ сразу, если seq другой, иначе — при изменении или через 25 с
function wait(s, req, cb) {
  if (+s !== seq) { cb(); return; }
  let done = false;
  const fire = () => { if (done) { return; } done = true; clearTimeout(t); cb(); };
  const t = setTimeout(() => { waiters = waiters.filter((f) => f !== fire); fire(); }, WAIT_MS);
  waiters.push(fire);
  req.on('close', () => { if (!done) { done = true; clearTimeout(t); waiters = waiters.filter((f) => f !== fire); } });
}

module.exports = { report, connOpen, connClose, list, wait, bump, seq: () => seq, online };
