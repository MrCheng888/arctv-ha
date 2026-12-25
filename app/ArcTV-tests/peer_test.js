// Связка HA → NAS (1.0.1–1.0.5): два сервера рядом на портах 18190 (HA) и 18191 (NAS), данные во временной папке.
// Запуск: node ArcTV-tests/peer_test.js  (нужен Node 18+, порты 18190–18191 свободны; ~1 мин)
// Два сервера: HA (основной, 18190) и NAS (запасной, 18191). Проверяем все правила 1.0.1.
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), os = require('os');
const APP = require('./server_dir')('server.js'), T = path.join(os.tmpdir(), 'arctv-peer-test');
fs.mkdirSync(T, { recursive: true });
const HA = 'http://127.0.0.1:18190', NAS = 'http://127.0.0.1:18191';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let procs = {}, ok = 0, bad = 0;
function check(name, cond, extra) { if (cond) { ok++; console.log('  ✔ ' + name); } else { bad++; console.log('  ✘ ' + name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } }
function start(name, port, env) {
  const p = spawn('node', [APP], { env: Object.assign({}, process.env, { PORT: String(port), DATA_DIR: path.join(T, name), ARCTV_PEER_CHECK_MS: '1500', ARCTV_PEER_HOUR_MS: '6000' }, env || {}), stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => fs.appendFileSync(path.join(T, name + '.log'), d)); p.stderr.on('data', (d) => fs.appendFileSync(path.join(T, name + '.log'), d));
  procs[name] = p; return sleep(900);
}
function stop(name) { return new Promise((r) => { procs[name].on('exit', r); procs[name].kill('SIGTERM'); }); }
const jar = {};
async function api(base, method, p, body, hdr) {
  const r = await fetch(base + p, { method, headers: Object.assign({ 'Content-Type': 'application/json', cookie: jar[base] || '' }, hdr || {}), body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) { jar[base] = sc.split(';')[0]; }
  let j = {}; try { j = await r.json(); } catch (e) {}
  return { s: r.status, j };
}
(async () => {
  for (const d of ['ha', 'nas']) { fs.rmSync(path.join(T, d), { recursive: true, force: true }); fs.mkdirSync(path.join(T, d)); try { fs.unlinkSync(path.join(T, d + '.log')); } catch (e) {} }
  // данные HA: плейлист 1 с закрытой вручную группой, два ТВ (одному закрытые запрещены), Избранное
  fs.writeFileSync(path.join(T, 'ha/settings.json'), JSON.stringify({ SOURCES: [{ id: 1, name: 'Cbilling', type: 'm3u', url: 'http://127.0.0.1:9/none.m3u', on: true }], ADULT_PIN: '123456', _at: { ADULT_PIN: 1000 },
    PL: { 1: { CLOSED_GROUPS: ['Кино 2'], EXT_GROUPS: ['Регион'] } } }));
  fs.writeFileSync(path.join(T, 'ha/devices.json'), JSON.stringify({ 'tv-bed': { name: 'Спальня', allowed: true, set: {}, at: {} }, 'tv-kit': { name: 'Кухня', allowed: true, closedAllowed: false, set: {}, at: {} } }));
  fs.writeFileSync(path.join(T, 'ha/state.json'), JSON.stringify({ rev: 5, fav: { 1: ['a|A', 'b|B'] }, saves: [] }));
  // NAS: старые данные
  fs.writeFileSync(path.join(T, 'nas/settings.json'), JSON.stringify({ SOURCES: [{ id: 1, name: 'Cbilling', type: 'm3u', url: 'http://127.0.0.1:9/none.m3u', on: true }], ADULT_PIN: '0000', PL: { 1: { CLOSED_GROUPS: [] } } }));
  fs.writeFileSync(path.join(T, 'nas/devices.json'), JSON.stringify({ 'tv-bed': { name: 'Спальня', allowed: true, set: {}, at: {} } }));
  fs.writeFileSync(path.join(T, 'nas/state.json'), JSON.stringify({ rev: 2, fav: { 1: ['old|Old'] }, saves: [] }));
  await start('nas', 18191); await start('ha', 18190);
  await api(HA, 'POST', '/api/account', { user: 'admin', pass: 'secret1' });
  await api(NAS, 'POST', '/api/account', { user: 'nasuser', pass: 'other22' });

  console.log('1. Настройка');
  let r = await api(HA, 'POST', '/api/peer/config', { url: NAS });
  check('HA — основной, ключ создан', r.j.role === 'primary' && /^[\w-]{16,64}$/.test(r.j.key), r.j);
  const KEY = r.j.key;
  r = await api(HA, 'GET', '/api/peer/status?check=1');
  check('NAS без ключа → «не вписан ключ», кнопка недоступна', r.j.state === 'nokey', r.j.state);
  r = await api(NAS, 'POST', '/api/peer/config', { replicaKey: 'wrong-key-123456789' });
  r = await api(HA, 'GET', '/api/peer/status?check=1');
  check('неверный ключ → «ключ не совпадает»', r.j.state === 'badkey', r.j.state);
  r = await api(NAS, 'POST', '/api/peer/config', { replicaKey: KEY });
  check('NAS — запасной', r.j.role === 'replica', r.j.role);
  r = await api(NAS, 'GET', '/api/peer/info', null, { 'X-ArcTV-Key': 'bad' });
  check('чужой ключ на NAS — 403', r.s === 403);

  console.log('2. Закрытые группы — сразу, без полной отправки');
  r = await api(HA, 'GET', '/api/peer/status?check=1');
  check('NAS на связи', r.j.state === 'ok', r.j);
  check('закрытые группы на NAS совпадают после проверки', r.j.closedOk === true, r.j);
  let info = await api(NAS, 'GET', '/api/peer/info', null, { 'X-ArcTV-Key': KEY });
  check('NAS: «Кино 2» закрыта, PIN 123456, Кухне закрытые запрещены', JSON.stringify(info.j.closed.pl['1']) === '["Кино 2"]' && info.j.closed.pin === '123456' && info.j.closed.dev['tv-kit'] === false, info.j.closed);
  check('NAS ни разу не получал данных — полная отправка сразу при первой связи', info.j.syncAt > 0, info.j.syncAt);
  let ns = await api(NAS, 'GET', '/api/state');
  check('NAS: Избранное как на HA (полная отправка при первой связи)', JSON.stringify(ns.j.fav) === '{"1":["a|A","b|B"]}', ns.j.fav);
  // открыть на HA — откроется и на NAS
  await api(HA, 'POST', '/api/settings', { pl: 1, CLOSED_GROUPS: [] });
  await api(HA, 'POST', '/api/device', { dev: 'tv-kit', closedAllowed: true });
  await sleep(2500);
  info = await api(NAS, 'GET', '/api/peer/info', null, { 'X-ArcTV-Key': KEY });
  check('открыли на HA — открылось на NAS (группа и флажок Кухни)', JSON.stringify(info.j.closed.pl['1']) === '[]' && info.j.closed.dev['tv-kit'] === true, info.j.closed);
  await api(HA, 'POST', '/api/settings', { pl: 1, CLOSED_GROUPS: ['Кино 2', 'Ночное'] });
  await sleep(2500);
  info = await api(NAS, 'GET', '/api/peer/info', null, { 'X-ArcTV-Key': KEY });
  check('закрыли на HA — закрылось на NAS', JSON.stringify(info.j.closed.pl['1']) === '["Кино 2","Ночное"]', info.j.closed.pl);

  console.log('3. На NAS закрытые группы — только просмотр');
  await api(NAS, 'POST', '/api/settings', { pl: 1, CLOSED_GROUPS: [], ADULT_PIN: '9999', ADULT_KEYWORDS: 'нет', EXT_GROUPS: ['Регион'] });
  await api(NAS, 'POST', '/api/device', { dev: 'tv-kit', closedAllowed: false });
  info = await api(NAS, 'GET', '/api/peer/info', null, { 'X-ArcTV-Key': KEY });
  check('NAS не принял: группы, PIN, слова, флажок ТВ', JSON.stringify(info.j.closed.pl['1']) === '["Кино 2","Ночное"]' && info.j.closed.pin === '123456' && info.j.closed.kw.join() === '18+,взросл' && info.j.closed.dev['tv-kit'] === true, info.j.closed);
  let st2 = await api(NAS, 'GET', '/api/settings?pl=1');
  check('NAS: остальное меняется (расширенные группы)', JSON.stringify(st2.j.values.EXT_GROUPS) === '["Регион"]' && st2.j.replica === true, st2.j.values.EXT_GROUPS);

  console.log('4. Полная отправка кнопкой');
  r = await api(HA, 'GET', '/api/peer/status?check=1');
  check('предупреждение: на NAS есть изменения после синхронизации', r.j.dataAt > (r.j.syncAt || 0), [r.j.dataAt, r.j.syncAt]);
  check('счётчики для окна', r.j.counts && r.j.counts.fav === 2 && r.j.counts.tvs === 2, r.j.counts);
  r = await api(HA, 'POST', '/api/peer/push');
  check('кнопка: NAS принял', r.s === 200 && r.j.ok, r.j);
  ns = await api(NAS, 'GET', '/api/state');
  check('NAS: Избранное как на HA', JSON.stringify(ns.j.fav) === '{"1":["a|A","b|B"]}', ns.j.fav);
  st2 = await api(NAS, 'GET', '/api/settings?pl=1');
  check('NAS: расширенные группы как на HA (изменения NAS затёрты)', JSON.stringify(st2.j.values.EXT_GROUPS) === '["Регион"]' && st2.j.syncAt > 0, st2.j);
  r = await api(NAS, 'GET', '/api/peer/status');
  check('NAS остаётся запасным (свой ключ сохранён)', r.j.role === 'replica' && r.j.mySyncAt > 0, r.j);
  const bk = fs.readdirSync(path.join(T, 'nas/backup'));
  check('NAS: копии прежних данных', bk.length >= 1 && fs.existsSync(path.join(T, 'nas/backup', bk[0], 'state.json')), bk);
  delete jar[NAS];
  r = await api(NAS, 'POST', '/api/login', { user: 'admin', pass: 'secret1' });
  check('NAS: логин и пароль как на HA', r.s === 200, r.j);
  const devs = await api(NAS, 'GET', '/api/status');
  check('NAS: телевизоры как на HA', devs.j.devices.map((d) => d.id).filter((x) => x.indexOf('ip-') !== 0).sort().join() === 'tv-bed,tv-kit', devs.j.devices.map((d) => d.id));

  console.log('5. Раз в час (в проверке — 6 с), пока NAS работает без перерыва');
  const sync1 = st2.j.syncAt;
  await api(HA, 'POST', '/api/fav', { pl: 1, add: ['c|C'] });
  await sleep(8500);
  ns = await api(NAS, 'GET', '/api/state');
  check('через «час» Избранное ушло само', (ns.j.fav['1'] || []).indexOf('c|C') >= 0, ns.j.fav);

  console.log('6. NAS перезапущен — раз в час продолжается');
  await stop('nas'); await start('nas', 18191);
  await api(HA, 'POST', '/api/fav', { pl: 1, add: ['d|D'] });
  await sleep(9000);
  ns = await api(NAS, 'GET', '/api/state');
  check('после перезапуска NAS — отправляется сама', (ns.j.fav['1'] || []).indexOf('d|D') >= 0, ns.j.fav);
  await api(HA, 'POST', '/api/settings', { pl: 1, CLOSED_GROUPS: ['Кино 2'] });
  await sleep(2500);
  info = await api(NAS, 'GET', '/api/peer/info', null, { 'X-ArcTV-Key': KEY });
  check('закрытые группы — сразу', JSON.stringify(info.j.closed.pl['1']) === '["Кино 2"]', info.j.closed.pl);
  await api(HA, 'POST', '/api/fav', { pl: 1, add: ['e|E'] });
  r = await api(HA, 'POST', '/api/peer/push');
  ns = await api(NAS, 'GET', '/api/state');
  check('кнопка — сразу', r.j.ok && (ns.j.fav['1'] || []).indexOf('e|E') >= 0, ns.j.fav);
  await api(HA, 'POST', '/api/fav', { pl: 1, add: ['f|F'] });
  await sleep(2500);
  ns = await api(NAS, 'GET', '/api/state');
  check('после кнопки раньше «часа» не отправляется', (ns.j.fav['1'] || []).indexOf('f|F') < 0, ns.j.fav);

  console.log('7. NAS выключен');
  await stop('nas');
  r = await api(HA, 'GET', '/api/peer/status?check=1');
  check('NAS не отвечает → кнопка недоступна', r.j.state === 'off', r.j.state);
  r = await api(HA, 'POST', '/api/peer/push');
  check('кнопка при выключенном NAS — ошибка', r.s === 409, r.j);
  await stop('ha');
  console.log('\nИтого: ' + ok + ' ✔, ' + bad + ' ✘');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); for (const k in procs) { try { procs[k].kill(); } catch (x) {} } process.exit(2); });
