// Домашний сервер (ES5): настройки, плейлист, программа передач, общее Избранное и сохранения.
// Если SERVER_URL не задан или сервер недоступен — всё работает как раньше, напрямую у провайдера.
var Srv = {
  on: false,          // сервер ответил в этом запуске
  url: '',
  VERSION: '1.2.8',
  dev: '', model: ''
};

// Значения по умолчанию: config.js может содержать только SERVER_URL
Srv.DEFAULTS = {
  EPG_URL: '', EPG_ENABLED: true, EPG_SHIFT_MIN: 0,
  COLS: 4, ROWS: 5, ADULT_PIN: '0000', ADULT_KEYWORDS: ['взросл', '18+'],
  ARCHIVE_STEP_SEC: 120, ARCHIVE_BIG_STEP_SEC: 600, EPG_PAST_HOURS: 24, EPG_FUTURE_HOURS: 24,
  EPG_TIMEOUT_MS: 60000, PLAYLIST_TIMEOUT_MS: 20000, LIVE_EDGE_SEC: 30,
  START_BUFFER_SEC: 2, START_LOW_BITRATE: false, ZAP_DELAY_MS: 400, CHLIST_HIDE_SEC: 20, ACCENT: 'crimson',
  OVERLAY_OPACITY: 75, CLOSED_GROUPS: [], EXT_GROUPS: [], CLOSED_ALLOWED: true, EXT_ALLOWED: true
};

Srv.init = function () {
  var k;
  for (k in Srv.DEFAULTS) {
    if (Srv.DEFAULTS.hasOwnProperty(k) && CONFIG[k] === undefined) { CONFIG[k] = Srv.DEFAULTS[k]; }
  }
  // адрес сервера, заданный в Tools на этом телевизоре, важнее config.js; прежние адреса сервера
  // (NAS до 0.7.6) забываем — сервер переехал, адрес берётся из config.js
  var saved = String(U.store.get('arctv.server') || '').replace(/\/+$/, '');
  // запасной сервер (NAS, 0.8.13): из config.js. Если в Tools вписан именно он — основным он не
  // становится (основной — из config.js), на него телевизор переходит сам, когда основной молчит.
  Srv.backup = String(CONFIG.SERVER_URL_BACKUP || '').replace(/\/+$/, '');
  if (Srv.OLD_URLS.indexOf(saved) >= 0 || (saved && saved === Srv.backup)) { U.store.del('arctv.server'); saved = ''; }
  Srv.primary = String(saved || CONFIG.SERVER_URL || '').replace(/\/+$/, '');
  if (Srv.backup === Srv.primary) { Srv.backup = ''; }
  Srv.url = Srv.primary;
  Srv.onBackup = false;
  setInterval(Srv.watch, Srv.WATCH_MS);
  // номер телевизора для сервера: уже запомненный → DUID → свой случайный. Запоминается навсегда,
  // чтобы на сервере не появлялась вторая карточка того же телевизора.
  Srv.dev = U.store.get('arctv.devid') || '';
  if (!Srv.dev) { try { Srv.dev = webapis.productinfo.getDuid(); } catch (e) {} }
  if (!Srv.dev) { Srv.dev = 'tv-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); }
  U.store.set('arctv.devid', Srv.dev);
  // последние полученные настройки — сразу, ещё до ответа сервера (цвет, PIN, перемотка)
  Srv.apply(Srv.local().config);
  // модель: Samsung productinfo, иначе системная информация Tizen (разрешение не нужно)
  try { Srv.model = webapis.productinfo.getRealModel ? webapis.productinfo.getRealModel() : webapis.productinfo.getModel(); } catch (e2) {}
  if (!Srv.model) {
    try { Srv.model = tizen.systeminfo.getCapability('http://tizen.org/system/model_name'); } catch (e3) {}
  }
};

// Адреса, на которых сервер был раньше (если такой задан в Tools — заменяется адресом из config.js)
Srv.OLD_URLS = [];   // с 0.8.13 адрес NAS — запасной сервер, его не забываем

Srv.enabled = function () { return Srv.url.indexOf('http') === 0; };

// pl — номер текущего плейлиста (плейлист, программа, Избранное — его); 0 — сервер до 0.6.1
Srv.q = function (plId) {
  var pl = plId !== undefined ? plId : (typeof Main !== 'undefined' && Main.plId ? Main.plId : 0);
  return '?v=' + encodeURIComponent(Srv.VERSION) + (Srv.dev ? '&dev=' + encodeURIComponent(Srv.dev) : '') +
    (Srv.model ? '&model=' + encodeURIComponent(Srv.model) : '') + (pl ? '&pl=' + pl : '');
};

// Настройки с сервера заменяют значения из config.js. Последние полученные хранятся на телевизоре
// и применяются, если сервер в этот раз не ответил.
Srv.apply = function (cfg) {
  var k;
  for (k in cfg) {
    if (!cfg.hasOwnProperty(k)) { continue; }
    if (k === 'EPG_URL' && !cfg[k]) { continue; }
    CONFIG[k] = cfg[k];
  }
  Srv.strict();
};

// ----- строгое правило закрытых групп (1.0.1) -----
// Телевизор помнит, что закрыто на ОСНОВНОМ сервере (последнее полученное от него): слова, закрытые вручную
// группы каждого плейлиста, флажок «Закрытые группы» этого ТВ. Закрытой считается группа, закрытая хоть где-то —
// на основном или на запасном (или в сохранённых настройках). При переходе на запасной ТВ становится только строже.
// Открыть — только на основном (HA): ТВ узнаёт при связи с HA, NAS — при отправке с HA.
Srv.prim = function () {
  var p = null;
  try { p = JSON.parse(U.store.get('arctv.prim') || 'null'); } catch (e) { p = null; }
  return p && typeof p === 'object' ? p : null;
};
Srv.savePrim = function (r) {
  var c = r.config || {}, pls = {}, i;
  for (i = 0; r.pls && i < r.pls.length; i++) { pls[r.pls[i].id] = r.pls[i].CLOSED_GROUPS || []; }
  if (!r.pls) { pls[0] = c.CLOSED_GROUPS || []; }          // сервер до 0.6.1 — один плейлист
  U.store.set('arctv.prim', JSON.stringify({ kw: c.ADULT_KEYWORDS || [], allowed: c.CLOSED_ALLOWED !== false, pls: pls, at: U.nowMs() }));
};
Srv.union = function (a, b) {
  var out = (a || []).slice(), i;
  for (i = 0; b && i < b.length; i++) { if (out.indexOf(b[i]) < 0) { out.push(b[i]); } }
  return out;
};
Srv.strict = function () {
  var p = Srv.prim();
  if (!p) { return; }
  CONFIG.ADULT_KEYWORDS = Srv.union(CONFIG.ADULT_KEYWORDS, p.kw);
  if (p.allowed === false) { CONFIG.CLOSED_ALLOWED = false; }
};
// Закрытые группы плейлиста id: присланные сервером + закрытые на основном
Srv.strictGroups = function (id, list) {
  var p = Srv.prim();
  return p && p.pls ? Srv.union(list, p.pls[id] || p.pls[0] || []) : (list || []);
};

// Время сервера: поправка к часам телевизора с учётом времени на запрос.
// Нет ответа — поправка 0 (время телевизора).
Srv.setTime = function (serverNow, t0) {
  var t1 = Date.now();
  if (typeof serverNow === 'number' && serverNow > 0) { U.offset = Math.round(serverNow - (t0 + t1) / 2); }
  else { U.offset = 0; }
  if (typeof UI !== 'undefined' && UI.tick && UI.el('clock')) { UI.tick(); }   // часы — сразу по новому времени
};

// Быстрая проверка связи и сверка часов. cb(ok)
Srv.ping = function (cb) {
  if (!Srv.enabled()) { U.offset = 0; cb(false); return; }
  var t0 = Date.now();
  U.get(Srv.url + '/api/ping', { timeout: 3000 }, function (err, text) {
    var r = null;
    if (!err) { try { r = JSON.parse(text); } catch (e) { r = null; } }
    Srv.setTime(r ? r.now : 0, t0);
    Srv.on = !!r;
    cb(!!r);
  });
};

// Настройки на телевизоре: {config: {...}, stamps: {ключ: когда изменено, мс}}
Srv.local = function () {
  var raw = U.store.get('arctv.tvset'), o = null;
  try { o = raw ? JSON.parse(raw) : null; } catch (e) { o = null; }
  if (!o) {   // из 0.3.x: настройки без времени изменения
    try { o = { config: JSON.parse(U.store.get('arctv.srvcfg') || '{}'), stamps: {} }; } catch (e2) { o = { config: {}, stamps: {} }; }
  }
  o.config = o.config || {};
  o.stamps = o.stamps || {};
  return o;
};

Srv.saveLocal = function (o) { U.store.set('arctv.tvset', JSON.stringify(o)); };

// Настройка изменена в Tools: сразу действует, сохраняется на телевизоре и уходит на сервер
Srv.setSetting = function (key, v) {
  var o = Srv.local(), at = U.nowMs(), ch = {};
  o.config[key] = v;
  o.stamps[key] = at;
  Srv.saveLocal(o);
  CONFIG[key] = v;
  ch[key] = { v: v, at: at };
  Srv.push('/api/tvset' + Srv.q(), { changes: ch });
};

// Адрес сервера — только для этого телевизора (это основной сервер)
Srv.setServer = function (url) {
  U.store.set('arctv.server', url);
  Srv.primary = url;
  Srv.url = url;
  Srv.onBackup = false;
  U.store.del('arctv.srvq');   // очередь для прежнего сервера не нужна
};

// ----- запасной сервер (0.8.13) -----
// Раз в 3 минуты телевизор проверяет сервер, на котором работает. Основной (Home Assistant) не
// ответил — через 20 с проверка ещё раз (не случайность ли), и если запасной (NAS) отвечает —
// переход на него. На запасном раз в 3 минуты спрашивает основной; ответил дважды (с проверкой
// через 20 с) — возврат. Видео не прерывается: потоки идут от провайдера напрямую. При переходе
// Избранное и сохранения берутся с того сервера, на который перешли (на NAS — его копия, может быть
// старее), и новые изменения синхронизируются с ним.
Srv.WATCH_MS = 180000;
Srv.CONFIRM_MS = 20000;

// Проверить сервер по адресу, ничего не меняя. cb(ok)
Srv.probe = function (url, cb) {
  U.get(url + '/api/ping', { timeout: 4000 }, function (err, text) {
    var r = null;
    if (!err) { try { r = JSON.parse(text); } catch (e) { r = null; } }
    cb(!!(r && r.ok));
  });
};

Srv.switchTo = function (toBackup) {
  Srv.onBackup = toBackup;
  Srv.url = toBackup ? Srv.backup : Srv.primary;
  Srv.on = true;
  if (typeof UI !== 'undefined' && UI.toast) {
    UI.toast(toBackup ? 'Основной сервер не отвечает — работаю через запасной' : 'Основной сервер снова на связи', 5000);
  }
  Srv.sync(function (ok) { if (ok && typeof UI !== 'undefined') { UI.favChanged(); } });
};

// Проверка: на основном — жив ли он; на запасном — вернулся ли основной. Вывод — после повтора через 20 с.
Srv.watch = function () {
  if (!Srv.backup || !Srv.enabled() || Srv.watching) { return; }
  Srv.watching = true;
  var onB = Srv.onBackup;
  function check(cb) { Srv.probe(Srv.primary, cb); }
  check(function (ok) {
    if (onB ? !ok : ok) { Srv.watching = false; return; }          // всё как было
    setTimeout(function () {
      check(function (ok2) {
        if (onB !== Srv.onBackup || (onB ? !ok2 : ok2)) { Srv.watching = false; return; }
        if (onB) { Srv.watching = false; Srv.switchTo(false); return; }
        Srv.probe(Srv.backup, function (ok3) {
          Srv.watching = false;
          if (ok3) { Srv.switchTo(true); }
        });
      });
    }, Srv.CONFIRM_MS);
  });
};

// С сервера: общие и свои настройки этого телевизора с временем изменения.
// Для каждой настройки побеждает более позднее изменение (сервер или Tools на телевизоре).
Srv.loadConfig = function (cb, tried) {
  Srv.on = false;
  if (!Srv.enabled()) { U.offset = 0; cb(); return; }
  var t0 = Date.now();
  U.get(Srv.url + '/api/config' + Srv.q(), { timeout: 4000 }, function (err, text) {
    // основной не ответил — сразу пробуем запасной (и наоборот), один раз (0.8.13)
    if (err && Srv.backup && !tried) {
      var toBackup = !Srv.onBackup;
      Srv.onBackup = toBackup;
      Srv.url = toBackup ? Srv.backup : Srv.primary;
      Srv.loadConfig(function () {
        if (!Srv.on) { Srv.onBackup = !toBackup; Srv.url = Srv.onBackup ? Srv.backup : Srv.primary; }
        else if (typeof UI !== 'undefined' && UI.toast) { UI.toast(toBackup ? 'Основной сервер не отвечает — работаю через запасной' : 'Основной сервер снова на связи', 5000); }
        cb();
      }, true);
      return;
    }
    var r = null, o = Srv.local(), cfg, st, k;
    if (!err) { try { r = JSON.parse(text); } catch (e) { r = null; } }
    Srv.setTime(r ? r.now : 0, t0);
    if (r && r.config) {
      Srv.on = true;
      Srv.info = r;
      if (typeof Hol !== 'undefined') { Hol.sync(r.holAt); }   // календарь праздников изменился — забрать
      cfg = r.config;
      st = r.stamps || {};
      for (k in o.stamps) {
        if (o.stamps.hasOwnProperty(k) && o.stamps[k] > (st[k] || 0)) { cfg[k] = o.config[k]; st[k] = o.stamps[k]; }
      }
      Srv.saveLocal({ config: cfg, stamps: st });
      if (!Srv.onBackup) { Srv.savePrim(r); }             // ответ основного — запомнить, что на нём закрыто
      Srv.apply(cfg);
    } else {
      Srv.apply(o.config);
    }
    cb();
  });
};

Srv.playlist = function (cb) {
  U.get(Srv.url + '/api/playlist' + Srv.q(), { timeout: 15000 }, cb);   // dev — плейлист только разрешённым телевизорам
};

// Сервер обновляет плейлист и программу у провайдера. Ход обновления спрашиваем раз в секунду:
// onStep(text, pct) — для экрана (pct от 0 до 100 или -1, если неизвестно), cb() — закончил.
Srv.refresh = function (onStep, cb) {
  var started = Date.now(), fails = 0, finished = false;
  function done() { if (!finished) { finished = true; cb(); } }
  function poll() {
    if (finished) { return; }
    if (Date.now() - started > 5 * 60 * 1000) { done(); return; }
    U.get(Srv.url + '/api/progress', { timeout: 3000 }, function (err, text) {
      var r = null;
      if (!err) { try { r = JSON.parse(text); } catch (e) { r = null; } }
      if (!r) { fails++; if (fails >= 3) { done(); } else { setTimeout(poll, 1000); } return; }
      fails = 0;
      if (!r.running) { done(); return; }
      if (r.stage === 'playlist') { onStep('Сервер скачивает плейлист…', -1); }
      else if (r.stage === 'epg') {
        onStep('Сервер скачивает программу передач…' + (r.pct >= 0 ? ' ' + r.pct + '%' : (r.kb ? ' ' + r.kb + ' КБ' : '')), r.pct);
      }
      else if (r.stage === 'save') { onStep('Сервер сохраняет программу передач…', 100); }
      setTimeout(poll, 1000);
    });
  }
  onStep('Сервер обновляет плейлист и программу…', -1);
  U.post(Srv.url + '/api/refresh', '', { timeout: 5000 }, function (err) {
    if (err) { done(); return; }
    setTimeout(poll, 500);
  });
};

// ----- очередь изменений: если сервер недоступен, изменения ждут на телевизоре -----

Srv.queue = function () {
  var raw = U.store.get('arctv.srvq'), q = [];
  try { q = raw ? JSON.parse(raw) : []; } catch (e) { q = []; }
  return q;
};

Srv.push = function (path, body) {
  if (!Srv.enabled()) { return; }
  var q = Srv.queue();
  q.push({ p: path, b: body });
  if (q.length > 300) { q = q.slice(q.length - 300); }
  U.store.set('arctv.srvq', JSON.stringify(q));
  Srv.flush();
};

Srv.flushing = false;
Srv.flush = function (cb) {
  if (Srv.flushing || !Srv.enabled()) { if (cb) { cb(false); } return; }
  var q = Srv.queue();
  if (!q.length) { if (cb) { cb(true); } return; }
  Srv.flushing = true;
  U.post(Srv.url + q[0].p, JSON.stringify(q[0].b), { timeout: 5000 }, function (err) {
    Srv.flushing = false;
    if (err) { if (cb) { cb(false); } return; }
    var rest = Srv.queue();
    rest.shift();
    U.store.set('arctv.srvq', JSON.stringify(rest));
    Srv.flush(cb);
  });
};

// ----- синхронизация Избранного и позиций -----
// Сначала уходят изменения из очереди, потом берётся состояние сервера.
// При первой синхронизации Избранное телевизора добавляется к серверному (ничего не теряется).
Srv.sync = function (cb) {
  cb = cb || function () {};
  if (!Srv.enabled()) { cb(false); return; }
  Srv.flush(function (ok) {
    if (!ok) { U.offset = 0; cb(false); return; }
    var t0 = Date.now();
    U.get(Srv.url + '/api/state' + Srv.q(), { timeout: 5000 }, function (err, text) {
      var st = null;
      if (!err) { try { st = JSON.parse(text); } catch (e) { st = null; } }
      Srv.setTime(st ? st.now : 0, t0);
      if (!st || !st.favorites) { cb(false); return; }
      Srv.on = true;
      if (!U.store.get('arctv.favsynced')) {
        var local = UI.favList(), add = [], i;
        for (i = 0; i < local.length; i++) { if (st.favorites.indexOf(local[i]) < 0) { add.push(local[i]); st.favorites.push(local[i]); } }
        if (add.length) { Srv.push('/api/fav', { add: add, pl: Main.plId || undefined }); }
        U.store.set('arctv.favsynced', '1');
      }
      // Избранное всех плейлистов — на телевизор (без сервера каждый плейлист со своим), на экран — текущего
      if (st.fav) {
        for (i in st.fav) { if (st.fav.hasOwnProperty(i)) { U.store.set('arctv.fav.' + i, JSON.stringify(st.fav[i])); } }
      }
      UI.favSet(st.fav && Main.plId ? (st.fav[Main.plId] || []) : st.favorites);
      UI.savesSet(st.saves || []);
      cb(true);
    });
  });
};
