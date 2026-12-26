// Скринсейвер (1.2.9). Запуск: node ArcTV-tests/saver_test.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const J = path.join(__dirname, '..'); let ok = 0, bad = 0, now = 1e6;
const t = (n, c, x) => { if (c) { ok++; console.log('  ✔ ' + n); } else { bad++; console.log('  ✘ ' + n, JSON.stringify(x)); } };
const src = fs.readFileSync(path.join(J, 'ArcTV/js/saver.js'), 'utf8');
function make(extra, tail) {
  const ctx = Object.assign({ log: [], Player: { mode: 'stop' }, UI: { paused: false }, Date: { now: () => now }, Math, setInterval() {} }, extra);
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src + (tail || ''), ctx); return ctx;
}
function run(name, c) {
  const step = (mode, paused, ms) => { c.Player.mode = mode; c.UI.paused = paused; now += ms; vm.runInContext('Saver.tick()', c); return c.log.splice(0).join(); };
  t(name + ': меню — включён', step('stop', false, 0) === 'on'); t(name + ': дальше молчит', step('stop', false, 9e5) === '');
  t(name + ': канал — выключен', step('live', false, 3000) === 'off'); t(name + ': через 3 с молчит', step('live', false, 3000) === '');
  t(name + ': через минуту повторил', step('archive', false, 60000) === 'off'); t(name + ': пауза — включён', step('archive', true, 3000) === 'on');
  t(name + ': продолжили — выключен', step('archive', false, 3000) === 'off'); now -= 9e6; t(name + ': часы перевели — не застрял', step('live', false, 3000) === 'off');
}
const T = make({}); T.webapis = { appcommon: { AppCommonScreenSaverState: { SCREEN_SAVER_OFF: 0, SCREEN_SAVER_ON: 1 }, setScreenSaver(v) { T.log.push(v ? 'on' : 'off'); } } }; run('Tizen', T);
const o = fs.readFileSync(path.join(J, 'ArcTV-Orsay/js/orsay.js'), 'utf8'), i = o.indexOf('// Скринсейвер:'), part = o.slice(i, o.indexOf('// Громкость и Mute'));
const O = make({ Orsay: { onTV: true, plugin: { setOffScreenSaver() { O.log.push('off'); }, setOnScreenSaver() { O.log.push('on'); } } } }, ';' + part); run('Orsay', O);
const B = make({}); vm.runInContext('Player.mode="live";Saver.tick()', B); t('на компьютере без телевизора не падает', true);
console.log('Итого: ' + ok + ' ✔, ' + bad + ' ✘'); process.exit(bad ? 1 : 0);
