// ArcTV — слой Samsung Orsay (2012–2014, серия H). Подключается ПОСЛЕДНИМ, после main.js.
// Код Tizen (ui.js, epg.js, playlist.js, server.js, main.js, player.js) не меняется: здесь только
// то, что на Orsay устроено иначе — кнопки, плеер SEF, номер телевизора, выход, готовность виджета.
// Строго ES5. Проверено пробным виджетом 0.1.6 (см. ArcTV.md, «Orsay — что выяснено»).

var Orsay = { onTV: false, widget: null, tvKey: null, plugin: null, sef: null, sefOpen: false, audioCur: 0 };

try { Orsay.widget = new Common.API.Widget(); Orsay.onTV = true; } catch (e) {}
try { Orsay.tvKey = new Common.API.TVKeyValue(); } catch (e) {}
try { Orsay.plugin = new Common.API.Plugin(); } catch (e) {}

Orsay.$ = function (id) { return document.getElementById(id); };
Orsay.call = function (f) { try { return f(); } catch (e) { return null; } };

// ----- память (0.7.6) -----
// localStorage у Orsay ненадёжен: 04.11 без выдёргивания вилки пропали все копии плейлиста. Поэтому всё,
// что приложение сохраняет, пишется ещё и в файл флеш-памяти телевизора (FileSystem, папка
// /mtd_down/common/ArcTV — постоянное имя, не зависит от версии виджета). Чтение — из localStorage,
// пусто — из файла (и localStorage восстанавливается). Файл — JSON только из ASCII (кириллица как \uXXXX),
// чтобы не зависеть от того, как Orsay пишет в файл не-латинские буквы.
Orsay.DIR = 'ArcTV';
Orsay.fs = null;
try { Orsay.fs = new FileSystem(); } catch (e) {}
Orsay.fsReady = function () {
  var fs = Orsay.fs;
  if (!fs) { return false; }
  if (Orsay.dirOk) { return true; }
  try { if (fs.isValidCommonPath(Orsay.DIR) !== 1) { fs.createCommonDir(Orsay.DIR); } } catch (e) {}
  try { Orsay.dirOk = fs.isValidCommonPath(Orsay.DIR) === 1; } catch (e2) { Orsay.dirOk = false; }
  return Orsay.dirOk;
};
Orsay.fname = function (k) { return Orsay.DIR + '/' + String(k).replace(/[^A-Za-z0-9._-]/g, '_') + '.json'; };
Orsay.ascii = function (s) {
  return s.replace(/[\u007f-￿]/g, function (c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
};
Orsay.fileGet = function (k) {
  var fs = Orsay.fs, f = null, t = null, v = null;
  if (!Orsay.fsReady()) { return null; }
  try {
    f = fs.openCommonFile(Orsay.fname(k), 'r');
    if (f) { t = f.readAll(); }
  } catch (e) { t = null; }
  if (f) { try { fs.closeCommonFile(f); } catch (e2) {} }
  if (typeof t !== 'string' || !t) { return null; }
  try { v = JSON.parse(t); } catch (e3) { return null; }
  return typeof v === 'string' ? v : null;
};
Orsay.fileSet = function (k, v) {
  var fs = Orsay.fs, f = null, ok = false;
  if (!Orsay.fsReady()) { return false; }
  try {
    f = fs.openCommonFile(Orsay.fname(k), 'w');
    if (f) { ok = f.writeAll(Orsay.ascii(JSON.stringify(String(v)))) !== false; }
  } catch (e) { ok = false; }
  if (f) { try { fs.closeCommonFile(f); } catch (e2) {} }
  return ok;
};
Orsay.fileDel = function (k) {
  if (!Orsay.fsReady()) { return; }
  try { Orsay.fs.deleteCommonFile(Orsay.fname(k)); } catch (e) {}
};
Orsay.lsGet = function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } };
Orsay.lsSet = function (k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } };
Orsay.fromFile = {};    // какие ключи в этом запуске пришлось взять из файла (для экрана ошибки)
if (Orsay.fs) {
  U.store = {
    get: function (k) {
      var v = Orsay.lsGet(k);
      if (v !== null && v !== undefined) { return v; }
      v = Orsay.fileGet(k);
      if (v !== null) { Orsay.fromFile[k] = true; Orsay.lsSet(k, v); }
      return v;
    },
    set: function (k, v) {
      var a = Orsay.lsSet(k, v), b = Orsay.fileSet(k, v);
      return a || b;
    },
    del: function (k) {
      try { window.localStorage.removeItem(k); } catch (e) {}
      Orsay.fileDel(k);
    },
    // для экрана «нужен сервер»: что есть в памяти телевизора и в файле
    has: function (k) { return { ls: !!Orsay.lsGet(k), file: !!Orsay.fileGet(k) }; }
  };
  // Первый запуск 0.7.6: то, что уже лежит в localStorage, один раз копируется в файлы
  // (дальше каждая запись идёт в оба места). Через 8 с — не мешать запуску.
  setTimeout(function () {
    var ls, i, k, v;
    if (Orsay.fileGet('arctv.fscopy') === '1') { return; }
    try { ls = window.localStorage; } catch (e) { return; }
    try {
      for (i = 0; i < ls.length; i++) {
        k = ls.key(i);
        if (k && k.indexOf('arctv.') === 0) { v = ls.getItem(k); if (v) { Orsay.fileSet(k, v); } }
      }
    } catch (e2) { return; }
    Orsay.fileSet('arctv.fscopy', '1');
  }, 8000);
}

// ----- кнопки -----
// Коды пульта Orsay (сняты на UE22H5600). Menu и Source до приложения не доходят.
Orsay.KEYS = {
  29443: 'ok', 4: 'left', 29460: 'up', 5: 'right', 29461: 'down',
  88: 'back', 45: 'exit', 68: 'chup', 65: 'chdown',
  108: 'red', 20: 'green', 21: 'yellow', 22: 'blue',
  71: 'play', 74: 'pause', 70: 'stop', 69: 'rw', 72: 'ff',
  31: 'info', 75: 'tools', 651: 'guide',
  17: 'digit0', 101: 'digit1', 98: 'digit2', 6: 'digit3', 8: 'digit4',
  9: 'digit5', 10: 'digit6', 12: 'digit7', 13: 'digit8', 14: 'digit9'
};
if (Orsay.onTV) { Main.keyMap = Orsay.KEYS; }   // в браузере (проверка на ПК) остаётся клавиатура Tizen

Main.registerKeys = function () {
  var p = Orsay.plugin, k = Orsay.tvKey, names, i;
  if (!p || !k) { return; }
  names = ['KEY_RED', 'KEY_GREEN', 'KEY_YELLOW', 'KEY_BLUE', 'KEY_INFO', 'KEY_TOOLS', 'KEY_GUIDE', 'KEY_CH_UP', 'KEY_CH_DOWN',
    'KEY_PLAY', 'KEY_PAUSE', 'KEY_STOP', 'KEY_RW', 'KEY_FF', 'KEY_RETURN', 'KEY_EXIT', 'KEY_ENTER',
    'KEY_UP', 'KEY_DOWN', 'KEY_LEFT', 'KEY_RIGHT',
    'KEY_0', 'KEY_1', 'KEY_2', 'KEY_3', 'KEY_4', 'KEY_5', 'KEY_6', 'KEY_7', 'KEY_8', 'KEY_9'];
  for (i = 0; i < names.length; i++) {
    if (typeof k[names[i]] === 'number') { try { p.registKey(k[names[i]]); } catch (e2) {} }
  }
  Orsay.tvVolume();
};

// Скринсейвер: просьба до показа виджета теряется, поэтому решает и повторяет saver.js (1.2.9)
if (Orsay.onTV) {
  Saver.set = function (off) {
    var p = Orsay.plugin;
    if (!p) { return; }
    if (off) { p.setOffScreenSaver(); } else { p.setOnScreenSaver(); }
  };
}

// Громкость и Mute — телевизору: тогда он сам меняет громкость и показывает свою шкалу.
// Телевизор принимает это только после показа виджета (onShow), раньше — игнорирует; поэтому
// повторяем в onShow и ещё дважды с задержкой. SetBannerState(1) — показывать шкалу громкости.
Orsay.tvVolume = function () {
  var p = Orsay.plugin, k = Orsay.tvKey, ac = Orsay.$('pluginObjectAppCommon'), codes = [7, 11, 27], i;
  if (k) { codes = [k.KEY_VOL_UP || 7, k.KEY_VOL_DOWN || 11, k.KEY_MUTE || 27]; }
  for (i = 0; i < codes.length; i++) {
    if (p) { try { p.unregistKey(codes[i]); } catch (e1) {} }
    if (ac) { try { ac.UnregisterKey(codes[i]); } catch (e2) {} }
  }
  if (p && p.SetBannerState) { try { p.SetBannerState(1); } catch (e3) {} }
  try { Orsay.$('pluginObjectNNavi').SetBannerState(1); } catch (e4) {}
};
window.onShow = function () { Orsay.tvVolume(); };
setTimeout(Orsay.tvVolume, 1500);
setTimeout(Orsay.tvVolume, 4000);

// ----- громкость -----
// Запасной путь: если кнопка громкости всё же пришла приложению (телевизор не отпустил её) —
// меняем громкость сами через плагин Audio и показываем уровень внизу экрана.
Orsay.VOL = { 7: 'up', 11: 'down', 27: 'mute' };
Orsay.volume = function (code) {
  var a = Orsay.$('pluginAudio'), k = Orsay.tvKey, act, v, m;
  if (k) {
    if (code === k.KEY_VOL_UP) { act = 'up'; } else if (code === k.KEY_VOL_DOWN) { act = 'down'; } else if (code === k.KEY_MUTE) { act = 'mute'; }
  }
  act = act || Orsay.VOL[code];
  if (!act || !a) { return false; }
  try {
    if (act === 'mute') {
      m = a.GetUserMute() ? 0 : 1;
      a.SetUserMute(m);
      UI.toast(m ? 'Звук выключен' : 'Звук включён', 1500);
    } else {
      if (a.GetUserMute()) { a.SetUserMute(0); }
      a.SetVolumeWithKey(act === 'up' ? 0 : 1);
      v = a.GetVolume();
      UI.toast('Громкость: ' + v, 1500);
    }
  } catch (e) { return false; }
  return true;
};

// Return и Exit телевизор обрабатывает сам (выход в Smart Hub) — запрещаем, решает приложение
Orsay.tizenOnKey = Main.onKey;
Main.onKey = function (e) {
  var a = Main.keyMap[e.keyCode];
  if (Orsay.onTV && !a && Orsay.volume(e.keyCode)) { return; }
  if (Orsay.onTV && (a === 'back' || a === 'exit')) { try { Orsay.widget.blockNavigation(e); } catch (ex) {} }
  Orsay.tizenOnKey(e);
};

Main.exit = function () {
  try { Player.stop(); } catch (e) {}
  if (Orsay.widget) { try { Orsay.widget.sendExitEvent(); return; } catch (e2) {} }
  try { window.close(); } catch (e3) {}
};

// ----- номер и модель телевизора -----
// DUID — плагин NNavi по MAC (плагин Network). Тот же номер, что у пробного виджета: телевизор уже разрешён.
Orsay.duid = function () {
  var net = Orsay.$('pluginNetwork'), nn = Orsay.$('pluginObjectNNavi'), i, mac, d;
  for (i = 0; i < 2; i++) {
    mac = Orsay.call(function () { return net.GetMAC(i); });
    if (typeof mac === 'string' && /^[0-9a-fA-F:]{12,17}$/.test(mac)) {
      d = Orsay.call(function () { return nn.GetDUID(mac); });
      if (typeof d === 'string' && d.length > 5) { return d; }
    }
  }
  return '';
};
Orsay.tizenSrvInit = Srv.init;
Srv.init = function () {
  var d, m;
  if (Orsay.onTV && !U.store.get('arctv.devid')) {
    d = Orsay.duid() || U.store.get('arctv.dev') || '';     // arctv.dev — номер пробного виджета
    if (d) { U.store.set('arctv.devid', d); }
  }
  Orsay.tizenSrvInit();
  if (Orsay.onTV) {
    m = Orsay.call(function () { return Orsay.$('pluginTV').GetProductCode(1); });
    Srv.model = (typeof m === 'string' && m) ? m : 'Orsay';
  }
};
Srv.VERSION = Srv.VERSION + '-orsay';

// ----- плеер SEF -----
// SEF Player — самый быстрый на Orsay (~1 с до картинки), архив работает. Видео под страницей,
// страница при просмотре прозрачная (как на Tizen). HLS нужна приписка |COMPONENT=HLS.
Orsay.SEF_ERR = { 1: 'нет соединения', 2: 'нужна авторизация', 3: 'поток не найден', 4: 'сеть отключилась', 6: 'ошибка показа' };
Orsay.hls = function (url) {
  return (/\.m3u8/i.test(url) && url.indexOf('|COMPONENT=') < 0) ? url + '|COMPONENT=HLS' : url;
};
Orsay.tizen = {
  init: Player.init, stopEngine: Player._stopEngine, open: Player._open, pause: Player.pause, resume: Player.resume,
  resolution: Player.resolution, audioTracks: Player._audioTracks, nextAudio: Player.nextAudio
};
Player.useSef = false;

Player.init = function () {
  Orsay.tizen.init();
  Orsay.sef = Orsay.$('pluginSef');
  Player.useSef = !!(Orsay.onTV && Orsay.sef);
  if (Player.useSef) { Player.useAvplay = false; }
};

Player._stopEngine = function () {
  if (!Player.useSef) { Orsay.tizen.stopEngine(); return; }
  Player.sid++;
  if (Orsay.sefOpen) {
    Orsay.sefOpen = false;
    try { Orsay.sef.Execute('Stop'); } catch (e1) {}
    try { Orsay.sef.Close(); } catch (e2) {}
  }
};

Player._open = function (url) {
  if (!Player.useSef) { Orsay.tizen.open(url); return; }
  Player._cancelPending();
  Player._stopEngine();
  var sid = Player.sid, s = Orsay.sef, r;
  Player.curMs = 0;
  Player.startMs = 0;
  Player.res = '';
  Player.buffering = false;
  Player.audioN = -1;
  Player.audioAt = 0;
  Orsay.audioCur = 0;
  Player.t0 = Date.now();
  Player.playedAt = Date.now();
  try {
    s.Open('Player', '1.000', 'Player');
    Orsay.sefOpen = true;
    s.OnEvent = function (ev, p1) { Orsay.sefEvent(sid, ev, p1); };
    s.Execute('InitPlayer', Orsay.hls(url));
    s.Execute('SetDisplayArea', 0, 0, 1280, 720);
    r = s.Execute('StartPlayback', 0);
    if (r === -1 || r === false) { Player._err(sid, 'SEF: не запустился'); }
  } catch (ex) {
    Player._err(sid, 'SEF: ' + (ex && ex.message ? ex.message : ex));
  }
};

Orsay.sefEvent = function (sid, ev, p1) {
  if (sid !== Player.sid) { return; }
  ev = +ev;
  if (ev === 14) {                                   // время воспроизведения, мс
    Player.curMs = +p1 || 0;
    if (!Player.startMs) { Player._started(sid); }
  } else if (ev === 11) {                            // буферизация началась
    if (!Player.startMs) { return; }
    Player.buffering = true;
    Player.bufAt = Date.now();
    if (Player.onState) { Player.onState('buffering'); }
  } else if (ev === 12) {                            // буферизация закончилась
    Player.buffering = false;
    Player._started(sid);
  } else if (ev === 8) {                             // поток закончился
    if (Player.onState) { Player.onState('ended'); }
  } else if (Orsay.SEF_ERR[ev]) {
    Player._err(sid, 'SEF: ' + Orsay.SEF_ERR[ev]);
  }
};

Player.pause = function () {
  if (!Player.useSef) { Orsay.tizen.pause(); return; }
  try { Orsay.sef.Execute('Pause'); } catch (e) {}
};
Player.resume = function () {
  if (!Player.useSef) { Orsay.tizen.resume(); return; }
  try { Orsay.sef.Execute('Resume'); } catch (e) {}
};

Player.resolution = function () {
  if (!Player.useSef) { return Orsay.tizen.resolution(); }
  if (Player.res || !Player.startMs) { return Player.res; }
  var r = Orsay.call(function () { return Orsay.sef.Execute('GetVideoResolution'); }), m;
  m = /(\d{3,4})\D+(\d{3,4})/.exec(String(r || ''));
  if (m) { Player.res = m[1] + 'x' + m[2]; }
  return Player.res;
};

// Звуковые дорожки: тип 1 — звук
Player._audioTracks = function () {
  if (!Player.useSef) { return Orsay.tizen.audioTracks(); }
  var out = [], n, i, lang;
  if (!Player.startMs || !Orsay.sefOpen) { return out; }
  n = +Orsay.call(function () { return Orsay.sef.Execute('GetTotalNumOfStreamID', 1); }) || 0;
  for (i = 0; i < n && i < 16; i++) {
    lang = Orsay.call(function () { return Orsay.sef.Execute('GetStreamLanguageInfo', 1, i); });
    out.push({ index: i, lang: lang ? String(lang) : '' });
  }
  return out;
};
Player.nextAudio = function () {
  if (!Player.useSef) { return Orsay.tizen.nextAudio(); }
  var t = Player._audioTracks(), k;
  Player.audioN = t.length;
  if (t.length < 2) { return null; }
  k = (Orsay.audioCur + 1) % t.length;
  try { Orsay.sef.Execute('SetStreamID', 1, t[k].index); } catch (e) { return null; }
  Orsay.audioCur = k;
  return { i: k + 1, n: t.length, lang: Orsay.langName(t[k].lang) };
};
// SEF отдаёт язык числом (код ISO 639-2 буквами в байтах) или строкой — показываем, что поняли
Orsay.langName = function (v) {
  var n = +v, s = '';
  if (n > 0 && n < 0x7FFFFFFF) {
    while (n > 0) { s = String.fromCharCode(n & 255) + s; n = n >> 8; }
    return /^[a-z]{2,3}$/i.test(s) ? s.toLowerCase() : '';
  }
  return /^[a-z]{2,3}$/i.test(String(v || '')) ? String(v).toLowerCase() : '';
};

// ----- запуск и выход -----
// Ранний выход: Exit/Return, пока приложение ещё не запустилось (ошибка в коде)
document.addEventListener('keydown', function (e) {
  if (window.Main && Main.started) { return; }
  if (Orsay.onTV && (e.keyCode === 45 || e.keyCode === 88)) {
    try { Orsay.widget.blockNavigation(e); Orsay.widget.sendExitEvent(); } catch (ex) {}
  }
}, false);

Orsay.tizenOnload = window.onload;
window.onload = function () {
  // кнопки приходят элементу с фокусом — держим фокус на невидимой ссылке (события всплывают к document)
  var a = Orsay.$('orsay-anchor');
  if (a) { a.focus(); }
  if (Orsay.widget) { try { Orsay.widget.sendReadyEvent(); } catch (e) {} }
  Orsay.tizenOnload();
};
// Приложение на Orsay в фоне не живёт: при выходе — освободить плеер
window.onunload = function () { try { Player.stop(); } catch (e) {} };
