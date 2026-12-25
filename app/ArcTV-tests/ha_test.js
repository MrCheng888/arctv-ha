// Интеграция Home Assistant (1.0.12): состояние ТВ (/api/tv/state), «на связи» по /api/door/wait,
// /api/ha/state и /api/ha/wait (по ключу), уведомление на один ТВ. Запуск: node ArcTV-tests/ha_test.js (порт 18195, ~8 с)
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), os = require('os');
const APP = require('./server_dir')('server.js'), T = path.join(os.tmpdir(), 'arctv-ha-test');
const B = 'http://127.0.0.1:18195', K = 'key=testkey12345';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
function check(n, c, x) { if (c) { ok++; console.log('  ✔ ' + n); } else { bad++; console.log('  ✘ ' + n, x !== undefined ? JSON.stringify(x).slice(0, 400) : ''); } }
async function req(m, p, body) { const r = await fetch(B + p, { method: m, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); let j = {}; try { j = await r.json(); } catch (e) {} return { s: r.status, j }; }
(async () => {
  fs.rmSync(T, { recursive: true, force: true }); fs.mkdirSync(T, { recursive: true });
  fs.writeFileSync(path.join(T, 'settings.json'), JSON.stringify({ SOURCES: [{ id: 1, name: 'X', type: 'm3u', url: 'http://127.0.0.1:9/none.m3u', on: true }], DOOR: { on: false, key: 'testkey12345' } }));
  fs.writeFileSync(path.join(T, 'devices.json'), JSON.stringify({ bed: { name: 'Спальня', model: 'UE32M5500', allowed: true, set: {}, at: {} }, kit: { name: 'Кухня', allowed: true, set: {}, at: {} }, nope: { name: 'Чужой', allowed: false, set: {}, at: {} } }));
  const proc = spawn('node', [APP], { env: Object.assign({}, process.env, { PORT: '18195', DATA_DIR: T }), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  await sleep(900);
  try {
    check('без ключа (не из HA) — 403', (await req('GET', '/api/ha/state')).s === 403);
    let a = await req('GET', '/api/ha/state?' + K);
    check('состояние: два разрешённых ТВ, оба не на связи', a.s === 200 && a.j.tvs.length === 2 && a.j.tvs.every((t) => !t.online), a.j);
    check('сервер: версия и NAS', a.j.server && a.j.server.version && a.j.server.nas && a.j.server.nas.configured === false, a.j.server);
    // ТВ на связи: держит ожидающий запрос домофона
    const w1 = req('GET', '/api/door/wait?dev=bed&seq=999999');
    const t0 = Date.now(); const hw = req('GET', '/api/ha/wait?' + K + '&seq=' + a.j.seq);
    await sleep(300);
    const r = await req('POST', '/api/tv/state?dev=bed', { scr: 'player', mode: 'archive', paused: false, ch: { n: 5, name: 'Первый', logo: 'http://x/l.png' }, prog: 'Новости', lag: 42, srv: 'primary', ver: '1.0.12' });
    check('ТВ прислал состояние', r.s === 200 && r.j.ok);
    a = await hw;
    check('ожидающий запрос HA ответил сразу (ТВ появился на связи)', Date.now() - t0 < 3000 && a.s === 200, a.s);
    a = await req('GET', '/api/ha/state?' + K);
    const bed = a.j.tvs.find((t) => t.id === 'bed');
    check('Спальня: на связи, архив, канал, передача, отставание', bed.online && bed.mode === 'archive' && bed.ch === '5 Первый' && bed.prog === 'Новости' && bed.lag === 42 && bed.logo === 'http://x/l.png' && bed.ver === '1.0.12', bed);
    check('Кухня — не на связи', !a.j.tvs.find((t) => t.id === 'kit').online);
    check('неразрешённый ТВ — 403', (await req('POST', '/api/tv/state?dev=nope', { scr: 'groups' })).s === 403);
    // пауза: тот же канал — изменение
    await req('POST', '/api/tv/state?dev=bed', { scr: 'player', mode: 'archive', paused: true, ch: { n: 5, name: 'Первый' }, prog: 'Новости', lag: 42 });
    a = await req('GET', '/api/ha/state?' + K);
    check('пауза видна', a.j.tvs.find((t) => t.id === 'bed').paused === true);
    // уведомление на один ТВ: Кухне без флажка не приходит, Спальне — приходит (адресное — без флажка)
    const n = await req('POST', '/api/ha/notify?' + K, { message: 'Только спальня', dev: 'bed' });
    check('уведомление на один ТВ — ok', n.s === 200 && n.j.ok, n);
    const vb = await req('GET', '/api/door/wait?dev=bed&seq=0'), vk = await req('GET', '/api/door/wait?dev=kit&seq=0');
    check('Спальня получила, Кухня — нет', vb.j.notes.some((x) => x.text === 'Только спальня') && !vk.j.notes.length, [vb.j.notes, vk.j.notes]);
    // меню
    await req('POST', '/api/tv/state?dev=bed', { scr: 'groups', mode: 'stop' });
    a = await req('GET', '/api/ha/state?' + K);
    const b2 = a.j.tvs.find((t) => t.id === 'bed');
    check('меню: канал и передача пустые, отставания нет', b2.mode === 'stop' && !b2.ch && !b2.prog && b2.lag === null, b2);
    check('время просмотра — число', typeof b2.today === 'number', b2.today);
  } catch (e) { bad++; console.log('  ✘ исключение', e.message); }
  proc.kill('SIGTERM');
  console.log(bad ? 'ОШИБКИ: ' + bad + ' из ' + (ok + bad) : 'Все проверки прошли: ' + ok + '/' + ok);
  if (bad) { console.log(log.slice(-1500)); }
  process.exit(bad ? 1 : 0);
})();
