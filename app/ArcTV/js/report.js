// Состояние телевизора для Home Assistant (1.0.12, ES5): что на экране, канал, передача, эфир или архив, пауза.
// Раз в 2 с собираем состояние и отправляем серверу (POST /api/tv/state), только если что-то изменилось
// (пока смотрят один канал — запросов нет; передача сменилась — уйдёт сама). Закрытые группы — как меню (1.0.13).
// Сервер отдаёт это интеграции HA (custom_components/arctv); на запасном сервере (NAS) не используется.
// 1.1.1: для управления из HA — начало и конец передачи (ps, pe), место показа (off — сдвиг от «сейчас» при показе,
// не меняется, пока смотрят: запросов нет; на паузе — pos), отпечаток дерева каналов (th: сервер попросит дерево).
// 1.2.6: отчёты вставали совсем (Спальня 25.12 03:32: шёл канал, в HA «меню»; пауза, «Назад», новый канал — ничего).
// Теперь: ошибка при сборке состояния не глушит отчёт (уходит то, что собралось, и текст ошибки err — сервер пишет
// его в журнал); раз в 30 с отчёт уходит, даже если ничего не изменилось; «сплю», а экран виден дольше 5 с —
// просыпаемся; канал заиграл — отчёт сразу.
var Report = { last: '', busy: false, busyAt: 0, timer: null, EVERY_MS: 2000, off: 0, tree: '', th: '', treeBusy: false,
  BUSY_MAX_MS: 15000, sentAt: 0, KEEP_MS: 30000, err: '', seenAt: 0 };

Report.safe = function (f, d) {
  try { return f(); } catch (e) { Report.err = String((e && (e.message || e)) || 'ошибка').slice(0, 150); return d; }
};

Report.state = function () {
  var ch = Player.channel, g, play, pos = 0, p = null, closed, o;
  Report.err = '';
  g = (ch && ch.g) || {};
  play = !!(UI.screen === 'player' && Player.mode !== 'stop' && ch);
  // 1.0.13: канал закрытой группы (и сами закрытые группы на экране) — как меню: в HA никаких следов
  closed = !!((play && g.adult) || Report.safe(function () { return UI.closedContext && UI.closedContext(); }, false));
  if (closed) { play = false; }
  if (play) {
    pos = Report.safe(function () { return Resume.pos(); }, 0) || 0;
    p = Report.safe(function () { return UI.progAt(ch, pos); }, null);   // и часовой блок у каналов с архивом без программы (для ползунка в HA)
  }
  o = {
    scr: closed ? 'groups' : (typeof Cams !== 'undefined' && Cams.viewOpen ? 'cams' : String(UI.screen || '')),
    mode: play ? Player.mode : 'stop',
    paused: !!(play && UI.paused),
    ch: play ? { n: ch.num, name: ch.name, logo: ch.logo || '' } : null,
    prog: p && p.t && !p.gen ? p.t : '',
    ps: play && p ? p.s : 0,
    pe: play && p ? p.e : 0,
    arch: play && ch.rec > 0 ? 1 : 0,
    off: play && !UI.paused ? Report.safe(function () { return Report.offset(pos); }, 0) : 0,
    pos: play && UI.paused ? pos : 0,
    th: Report.safe(function () { return Report.treeHash(); }, Report.th),
    lag: play && Player.mode === 'archive' ? Math.max(0, Math.round((U.nowSec() - pos) / 60)) : 0,   // отставание от эфира, мин (при просмотре не меняется — запросов нет)
    srv: Srv.onBackup ? 'backup' : 'primary',
    ver: Srv.VERSION,
    sleep: !!Main.asleep
  };
  if (Report.err) { o.err = Report.err; }
  return o;
};

// Сдвиг места показа от «сейчас», с: в эфире 0; позиция архива немного «плывёт» — меняем, только если ушла больше чем на 8 с
Report.offset = function (pos) {
  var o = Math.round(pos - U.nowSec());
  if (Player.mode !== 'archive' || o > -5) { o = 0; }
  if (Math.abs(o - Report.off) > 8) { Report.off = o; }
  return Report.off;
};

// Отпечаток дерева каналов (дерево считаем, только когда сменился список каналов / групп / Избранное)
Report.treeKey = '';
Report.treeHash = function () {
  var t, k, fav = UI.favGroup ? UI.favGroup.channels.length : 0;
  if (typeof Remote === 'undefined' || !UI.allGroups) { return ''; }
  // дешёвый ключ — дерево пересобираем (сотни каналов, Orsay медленный) только при его смене
  k = Remote.gen + '|' + (UI.channels || []).length + '|' + UI.allGroups.length + '|' + (UI.extMode ? 1 : 0) + '|' + fav + '|' + (Main.plId || 0);
  if (k === Report.treeKey) { return Report.th; }
  Report.treeKey = k;
  try { t = JSON.stringify(Remote.tree()); } catch (e) { return ''; }
  if (t !== Report.tree) { Report.tree = t; Report.th = Remote.treeHash(t); }
  return Report.th;
};

Report.sendTree = function () {
  if (Report.treeBusy || !Report.tree) { return; }
  Report.treeBusy = true;
  U.post(Srv.url + '/api/tv/tree' + Srv.q(0), '{"th":"' + Report.th + '","groups":' + Report.tree + '}', { timeout: 15000 }, function () {
    Report.treeBusy = false;
  });
};


Report.send = function (force) {
  var s;
  if (!Srv.enabled()) { return; }
  // загрузка: отчёт ждёт, но не дольше KEEP_MS (1.2.6 — вдруг «загрузка» не закончилась)
  if (Main.loading && !force && Date.now() - Report.sentAt < Report.KEEP_MS) { return; }
  try { s = JSON.stringify(Report.state()); } catch (e) {
    s = JSON.stringify({ scr: String(UI.screen || ''), mode: 'stop', th: Report.th, ver: Srv.VERSION, srv: Srv.onBackup ? 'backup' : 'primary',
      sleep: !!Main.asleep, err: String((e && (e.message || e)) || 'ошибка').slice(0, 150) });
  }
  if (!force && s === Report.last && Date.now() - Report.sentAt < Report.KEEP_MS) { return; }
  // 1.1.3: запрос, начатый перед засыпанием телевизора, мог не завершиться никогда — тогда отчёты останавливались
  // (замечено 24.12 на Спальне: после выключения и включения HA показывал «меню», хотя шёл канал)
  if (Report.busy && Date.now() - Report.busyAt < Report.BUSY_MAX_MS) { return; }
  Report.busy = true;
  Report.busyAt = Date.now();
  U.post(Srv.url + '/api/tv/state' + Srv.q(0), s, { timeout: 8000 }, function (err, txt) {
    var r = null;
    Report.busy = false;
    if (!err) { Report.last = s; Report.sentAt = Date.now(); }
    try { r = txt ? JSON.parse(txt) : null; } catch (e) { r = null; }
    if (r && r.needTree) { Report.sendTree(); }   // у сервера нет этого дерева (новое или сервер перезапускали)
  });
};

Report.start = function () {
  if (Report.timer) { return; }
  Report.timer = setInterval(function () {
    var known = typeof document.hidden === 'boolean' || typeof document.webkitHidden === 'boolean',
      hidden = document.hidden || document.webkitHidden;
    if (Main.asleep && known && !hidden && Main.wake) {
      // «сплю», а экран виден: событие пробуждения потерялось — через 5 с просыпаемся сами (1.2.6)
      if (!Report.seenAt) { Report.seenAt = Date.now(); } else if (Date.now() - Report.seenAt > 5000) { Report.seenAt = 0; Main.wake(); }
      return;
    }
    Report.seenAt = 0;
    if (!Main.asleep) { Report.send(false); }
  }, Report.EVERY_MS);
};
