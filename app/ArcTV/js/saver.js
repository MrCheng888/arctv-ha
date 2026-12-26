// Скринсейвер телевизора (1.3.1): идёт показ — выключен, меню или пауза — включён (бережёт экран). ES5.
// Просьбу повторяем раз в минуту: Orsay не слышит её до показа виджета и может забыть при смене канала (решено пользователем 26.12)
var Saver = { off: null, at: 0, EVERY: 60000 };

Saver.showing = function () { return Player.mode !== 'stop' && !UI.paused; };

// Tizen; на Orsay — orsay.js
Saver.set = function (off) {
  var c = window.webapis && window.webapis.appcommon, s = c && c.AppCommonScreenSaverState;
  if (s) { c.setScreenSaver(off ? s.SCREEN_SAVER_OFF : s.SCREEN_SAVER_ON, function () {}, function () {}); }
};

Saver.tick = function () {
  var off = Saver.showing(), now = Date.now();
  if (off === Saver.off && (!off || Math.abs(now - Saver.at) < Saver.EVERY)) { return; }
  Saver.off = off;
  Saver.at = now;
  try { Saver.set(off); } catch (e) {}
};

Saver.start = function () { setInterval(Saver.tick, 3000); };
