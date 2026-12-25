// Уведомления (1.0.9): POST /notify?key=… → телевизоры с флажком «Уведомления» по /api/door/wait.
// Запуск: node ArcTV-tests/notify_test.js  (Node 18+, порт 18192 свободен; ~5 с)
const { spawn } = require('child_process'), fs = require('fs'), path = require('path'), os = require('os');
const APP = require('./server_dir')('server.js'), T = path.join(os.tmpdir(), 'arctv-notify-test');
const B = 'http://127.0.0.1:18192';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0, proc;
function check(name, cond, extra) { if (cond) { ok++; console.log('  ✔ ' + name); } else { bad++; console.log('  ✘ ' + name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } }
async function req(method, p, body) {
  const r = await fetch(B + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch (e) {}
  return { s: r.status, j };
}
(async () => {
  fs.rmSync(T, { recursive: true, force: true }); fs.mkdirSync(T, { recursive: true });
  fs.writeFileSync(path.join(T, 'settings.json'), JSON.stringify({ SOURCES: [{ id: 1, name: 'X', type: 'm3u', url: 'http://127.0.0.1:9/none.m3u', on: true }], DOOR: { on: false, key: 'testkey12345' }, NOTIFY: { speed: 99 } }));
  fs.writeFileSync(path.join(T, 'devices.json'), JSON.stringify({ 'tv-on': { name: 'С флажком', allowed: true, notify: true, set: {}, at: {} }, 'tv-off': { name: 'Без', allowed: true, set: {}, at: {} } }));
  proc = spawn('node', [APP], { env: Object.assign({}, process.env, { PORT: '18192', DATA_DIR: T }), stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; proc.stdout.on('data', (d) => { log += d; }); proc.stderr.on('data', (d) => { log += d; });
  await sleep(900);
  try {
    let a = await req('GET', '/api/door/wait?dev=tv-on&seq=0');
    check('первый ответ: notes пусто, nid — от времени запуска, скорость ограничена 8', a.s === 200 && a.j.nid > 1.7e12 && a.j.notes.length === 0 && a.j.nspeed === 8, a);
    const seq = a.j.seq;
    check('неверный ключ — 403', (await req('POST', '/notify?key=bad', { message: 'x' })).s === 403);
    check('без текста — 400', (await req('POST', '/notify?key=testkey12345', { message: '  ' })).s === 400);
    // ожидающий запрос получает уведомление сразу (домофон выключен — уведомления всё равно работают)
    const t0 = Date.now();
    const w = req('GET', '/api/door/wait?dev=tv-on&seq=' + seq);
    await sleep(200);
    const p = await req('POST', '/notify?key=testkey12345', { message: 'Стирка\nзакончилась', title: 'Дом' });
    check('POST /notify — ok, id 1', p.s === 200 && p.j.ok && p.j.id === a.j.nid + 1, p);
    a = await w;
    check('ожидающий ТВ получил ответ сразу', Date.now() - t0 < 3000 && a.j.seq !== seq, a);
    check('текст в одну строку, заголовок через «: »', a.j.notes.length === 1 && a.j.notes[0].text === 'Дом: Стирка закончилась' && a.j.nid === p.j.id, a.j.notes);
    const b = await req('GET', '/api/door/wait?dev=tv-off&seq=0');
    check('ТВ без флажка — notes пусто, nid есть', b.j.notes.length === 0 && b.j.nid === p.j.id, b.j);
    await req('POST', '/notify?key=testkey12345', { message: 'Home Assistant заголовок не пишется', title: 'Home Assistant' });
    a = await req('GET', '/api/door/wait?dev=tv-on&seq=0');
    check('два сообщения, заголовок «Home Assistant» опущен', a.j.notes.length === 2 && a.j.notes[1].text === 'Home Assistant заголовок не пишется', a.j.notes);
    const t = await req('POST', '/api/notify/test', { message: 'Проверка' });   // учётной записи нет — страница открыта
    check('кнопка проверки на странице', t.s === 200 && t.j.id === p.j.id + 2 && t.j.lastText === 'Проверка' && t.j.speed === 8, t.j);
    // цвет (1.0.19): color или data.color, только из списка; без цвета — поля нет
    await req('POST', '/notify?key=testkey12345', { message: 'Красное', color: 'RED' });
    await req('POST', '/notify?key=testkey12345', { message: 'Синее', data: { color: 'blue' } });
    await req('POST', '/notify?key=testkey12345', { message: 'Неизвестный', color: 'purple' });
    await req('POST', '/api/notify/test', { message: 'Зелёное с проверки', color: 'green' });
    a = await req('GET', '/api/door/wait?dev=tv-on&seq=0');
    const cs = a.j.notes.slice(-4).map((x) => x.text + ':' + (x.color || '-')).join(',');
    check('цвет: red (регистр), data.color, неизвестный → без цвета, кнопка страницы', cs === 'Красное:red,Синее:blue,Неизвестный:-,Зелёное с проверки:green', cs);
    check('обычное — без поля color', !('color' in a.j.notes[0]), a.j.notes[0]);
    const st = await req('GET', '/api/notify/status');
    check('состояние для страницы: ключ домофона', st.j.key === 'testkey12345', st.j);
  } catch (e) { bad++; console.log('  ✘ исключение', e.message); }
  proc.kill('SIGTERM');
  console.log(bad ? 'ОШИБКИ: ' + bad + ' из ' + (ok + bad) : 'Все проверки прошли: ' + ok + '/' + ok);
  if (bad) { console.log(log.slice(-2000)); }
  process.exit(bad ? 1 : 0);
})();
