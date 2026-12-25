// Управление из Home Assistant (1.1.1, ES5). Команды приходят по каналу домофона (ответ /api/door/wait:
// cmds — [{id, at, cmd, …}], cid — последний номер), как уведомления. Выполняем только пришедшие, пока
// приложение на экране (по часам сервера, как уведомления 1.0.18), и не старше 30 с.
// Команды (решено пользователем 24.12):
//   ch {ck | n | name, g?} — включить канал (ключ «tvg-id|название», номер или название; g — группа из обзора)
//   chnext / chprev       — следующий / предыдущий канал группы (только в плеере)
//   pause / play / toggle — пауза / продолжить
//   prev                  — как в музыке: дальше 30 с от начала передачи — в её начало, иначе — в начало предыдущей
//   next                  — начало следующей передачи (догнали эфир — эфир)
//   seek {t}              — перейти к моменту t (секунды Unix) — ползунок внутри передачи
//   live                  — в эфир; menu — выйти из канала в меню (как Return)
// Каналы закрытых групп из HA не включаются (их там не видно); пока смотрят закрытый канал, команды
// плеера не действуют (кроме выбора другого канала и меню). Дерево каналов для «Обзора медиа» в HA —
// Remote.tree(): видимые группы без закрытых и камер (расширенные — только в расширенном режиме).
var Remote = {
  lastId: 0, MAX_AGE_MS: 30000, PREV_GAP_SEC: 30, gen: 0
};

// Список групп пересобран (загрузка плейлиста, изменения на сервере) — дерево для HA пересчитать (Report.treeHash)
(function () {
  var orig = UI.setGroups, origFav = UI.favRebuild;
  UI.setGroups = function () { Remote.gen++; return orig.apply(UI, arguments); };
  if (origFav) { UI.favRebuild = function () { Remote.gen++; return origFav.apply(UI, arguments); }; }
}());

// Ответ сервера (из Door.poll)
Remote.feed = function (v) {
  var list = v.cmds || [], i, c, nowSrv = +v.now || Date.now(),
    from = (typeof Notify !== 'undefined' ? Notify.shownFrom : 0) + (nowSrv - Date.now()) - 500;
  if (Main.asleep) { return; }
  for (i = 0; i < list.length; i++) {
    c = list[i];
    if (c.id <= Remote.lastId) { continue; }
    Remote.lastId = c.id;
    if (c.at < from || nowSrv - c.at > Remote.MAX_AGE_MS) { continue; }   // пришло, пока приложения не было на экране
    try { Remote.exec(c); } catch (e) {}
  }
};

// Канал по ключу, номеру или названию (без закрытых и — вне расширенного режима — расширенных групп)
Remote.ok = function (ch) { return !!(ch && ch.g && !ch.g.adult && (!ch.g.ext || UI.extMode)); };
Remote.find = function (c) {
  var all = UI.channels || [], i, s, n, best = null;
  if (c.ck) {
    for (i = 0; i < all.length; i++) { if (UI.favKey(all[i]) === c.ck) { return Remote.ok(all[i]) ? all[i] : null; } }
  }
  s = String(c.n != null ? c.n : (c.name || '')).replace(/^\s+|\s+$/g, '');
  if (!s) { return null; }
  if (/^\d+$/.test(s)) { n = UI.channelByNum(parseInt(s, 10)); if (n) { return n; } }
  s = s.toLowerCase();
  for (i = 0; i < all.length; i++) {
    if (!Remote.ok(all[i])) { continue; }
    if (all[i].name.toLowerCase() === s) { return all[i]; }
    if (!best && all[i].name.toLowerCase().indexOf(s) >= 0) { best = all[i]; }
  }
  return best;
};

Remote.inPlayer = function () {
  return UI.screen === 'player' && Player.channel && Player.mode !== 'stop' && !UI.closedContext();
};

// Убрать с экрана всё, что мешает: набор номера, окна поверх, камеру на весь экран
Remote.clear = function () {
  UI.numCancel();
  if (UI.pinOpen) { UI.closePin(); }
  if (UI.askOpen) { UI.askAnswer(null); }
  if (UI.favqOpen) { UI.closeFavq(); }
  if (UI.toolsOpen) { UI.closeTools(); }
  if (UI.descOpen) { UI.closeDesc(); }
  UI.closeEpg(true);
  UI.closeChList();
  UI.closeSaves();
  if (UI.infoOpen) { UI.closeInfo(); }
};

// Передача (или часовой блок) в момент t; null — нет данных
Remote.progAt = function (ch, t) { return ch ? UI.progAt(ch, t) : null; };

Remote.seek = function (t) {
  var ch = Player.channel;
  if (!ch || ch.rec <= 0) { return; }
  UI.seekCancel();
  UI.paused = false;
  Player.seekTo(t);
  UI.showInfo(true);
};

Remote.exec = function (c) {
  var cmd = c.cmd, ch, p, pos, g, i;
  if (Main.loading || UI.screen === 'pls') { return; }
  if (cmd === 'ch') {
    ch = Remote.find(c);
    if (!ch) { return; }
    Remote.clear();
    if (typeof Cams !== 'undefined' && Cams.viewOpen && Cams.dropView) { Cams.dropView(); }
    // из «Обзора медиа»: группа, в которой выбрали (например, Избранное)
    if (c.g) {
      for (i = 0; i < UI.groups.length; i++) {
        g = UI.groups[i];
        if (g.name === c.g && UI.indexIn(g, ch) >= 0) { UI.group = g; UI.groupIdx = g.index; break; }
      }
    }
    UI.selectChannel(ch, true);
    return;
  }
  if (cmd === 'menu') {
    if (UI.screen === 'player') { Remote.clear(); UI.leavePlayer(); }
    return;
  }
  if (!Remote.inPlayer()) { return; }   // остальное — только когда идёт канал (не закрытый)
  ch = Player.channel;
  if (cmd === 'chnext' || cmd === 'chprev') { Remote.clear(); UI.switchChannel(cmd === 'chnext' ? 1 : -1); return; }
  if (cmd === 'pause') { if (!UI.paused) { UI.paused = true; Player.pause(); Resume.save(true); UI.showInfo(false); } return; }
  if (cmd === 'play') { if (UI.paused) { UI.paused = false; Player.resume(); UI.showInfo(true); } return; }
  if (cmd === 'toggle') { Remote.exec({ cmd: UI.paused ? 'play' : 'pause' }); return; }
  if (cmd === 'live') { if (Player.mode === 'archive') { UI.startChannel(UI.playIdx, 0); UI.showInfo(true); } return; }
  if (ch.rec <= 0) { return; }          // дальше — перемотка: только у каналов с архивом
  pos = Resume.pos();
  if (cmd === 'seek') { if (+c.t > 0) { Remote.seek(+c.t); } return; }
  p = Remote.progAt(ch, pos);
  if (!p) { return; }
  if (cmd === 'prev') {
    if (pos - p.s > Remote.PREV_GAP_SEC) { Remote.seek(p.s); return; }
    p = Remote.progAt(ch, p.s - 1);
    if (p) { Remote.seek(p.s); }
    return;
  }
  if (cmd === 'next') {
    if (Player.mode === 'archive') { Remote.seek(p.e); }   // в эфире дальше некуда; догнали эфир — Player.seekTo включит эфир
  }
};

// Дерево каналов для «Обзора медиа» в HA: [{name, ch: [[номер, название, логотип, ключ], …]}, …]
Remote.tree = function () {
  var out = [], i, j, g, list, ch;
  for (i = 0; i < (UI.allGroups || []).length; i++) {
    g = UI.allGroups[i];
    if (g.cams || g.adult || (g.ext && !UI.extMode) || !g.channels.length) { continue; }
    list = [];
    for (j = 0; j < g.channels.length; j++) {
      ch = g.channels[j];
      list.push([ch.num, ch.name, ch.logo || '', UI.favKey(ch)]);
    }
    out.push({ name: g.name, ch: list });
  }
  return out;
};

// Короткий отпечаток дерева: сервер просит прислать дерево, если у него другое (или нет никакого)
Remote.treeHash = function (s) {
  var h = 0, i;
  for (i = 0; i < s.length; i++) { h = ((h << 5) - h + s.charCodeAt(i)) | 0; }
  return (h >>> 0).toString(36) + '.' + s.length;
};
