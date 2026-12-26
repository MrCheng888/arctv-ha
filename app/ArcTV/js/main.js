// Запуск приложения и обработка пульта (ES5)
var Main = {};

Main.keyMap = {
  13: 'ok', 37: 'left', 38: 'up', 39: 'right', 40: 'down',
  10009: 'back', 27: 'back', 8: 'back',
  427: 'chup', 428: 'chdown', 33: 'chup', 34: 'chdown',
  403: 'red', 404: 'green', 405: 'yellow', 406: 'blue',
  415: 'play', 19: 'pause', 10252: 'playpause', 413: 'stop',
  412: 'rw', 417: 'ff', 10182: 'exit', 457: 'info', 10135: 'tools', 458: 'guide'
};

Main.registerKeys = function () {
  try {
    if (typeof tizen === 'undefined' || !tizen.tvinputdevice) { return; }
    var names = ['ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue', 'ChannelUp', 'ChannelDown',
      'MediaPlay', 'MediaPause', 'MediaStop', 'MediaRewind', 'MediaFastForward', 'MediaPlayPause', 'Info', 'Tools', 'Guide', 'Exit',
      '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
    var i;
    for (i = 0; i < names.length; i++) {
      try { tizen.tvinputdevice.registerKey(names[i]); } catch (e) {}
    }
  } catch (ex) {}
};

Main.onKey = function (e) {
  var code = e.keyCode, action = Main.keyMap[code];
  if (!action && code >= 48 && code <= 57) { action = 'digit' + (code - 48); }
  if (!action && code >= 96 && code <= 105) { action = 'digit' + (code - 96); }
  // запасной путь: цифра по e.key (если код клавиши нестандартный)
  if (!action && typeof e.key === 'string' && /^[0-9]$/.test(e.key)) { action = 'digit' + e.key; }
  if (!action) { return; }
  if (e.preventDefault) { e.preventDefault(); }
  // окно домофона (0.7.9) — первым: OK / зелёная, красная, Return / Exit; остальные кнопки проходят дальше
  if (typeof Door !== 'undefined' && Door.key(action)) { return; }
  // выход из приложения с подтверждением: выходит только та же кнопка (Exit или Return), остальные отменяют
  if (UI.exitOpen) {
    // осознанный выход — потом с экрана групп. 1.1.4: ветка «иначе» была в комментарии — другая кнопка табличку не убирала
    if (action === UI.exitKey) { if (typeof Resume !== 'undefined') { Resume.clear(); } Main.exit(); } else { UI.closeExit(); }
    return;
  }
  if (action === 'exit') { UI.askExit('exit'); return; }
  if (Main.errorMode) {
    if (action === 'ok') { Main.errorMode = false; Main.start(); }
    else if (action === 'back') { UI.askExit(); }
    return;
  }
  if (Main.loading) { if (action === 'back') { UI.askExit(); } return; }
  if (Main.swallowOk && action === 'ok') { return; }
  if (Main.waitEpg) {
    if (action === 'ok') { Main.longOk(e, false); }
    else if (action === 'back') { UI.askExit(); }
    return;
  }
  UI.keyRepeat = !!e.repeat;   // кнопку держат (автоповтор)
  try { UI.handle(action); }
  catch (ex) { Main.debug('Ошибка: ' + (ex && ex.message ? ex.message : ex) + ' [' + action + ', ' + UI.screen + ']'); }
};

// Временная диагностическая строка внизу экрана (5 секунд)
Main.debug = function (text) {
  var d = document.getElementById('dbg');
  if (!d) { return; }
  d.innerHTML = UI.esc(text);
  d.style.display = 'block';
  if (Main.dbgTimer) { clearTimeout(Main.dbgTimer); }
  Main.dbgTimer = setTimeout(function () { d.style.display = 'none'; }, 5000);
};

Main.exit = function () {
  try {
    if (typeof tizen !== 'undefined' && tizen.application) { tizen.application.getCurrentApplication().exit(); return; }
  } catch (e) {}
  try { window.close(); } catch (e2) {}
};

Main.showError = function (text) {
  Main.errorMode = true;
  Main.loading = false;
  UI.splash(text + '<br><br><span style="font-size:28px;color:#77808b">OK повторить &nbsp;&nbsp; Exit выход</span>', false);
};

// Возвращает true, если загрузка программы передач началась.
// С сервером: сначала быстрый кусок «сейчас» (экран загрузки закрывается за секунды),
// потом в фоне вся программа на глубину архива. Сервер не ответил — напрямую у провайдера.
Main.loadEpg = function (parsed) {
  if (!CONFIG.EPG_ENABLED && CONFIG.EPG_ENABLED !== undefined) { return false; }
  if (EPG.loading) { return false; }
  if (Srv.on) {
    EPG.loadServer('now', function (err) {
      if (err) { Main.loadEpgDirect(parsed, true); return; }
      Main.epgDone(null);
      setTimeout(Main.loadEpgFull, 1500);
    }, 'main');
    return true;
  }
  return Main.loadEpgDirect(parsed, false);
};

// started=true: экран ожидания уже показан, при ошибке его нужно закрыть
Main.loadEpgDirect = function (parsed, started) {
  var url = CONFIG.EPG_URL || parsed.epgUrl;
  if (!url || EPG.loading) { if (started) { Main.epgDone('нет адреса программы'); } return false; }
  // без расширенных групп — их программа грузится только в расширенном режиме
  EPG.load(url, Main.channelsOf(false), function (err) {
    Main.epgDone(err);
    if (!err && UI.extMode) { Main.loadEpgExt(); }
  });
  return true;
};

// Каналы основных и закрытых групп (ext=false) или только расширенных (ext=true)
Main.channelsOf = function (ext) {
  var out = [], i, list = Main.parsed ? Main.parsed.channels : [];
  for (i = 0; i < list.length; i++) { if (!!list[i].g.ext === ext) { out.push(list[i]); } }
  return out;
};

// tvg-id, которые есть только у каналов расширенных групп: {id: true}
Main.extIds = function () {
  var ext = {}, other = {}, i, c, list = Main.parsed ? Main.parsed.channels : [];
  for (i = 0; i < list.length; i++) { c = list[i]; if (c.tvgId) { (c.g.ext ? ext : other)[c.tvgId] = true; } }
  for (c in other) { if (other.hasOwnProperty(c)) { delete ext[c]; } }
  return ext;
};

// Вся программа с сервера, в фоне (в расширенном режиме — затем и расширенных групп)
Main.loadEpgFull = function () {
  if (!Srv.on || EPG.loading) { return; }
  EPG.loadServer('full', function (err) {
    if (!err) { UI.updateProgress(); }
    if (UI.extMode) { Main.loadEpgExt(); }
  }, 'main');
};

// Программа расширенных групп: с сервера, без сервера — напрямую у провайдера (их немного).
// Если сейчас грузится другая программа — ждём её конца.
Main.loadEpgExt = function () {
  if (!UI.extMode || !Main.parsed) { return; }
  if (EPG.loading || Main.loading) { clearTimeout(Main.extTimer); Main.extTimer = setTimeout(Main.loadEpgExt, 2000); return; }
  var done = function (err) {
    if (!UI.extMode) { EPG.drop(Main.extIds()); return; }
    UI.updateProgress();
    if (UI.screen === 'channels' || UI.screen === 'groups') { UI.refresh(false); }
    if (err) { UI.toast('Программа расширенных групп не загрузилась (' + err + ')', 4000); }
  };
  if (Srv.on) {
    EPG.loadServer('full', function (err) {
      if (!err) { done(null); return; }
      Main.loadEpgExtDirect(done);
    }, 'ext');
  } else {
    Main.loadEpgExtDirect(done);
  }
};

Main.loadEpgExtDirect = function (done) {
  var url = CONFIG.EPG_URL || (Main.parsed && Main.parsed.epgUrl), list = Main.channelsOf(true);
  if (!url || !list.length) { done(list.length ? 'нет адреса программы' : null); return; }
  EPG.load(url, list, done, true);
};

Main.epgDone = function (err) {
  Main.epgError = err;
  UI.updateProgress();
  if (Main.waitEpg || Main.bgWait) {
    Main.endWait();
    Main.bgStop();
    // «Сервер недоступен» было видно на экране загрузки — после загрузки не повторяем
    if (err) { UI.toast('Программа передач не загрузилась (' + err + ')', 5000); }
    else if (Main.reloading && !Main.offline) { UI.toast('Плейлист и программа передач обновлены'); }
    Main.offline = false;
  }
  Main.reloading = false;
};

// Экран загрузки держится до конца загрузки программы передач.
// Удержание OK (около секунды) закрывает его раньше — программа догружается в фоне.
// Подсказка справа от хода загрузки, пока можно пропустить ожидание удержанием OK
Main.SKIP_HINT = '<span class="sp-hint">Удерживайте <span class="key">OK</span>, чтобы пропустить</span>';

// Без сервера (0.7.6) экран загрузки не держим: подсказки «Удерживайте OK» нет, через OFFLINE_WAIT_MS от
// появления экрана загрузки (Main.waitFrom) — плитки, программа догружается в фоне (строка под плитками).
Main.OFFLINE_WAIT_MS = 5000;
Main.waitFrom = 0;

// С сервером программа «на сейчас» приходит за секунду-две — подсказка появляется, только если
// ожидание затянулось дольше HINT_AFTER_MS (0.7.8), чтобы не мелькала зря.
Main.HINT_AFTER_MS = 3000;

Main.startWait = function () {
  var off = Srv.enabled() && !Srv.on, t0 = Date.now();
  var hint = function () { return !off && Date.now() - t0 >= Main.HINT_AFTER_MS ? Main.SKIP_HINT : ''; };
  Main.waitEpg = true;
  UI.splash('Загрузка программы передач…');
  if (Main.waitTimer) { clearInterval(Main.waitTimer); }
  Main.waitTimer = setInterval(function () {
    UI.el('splash-text').innerHTML = 'Загрузка программы передач…' + (EPG.progress ? ' ' + EPG.progress + '%' : '') + hint();
    UI.splashBar(EPG.progress || 0);
  }, 500);
  if (Main.offTimer) { clearTimeout(Main.offTimer); Main.offTimer = null; }
  if (off) {
    Main.offTimer = setTimeout(function () { Main.offTimer = null; Main.skipWait(); },
      Math.max(0, Main.OFFLINE_WAIT_MS - (Date.now() - (Main.waitFrom || Date.now()))));
  }
};

Main.endWait = function () {
  Main.waitEpg = false;
  if (Main.offTimer) { clearTimeout(Main.offTimer); Main.offTimer = null; }
  Main.okDownAt = 0;
  if (Main.waitTimer) { clearInterval(Main.waitTimer); Main.waitTimer = null; }
  UI.hideSplash();
};

Main.LONG_OK_MS = 800;

// Отслеживание удержания OK: по автоповтору keydown и по keyup
Main.longOk = function (e, isUp) {
  var now = Date.now();
  if (isUp) {
    if (Main.okDownAt && now - Main.okDownAt >= Main.LONG_OK_MS) { Main.skipWait(); }
    Main.okDownAt = 0;
    return;
  }
  if (!Main.okDownAt || (!e.repeat && now - Main.okLast > 250)) { Main.okDownAt = now; }
  Main.okLast = now;
  if (now - Main.okDownAt >= Main.LONG_OK_MS) { Main.skipWait(); Main.swallowOkUntilUp(); }
};

// Пропуск ожидания удержанием OK: экран загрузки закрывается, ход загрузки виден под плитками
Main.skipWait = function () {
  if (!Main.waitEpg) { return; }
  Main.endWait();
  if (!EPG.loading) { return; }
  Main.bgWait = true;
  var line = UI.el('loadline');
  var draw = function () {
    if (!EPG.loading) { Main.bgStop(); return; }
    line.innerHTML = 'Загрузка программы передач…' + (EPG.progress ? ' ' + EPG.progress + '%' : '');
    line.style.display = 'block';
  };
  draw();
  if (Main.bgTimer) { clearInterval(Main.bgTimer); }
  Main.bgTimer = setInterval(draw, 500);
};

Main.bgStop = function () {
  Main.bgWait = false;
  if (Main.bgTimer) { clearInterval(Main.bgTimer); Main.bgTimer = null; }
  UI.el('loadline').style.display = 'none';
};

// После закрытия экрана удержанием OK оставшиеся повторы OK не должны открывать группу
Main.swallowOkUntilUp = function () {
  Main.swallowOk = true;
  if (Main.swallowTimer) { clearTimeout(Main.swallowTimer); }
  Main.swallowTimer = setTimeout(function () { Main.swallowOk = false; }, 2000);   // на случай, если keyup не придёт
};

Main.onKeyUp = function (e) {
  if (Main.keyMap[e.keyCode] !== 'ok') { return; }
  if (Main.waitEpg) { Main.longOk(e, true); }
  Main.swallowOk = false;
};

Main.applyPlaylist = function (text, fromCache, keep) {
  var parsed = Playlist.parse(text);
  if (!parsed.channels.length) { return false; }
  if (!fromCache) { U.store.set(Main.key('arctv.playlist'), text); }
  Main.parsed = parsed;
  Main.loadedId = Main.plId;
  Main.plv = U.hash(text);   // 1.1.5: отпечаток — сравнить с сервером (сохранённый плейлист даст другой — обновится сам)
  Main.plPending = null;
  UI.setGroups(parsed.groups, parsed.channels, keep);
  Main.loading = false;
  if (Main.loadEpg(parsed)) { Main.startWait(); }
  else { UI.hideSplash(); Main.offline = false; }
  Srv.sync(function (ok) { if (ok) { UI.favChanged(); } });
  return true;
};

// ----- фоновое обновление плейлиста (1.1.5) -----
// Сервер в ответе /api/door/wait присылает отпечатки плейлистов для этого телевизора (plv: {id: hash}).
// Не совпал с нашим — тихо скачиваем плейлист; применяем, только когда на экране группы или каналы
// (в плеере, программе, меню, при наборе номера или подтверждении — ждём): просмотр не прерывается.
// Повод: 24.12 Спальня (Tizen не перезапускает приложение при включении) жила со старым списком, номера разошлись.
Main.plv = '';
Main.plPending = null;
Main.bgBusy = false;
Main.bgAt = 0;
Main.plvSkip = '';
Main.plvFeed = function (map) {
  var s, id;
  if (!map || Main.loading || Main.loadedId !== Main.plId || !Main.parsed) { return; }
  s = map[Main.plId] || (Main.plId ? '' : map[Object.keys(map)[0]]);
  // изменение отменили (канал скрыли и вернули), пока ждали меню — отложенный список уже не нужен (1.1.6)
  if (s === Main.plv && Main.plPending) { Main.plPending = null; }
  if (!s || s === Main.plv || s === Main.plvSkip || (Main.plPending && Main.plPending.h === s)) { return; }
  if (Main.bgBusy || Date.now() - Main.bgAt < 20000) { return; }
  Main.bgBusy = true;
  id = Main.plId;
  Srv.playlist(function (err, text) {
    var h;
    Main.bgBusy = false;
    Main.bgAt = Date.now();
    if (err || !text || id !== Main.plId) { return; }
    h = U.hash(text);
    // отпечаток скачанного не сошёлся с серверным (вдруг телевизор иначе читает текст) — за этим отпечатком
    // больше не ходим, иначе качали бы плейлист каждые 20 с
    if (h !== s) { Main.plvSkip = s; }
    if (h === Main.plv) { return; }
    Main.plPending = { id: id, text: text, h: h };
    Main.tryPending();
  });
};
Main.pendingOk = function () {
  return (UI.screen === 'groups' || UI.screen === 'channels') && !Main.loading && !UI.numBuf && !UI.favqOpen &&
    !UI.exitOpen && !UI.chlOpen && !UI.epgOpen && !UI.descOpen && !UI.svOpen && !UI.toolsOpen &&
    !(typeof Door !== 'undefined' && (Door.isOpen || Door.confirm));
};
Main.tryPending = function () {
  var p = Main.plPending, parsed;
  if (!p || !Main.pendingOk()) { return; }
  Main.plPending = null;
  if (p.id !== Main.plId || Main.loadedId !== Main.plId) { return; }
  parsed = Playlist.parse(p.text);
  if (!parsed.channels.length) { return; }
  U.store.set(Main.key('arctv.playlist'), p.text);
  Main.parsed = parsed;
  Main.plv = p.h;
  UI.setGroups(parsed.groups, parsed.channels, true);
  Srv.sync(function (ok) { if (ok) { UI.favChanged(); } });
};
setInterval(function () { if (Main.plPending && !Main.asleep) { Main.tryPending(); } }, 1000);

// Плейлист только с сервера (сервер сводит источники в один). Нет сервера — сохранённый на телевизоре.
// cb(err, text)
Main.fetchPlaylist = function (cb) {
  if (!Srv.on) { cb('сервер недоступен'); return; }
  Srv.playlist(cb);
};

// Сервер не отдаёт плейлист этому телевизору (новый — ещё не разрешён, или запрещён на странице сервера).
// Сохранённый плейлист стираем: запрещённый телевизор не должен работать по старому.
Main.notAllowed = function (err) {
  var i;
  if (err !== 'HTTP 403') { return false; }
  U.store.del('arctv.playlist');
  for (i = 0; i < Main.pls.length; i++) { U.store.del('arctv.playlist.' + Main.pls[i].id); }
  Main.loadedId = -1;
  Main.showError('Этот телевизор не разрешён на сервере.<br>Откройте страницу сервера ' + UI.esc(Srv.url) +
    ',<br>раздел «Телевизоры» → «Разрешить», затем нажмите OK.');
  return true;
};

// ----- плейлисты (0.6.0) -----
// Сервер отдаёт список включённых плейлистов (pls). Плейлистов несколько — после загрузки экран «Плейлисты»,
// у каждого плейлиста свои группы, Избранное, нумерация и программа передач (загружается только текущего).
// Плейлист один (или сервер старый) — сразу его группы, как раньше. Без сервера — последний полученный список.
Main.pls = [];          // [{id, name, channels, CLOSED_GROUPS, EXT_GROUPS, EPG_URL}]
Main.pl = null;         // текущий плейлист
Main.plId = 0;          // его номер для сервера (0 — сервер до 0.6.1, плейлист один)
Main.loadedId = -1;     // чей плейлист сейчас в памяти (Main.parsed)

Main.multi = function () { return Main.pls.length > 1; };

// Ключ хранилища плейлиста: у первого плейлиста можно взять и старый ключ (из 0.5.x)
Main.key = function (base, id) {
  id = id === undefined ? Main.plId : id;
  return id ? base + '.' + id : base;
};
Main.getStored = function (base, id) {
  id = id === undefined ? Main.plId : id;
  var v = U.store.get(Main.key(base, id));
  if (!v && id && Main.pls.length && Main.pls[0].id === id) { v = U.store.get(base); }
  return v;
};

Main.plById = function (id) {
  var i;
  for (i = 0; i < Main.pls.length; i++) { if (Main.pls[i].id === id) { return Main.pls[i]; } }
  return null;
};

// Список плейлистов: с сервера (и запомнить) или последний запомненный
Main.setPls = function () {
  var list = null;
  if (Srv.on && Srv.info && Srv.info.pls) {
    list = Srv.info.pls;
    U.store.set('arctv.pls', JSON.stringify(list));
  } else if (!Srv.on) {
    try { list = JSON.parse(U.store.get('arctv.pls') || 'null'); } catch (e) { list = null; }
  }
  // сервер до 0.6.1 или ещё ни разу не было списка — один плейлист без номера
  Main.pls = list && list.length ? list : [{ id: 0, name: '', channels: 0 }];
  if (Main.pl) { Main.pl = Main.plById(Main.pl.id); }
};

// Что сохранено на телевизоре — строка для экрана «нужен сервер» (0.7.6). На Orsay — и в файлах.
Main.storeDiag = function () {
  var keys = [['arctv.pls', 'список плейлистов'], ['arctv.tvset', 'настройки'], ['arctv.saves', 'сохранения']],
    i, h, pl = 0, plf = 0, out = [], fileOn = false, part;
  var one = function (k) { return U.store.has ? U.store.has(k) : { ls: !!U.store.get(k), file: null }; };
  h = one('arctv.playlist'); if (h.ls) { pl++; } if (h.file) { plf++; } if (h.file !== null) { fileOn = true; }
  for (i = 0; i < Main.pls.length; i++) {
    if (!Main.pls[i].id) { continue; }
    h = one('arctv.playlist.' + Main.pls[i].id); if (h.ls) { pl++; } if (h.file) { plf++; }
  }
  out.push('копии плейлистов: ' + pl + (fileOn ? ', в файлах: ' + plf : ''));
  for (i = 0; i < keys.length; i++) {
    h = one(keys[i][0]);
    part = keys[i][1] + ': ' + (h.ls ? 'есть' : 'нет');
    if (fileOn) { part += ' / файл ' + (h.file ? 'есть' : 'нет'); }
    out.push(part);
  }
  return 'В памяти ТВ — ' + out.join(', ');
};

// Есть ли на телевизоре хоть один сохранённый плейлист (для запуска без сервера)
Main.anyCached = function () {
  var i;
  if (U.store.get('arctv.playlist')) { return true; }
  for (i = 0; i < Main.pls.length; i++) { if (Main.getStored('arctv.playlist', Main.pls[i].id)) { return true; } }
  return false;
};

// Настройки групп и программы этого плейлиста (с сервера; без сервера — запомненные)
Main.usePl = function (pl) {
  Main.pl = pl;
  Main.plId = pl.id;
  // строгое правило (1.0.1): ещё и закрытые на основном сервере
  CONFIG.CLOSED_GROUPS = Srv.strictGroups(pl.id, pl.CLOSED_GROUPS || CONFIG.CLOSED_GROUPS);
  if (pl.EXT_GROUPS) { CONFIG.EXT_GROUPS = pl.EXT_GROUPS; }
  if (pl.EPG_URL !== undefined) { CONFIG.EPG_URL = pl.EPG_URL; }
};

// Войти в плейлист: загрузить его (сервер → сохранённый), затем программу. done() — когда плейлист на экране
// (для запуска сохранения из другого плейлиста; программа догружается своим порядком).
Main.openPl = function (pl, done) {
  if (!pl) { return; }
  // тот же плейлист уже в памяти — просто его группы
  if (pl.id === Main.loadedId && Main.parsed && Main.plId === pl.id) {
    if (!done) { UI.showGroups(); } else { done(); }
    return;
  }
  if (UI.screen === 'player') { UI.seekCancel(); Player.stop(); UI.closeOverlays(); document.body.className = ''; }
  if (UI.closedShown) { UI.hideClosed(); }
  // программа прежнего плейлиста больше не нужна (и её загрузка, если шла)
  EPG.reset();
  Main.endWait();
  Main.bgStop();
  Main.usePl(pl);
  if (!Main.loading) { Main.waitFrom = Date.now(); }   // при запуске отсчёт идёт уже с экрана «Подключение…»
  Main.loading = true;
  UI.splash('Загрузка плейлиста…');
  // endWait выше закрыл экран загрузки вместе со строкой — без сервера пишем её снова (0.7.6)
  if (Srv.enabled() && !Srv.on) { UI.splashNote('Сервер недоступен'); }
  // запуск сохранения: экран ожидания программы не держим — она догружается в фоне (как после удержания OK)
  var after = function () { if (done) { Main.skipWait(); done(); } };
  Main.fetchPlaylist(function (err, text) {
    if (!err && Main.applyPlaylist(text, false)) { after(); return; }
    if (Main.notAllowed(err)) { return; }
    var cached = Main.getStored('arctv.playlist');
    if (cached && Main.applyPlaylist(cached, true)) { after(); return; }
    Main.loading = false;
    if (Main.multi()) {
      // текущим остаётся плейлист, который в памяти
      if (Main.plById(Main.loadedId)) { Main.usePl(Main.plById(Main.loadedId)); } else { Main.loadedId = -1; }
      UI.hideSplash();
      UI.showPls();
      UI.toast('Плейлист «' + UI.esc(pl.name) + '» не загрузился' + (err ? ' (' + err + ')' : ''), 5000);
      return;
    }
    Main.showError('Не удалось загрузить плейлист' + (err ? ' (' + err + ')' : '') + '.');
  });
};

// ----- копии всех плейлистов в фоне (0.6.1) -----
// Пока сервер доступен (после запуска и кнопки 0), телевизор по одному скачивает остальные плейлисты и хранит
// копии — без сервера откроется любой, а не только тот, куда входили. Программу заранее не берём.
// Пока что-то загружается или плеер подключается — ждём. Не влезло в память телевизора — этот плейлист пропускаем.
Main.prefetchLater = function (ms) {
  clearTimeout(Main.prefetchTimer);
  if (Main.pls.length < 2 || !Srv.on) { return; }
  Main.prefetchTimer = setTimeout(function () { Main.prefetch(0); }, ms || 15000);
};

Main.prefetch = function (i) {
  var pl = Main.pls[i];
  if (!pl || !Srv.on) { return; }
  if (Main.loading || EPG.loading || Player.connecting()) { Main.prefetchTimer = setTimeout(function () { Main.prefetch(i); }, 5000); return; }
  if (pl.id === Main.loadedId) { Main.prefetch(i + 1); return; }       // этот уже сохранён при входе
  U.get(Srv.url + '/api/playlist' + Srv.q(pl.id), { timeout: 20000 }, function (err, text) {
    if (!err && text && text.indexOf('#EXTINF') >= 0) { U.store.set(Main.key('arctv.playlist', pl.id), text); }
    Main.prefetchTimer = setTimeout(function () { Main.prefetch(i + 1); }, 1000);
  });
};

// Return на экране групп при нескольких плейлистах: к экрану «Плейлисты» (закрытые группы скрываются)
Main.toPls = function () {
  if (UI.closedShown) { UI.hideClosed(); }
  UI.showPls();
};

// Сколько пробовать связаться с сервером при запуске, если на телевизоре нет ни одной копии плейлиста
// (с копией — не ждём, запускаемся по ней). Между попытками — RETRY_GAP_MS.
Main.RETRY_MS = 25000;
Main.RETRY_GAP_MS = 2000;

Main.start = function () {
  var tries = 1;
  Main.loading = true;
  Main.waitFrom = Date.now();
  UI.splash(Srv.enabled() ? 'Подключение к серверу…' : 'Загрузка плейлиста…');
  var onConfig = function () {
    UI.applyAccent(CONFIG.ACCENT);
    if (typeof Door !== 'undefined') { Door.start(); }   // домофон: ждать звонка (0.7.9)
    Main.setPls();
    if (!Srv.on && !Main.anyCached()) {
      if (Srv.enabled() && Date.now() - Main.waitFrom + Main.RETRY_GAP_MS < Main.RETRY_MS) {
        tries++;
        setTimeout(function () {
          UI.el('splash-text').innerHTML = 'Подключение к серверу… попытка ' + tries;
          Srv.loadConfig(onConfig);
        }, Main.RETRY_GAP_MS);
        return;
      }
      Main.showError(Srv.enabled()
        ? 'Сервер ' + UI.esc(Srv.url) + ' не отвечает.<br>При первом запуске телевизору нужен сервер:<br>проверьте, что Home Assistant включён и дополнение ArcTV запущено.' +
          '<br><span class="err-diag">' + UI.esc(Main.storeDiag()) + '</span>'
        : 'Не задан адрес сервера.<br>Впишите его в js/config.js (SERVER_URL).');
      return;
    }
    Main.offline = Srv.enabled() && !Srv.on;
    // несколько плейлистов — всегда с экрана «Плейлисты» (Избранное и сохранения — сразу, для жёлтой)
    if (Main.multi()) {
      Srv.sync(function (ok) { if (ok) { UI.favChanged(); } });
      Main.loading = false;
      UI.hideSplash();
      UI.showPls();
      if (Main.offline) { UI.toast('Сервер недоступен', 4000); Main.offline = false; }
      Main.prefetchLater();
      // продолжение просмотра (1.0.9): сразу в плейлист канала, на котором выключили телевизор
      var rm = Resume.atStart();
      if (rm) { Main.openPl(Main.plById(rm.pl), function () { Resume.play(rm); }); }
      return;
    }
    if (Main.offline) { UI.splashNote('Сервер недоступен'); }
    var rs = Resume.atStart();
    Main.openPl(Main.pls[0], rs ? function () { Resume.play(rs); } : undefined);
  };
  Srv.loadConfig(onConfig);
};

// Кнопка 0: заново скачать плейлист и программу передач, остаться на том же экране.
// С сервером: сервер сначала сам обновляет всё у провайдера. Если плейлист не скачался — остаётся прежний.
Main.reload = function () {
  if (UI.screen === 'pls') { Main.reloadPls(); return; }
  if (Main.loading || EPG.loading) { UI.toast('Обновление уже идёт'); return; }
  Main.loading = true;
  Main.reloading = true;
  Main.waitFrom = Date.now();
  // «Сервер обновляет…» — только когда сервер ответил (это пишет Srv.refresh)
  UI.splash(Srv.enabled() ? 'Подключение к серверу…' : 'Обновление плейлиста…');
  var go = function () {
    UI.splashBar(-1);
    UI.el('splash-text').innerHTML = 'Обновление плейлиста…';
    Main.fetchPlaylist(function (err, text) {
      if (!err && Main.applyPlaylist(text, false, true)) {
        if (!Main.waitEpg) { UI.toast('Плейлист обновлён'); Main.reloading = false; }
        return;
      }
      Main.loading = false;
      if (Main.notAllowed(err)) { return; }
      // сервер недоступен: плейлист остаётся прежним, программу передач телевизор скачивает сам у провайдера
      Main.loadedId = Main.plId;
      if (!Srv.on && Main.parsed) {
        Main.offline = true;
        UI.splashNote('Сервер недоступен');
        if (Main.loadEpgDirect(Main.parsed, false)) { Main.startWait(); return; }
        Main.offline = false;
      }
      Main.reloading = false;
      UI.hideSplash();
      // программу скачать неоткуда — коротко объясняем, почему ничего не обновилось
      UI.toast(Srv.on ? 'Не удалось обновить плейлист' + (err ? ' (' + err + ')' : '') : 'Сервер недоступен', 4000);
    });
  };
  Srv.loadConfig(function () {
    UI.applyAccent(CONFIG.ACCENT);
    if (Srv.on) {
      Srv.refresh(function (text, pct) { UI.el('splash-text').innerHTML = text; UI.splashBar(pct); }, function () {
        // после обновления на сервере — свежий список плейлистов (число каналов, настройки групп)
        Srv.loadConfig(function () { Main.setPls(); if (Main.pl) { Main.usePl(Main.pl); } go(); Main.prefetchLater(); });
      });
    } else { go(); }
  });
};

// Кнопка 0 на экране «Плейлисты»: сервер обновляет все плейлисты, затем новый список; плейлисты загрузятся при входе
Main.reloadPls = function () {
  if (Main.loading) { UI.toast('Обновление уже идёт'); return; }
  Main.loading = true;
  UI.splash(Srv.enabled() ? 'Подключение к серверу…' : 'Обновление…');
  var fin = function (msg) {
    Main.loading = false;
    UI.hideSplash();
    Main.setPls();
    if (!Main.multi()) { Main.openPl(Main.pls[0]); if (msg) { UI.toast(msg); } return; }
    UI.showPls();
    if (msg) { UI.toast(msg, 4000); }
  };
  Srv.loadConfig(function () {
    UI.applyAccent(CONFIG.ACCENT);
    if (!Srv.on) { fin('Сервер недоступен'); return; }
    Srv.refresh(function (text, pct) { UI.el('splash-text').innerHTML = text; UI.splashBar(pct); }, function () {
      Srv.loadConfig(function () {
        Main.loadedId = -1;            // при входе плейлист возьмётся заново
        Srv.sync(function (ok) { if (ok) { UI.favChanged(); } });
        fin('Плейлисты обновлены');
        Main.prefetchLater(5000);
      });
    });
  });
};

// ----- выключение и включение телевизора -----
// Телевизор с быстрым включением не закрывает приложение, а усыпляет его.
// Засыпая: запоминаем канал (в архиве — позицию) и закрываем поток сами — плеер не выдаёт ошибку,
// подключение у провайдера освобождается. Проснувшись: открываем тот же канал заново
// (сеть поднимается не сразу — помогают повторные попытки плеера), обновляем Избранное и программу.
Main.onVisibility = function () {
  var hidden = document.hidden || document.webkitHidden;
  if (hidden) { Main.sleep(); } else { Main.wake(); }
};

Main.sleep = function () {
  if (Main.asleep) { return; }
  Main.asleep = true;
  Main.sleptAt = Date.now();
  // 1.2.6: телевизор при включении «моргает» (виден → скрыт → виден за пару секунд, Спальня 25.12 04:00). Если
  // уснули, пока ждали сервер после прошлого пробуждения, — продолжение того пробуждения не теряем.
  Main.slept = Main.wakeS || null;
  Main.wakeS = null;
  // закрытые группы при уходе в фон скрываются; канал закрытой группы потом не возобновляем
  var closedCtx = UI.closedContext();
  // канал расширенной группы тоже не возобновляем: при уходе в фон расширенный режим выключается
  // 1.0.9: после пробуждения — архив с места остановки (и для эфира: с момента сна); канал без архива — экран групп.
  // Место пишется и в память телевизора (Resume): если телевизор выгрузит приложение, продолжится при запуске.
  if (typeof Notify !== 'undefined') { Notify.reset(); }
  if (Player.mode !== 'stop' && Player.channel && !Player.channel.g.adult && !Player.channel.g.ext) {
    var r = null;
    if (Resume.ok(Player.channel)) {
      if (!Player.paused) { Resume.save(false); }      // на паузе — место, запомненное при нажатии паузы
      r = Resume.get();
    } else { Resume.clear(); }
    Main.slept = { ch: r ? Player.channel : null, pos: r ? r.pos : 0 };
    UI.seekCancel();
    Player.stop();
  }
  if (UI.extMode) { UI.setExt(false); }
  Report.busy = false;   // 1.2.6: отчёт о сне не должен застрять за отчётом о пробуждении, ушедшим секунду назад
  Report.send(true);   // для Home Assistant: телевизор уснул (1.0.12)
  if (UI.closedShown || closedCtx) {
    // Телевизор при возврате на мгновение показывает последний кадр приложения. Чтобы в нём не было
    // плиток закрытой группы, сразу закрываем экран чёрным и снимаем это уже после перерисовки.
    Main.cover(true);
    UI.hideClosed();
  }
};

// ----- ранние сигналы ухода в фон -----
// Телевизор при возврате на мгновение показывает кадр, снятый ДО события visibilitychange. Поэтому чёрный
// экран ставим уже по первому раннему сигналу (потеря фокуса — на UE32M5500 приходит примерно за 3,6 с
// до ухода в фон), если на экране плитки при показанных закрытых группах. Фокус вернулся без ухода
// в фон (всплывающее окно телевизора) — чёрный снимаем.
Main.ev = function (name) {
  var away = name === 'blur' || name === 'pagehide' || name === 'freeze';
  if (away && Main.closedOnScreen()) { Main.cover(true); }
  if ((name === 'focus' || name === 'pageshow') && !Main.asleep) { setTimeout(function () { if (!Main.asleep) { Main.cover(false); } }, 50); }
};

// На экране что-то из закрытых групп (не видео: поверх видео страница прозрачная, кадр без плиток)
Main.closedOnScreen = function () {
  return UI.closedShown && UI.screen !== 'player';
};

// Чёрный экран поверх всего (на время ухода в фон, если были показаны закрытые группы).
// Только для Tizen: на Orsay приложение в фоне не живёт, при возврате запускается заново — там не нужно.
Main.cover = function (on) {
  var c = document.getElementById('sleepcover');
  if (!c) {
    if (!on) { return; }
    c = document.createElement('div');
    c.id = 'sleepcover';
    c.style.cssText = 'position:absolute;left:0;top:0;width:1920px;height:1080px;background:#000;z-index:10000;';
    document.body.appendChild(c);
  }
  c.style.display = on ? 'block' : 'none';
};

Main.wake = function () {
  if (!Main.asleep) { return; }
  Main.asleep = false;
  var s = Main.slept, longSleep = Date.now() - (Main.sleptAt || 0) > 10 * 60 * 1000;
  Main.slept = null;
  // на всякий случай ещё раз (если событие ухода в фон пришло поздно) и снимаем чёрный экран после перерисовки
  if (UI.closedShown || UI.closedContext()) { Main.cover(true); UI.hideClosed(); }
  setTimeout(function () { Main.cover(false); }, 400);
  Report.busy = false;   // 1.1.3: отчёт, начатый при засыпании, мог «повиснуть» — после пробуждения отчёты не шли вовсе
  Report.send(true);   // для Home Assistant: проснулся
  if (typeof Notify !== 'undefined') { Notify.woke(); }   // уведомления — только пришедшие с этого момента (1.0.18)
  UI.tick();
  // сначала сверяем часы с сервером (ссылка на архив строится по времени), потом включаем канал
  // 1.2.6: пока ждали сервер, телевизор снова «уснул» — не включаем канал во сне (иначе он играл, а приложение
  // считало, что спит, и отчёты в HA не шли совсем); продолжим при следующем пробуждении
  Main.wakeS = s;
  Srv.ping(function () {
    if (Main.asleep) { return; }
    Main.wakeS = null;
    Main.resume(s, longSleep);
  });
};

Main.resume = function (s, longSleep) {
  UI.tick();
  if (s && UI.screen === 'player') {
    if (s.ch && Date.now() - (Main.sleptAt || 0) <= Resume.MAX_MS && Resume.channel({ ck: UI.favKey(s.ch), pos: s.pos })) {
      UI.paused = false;
      UI.status = '';
      Player.playArchive(s.ch, s.pos - UI.SV_BACK);   // ближе границы эфира к «сейчас» — эфир (решает плеер)
      UI.showInfo(true);
    } else {
      // нет архива или он уже не достаёт — экран групп
      Resume.clear();
      UI.leavePlayer();
      UI.showGroups();
    }
  }
  UI.updateProgress();
  if (longSleep && !Main.loading) {
    Srv.sync(function (ok) { if (ok) { UI.favChanged(); } });
    if (Srv.on && !EPG.loading && Date.now() - EPG.gotAt > 3 * 3600 * 1000) { setTimeout(Main.loadEpgFull, 5000); }
  }
};

// Пока приложение открыто: Избранное и позиции — раз в 5 минут, программа с сервера — раз в 3 часа
Main.periodic = function () {
  setInterval(function () {
    if (!Main.loading && Srv.enabled()) { Srv.sync(function (ok) { if (ok) { UI.favChanged(); } }); }
  }, 5 * 60 * 1000);
  setInterval(function () {
    if (!Main.loading && Srv.on && !EPG.loading && Date.now() - EPG.gotAt > 3 * 3600 * 1000) { Main.loadEpgFull(); }
  }, 10 * 60 * 1000);
};

window.onload = function () {
  if (typeof CONFIG === 'undefined') {
    document.getElementById('splash-text').innerHTML =
      'Нет файла js/config.js или в нём ошибка (кавычки, запятые).<br>Положите config.js в папку js и установите приложение заново.';
    return;
  }
  Main.started = true;
  Srv.init();
  Player.init();
  Player.onError = function (msg) { UI.setStatus('Ошибка: ' + msg); UI.showInfo(false); };
  Player.onState = function (s) {
    if (s === 'playing') { UI.setStatus(''); Resume.save(false); setTimeout(function () { Report.send(false); }, 300); }   // канал запущен, перемотка — место запомнить; HA — сразу (1.2.6)
    else if (s === 'retry') { UI.status = ''; if (UI.screen === 'player') { UI.showInfo(true); } }   // панель: Connecting
    else if (UI.infoVisible) { UI.updateInfo(); }
  };
  UI.build();
  Hol.init();
  UI.applyAccent(CONFIG.ACCENT);
  Main.registerKeys();
  Resume.start();   // раз в минуту — место просмотра (1.0.9)
  Report.start();   // состояние для Home Assistant (1.0.12)
  Saver.start();    // скринсейвер телевизора (1.2.9)
  document.addEventListener('keydown', Main.onKey, false);
  document.addEventListener('keyup', Main.onKeyUp, false);
  document.addEventListener('visibilitychange', Main.onVisibility, false);
  document.addEventListener('webkitvisibilitychange', Main.onVisibility, false);
  window.addEventListener('blur', function () { Main.ev('blur'); }, false);
  window.addEventListener('focus', function () { Main.ev('focus'); }, false);
  window.addEventListener('pagehide', function () { Main.ev('pagehide'); }, false);
  window.addEventListener('pageshow', function () { Main.ev('pageshow'); }, false);
  document.addEventListener('freeze', function () { Main.ev('freeze'); }, false);
  Main.start();
  Main.periodic();
};
