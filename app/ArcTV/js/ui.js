// Интерфейс: группы, плитки 4x5, информационная панель, список каналов и программа передач поверх видео, PIN (ES5)
var UI = {
  allGroups: [], channels: [], favGroup: null,
  screen: 'groups',       // pls (выбор плейлиста, если их несколько) | groups | channels | player
  groups: [],
  group: null,            // открытая группа
  idx: 0,                 // выбранный элемент в текущем списке
  tiles: [],
  per: 0,
  curPage: -1,
  // закрытые группы: показаны ли, вход открыт (после PIN), окно входа без PIN, когда в последний раз были внутри
  extMode: false,          // расширенный режим: видны расширенные группы (Tools, без пароля)
  closedShown: false, unlocked: false, freeUntil: 0, closedUsedAt: 0, lastKeyAt: 0,
  pinOpen: false, pinBuf: '', pinTarget: -1,
  infoTimer: null, infoVisible: false,
  numBuf: '', numTimer: null,
  playIdx: 0,
  paused: false,
  ROWS: 15,               // строк в списке каналов и программе передач
  // список каналов поверх видео
  chlOpen: false, chlIdx: 0, chlRows: [], chlTimer: null,
  // программа передач канала
  epgOpen: false, epgItems: [], epgIdx: 0, epgChannel: null, epgFrom: '', epgRows: []
};

UI.el = function (id) { return document.getElementById(id); };

UI.build = function () {
  var grid = UI.el('grid'), r, c, d, t;
  UI.per = CONFIG.COLS * CONFIG.ROWS;
  for (t = 0; t < UI.per; t++) {
    // нумерация по столбцам: сверху вниз, затем слева направо
    r = t % CONFIG.ROWS;
    c = Math.floor(t / CONFIG.ROWS);
    d = document.createElement('div');
    d.className = 'tile';
    d.style.left = (40 + c * 462) + 'px';
    d.style.top = (100 + r * 186) + 'px';
    d.innerHTML =
      '<div class="t-name"></div><div class="t-logo"><img alt=""></div><div class="t-lock"></div>' +
      '<div class="t-bar"><div class="t-fill"></div></div>' +
      '<div class="t-sub"></div><div class="t-arch"></div><div class="t-fav"></div>';
    grid.appendChild(d);
    UI.tiles.push({
      root: d,
      name: d.childNodes[0],
      logoBox: d.childNodes[1],
      img: d.childNodes[1].firstChild,
      lock: d.childNodes[2],
      fill: d.childNodes[3].firstChild,
      sub: d.childNodes[4],
      arch: d.childNodes[5],
      fav: d.childNodes[6]
    });
    UI.tiles[t].img.onerror = UI.hideImg(UI.tiles[t].img);
  }
  UI.buildOverlays();
  UI.el('ib-img').onerror = UI.hideImg(UI.el('ib-img'));
  UI.savesLoad();
  setInterval(UI.closedTick, 30000);
  // подгрузка потока дольше 2 секунд — показать панель канала с точками
  setInterval(function () {
    if (UI.screen === 'player' && Player.bufferingLong() && !UI.infoVisible && !UI.chlOpen && !UI.epgOpen && !UI.descOpen && !UI.svOpen && !UI.toolsOpen) { UI.showInfo(true); }
  }, 500);
  // значок динамика: как только плеер узнал вторую дорожку — сразу в панель (не ждём её обновления)
  setInterval(function () {
    if (UI.screen === 'player' && UI.infoVisible && (Player.audioCount() > 1) !== UI.spkShown) { UI.updateInfo(); }
  }, 250);
  UI.tick();
  setInterval(UI.tick, 5000);
  setInterval(UI.updateProgress, 30000);
};

// Логотип не загрузился: скрываем и запоминаем адрес, чтобы больше не показывать
UI.badLogos = {};
UI.hideImg = function (im) {
  return function () {
    var src = im.getAttribute('src');
    if (src) { UI.badLogos[src] = true; }
    im.style.display = 'none';
  };
};

// Строки списка каналов и программы передач создаются один раз, потом только заполняются
UI.buildOverlays = function () {
  var box = UI.el('cl-rows'), ebox = UI.el('ep-rows'), i, d;
  for (i = 0; i < UI.ROWS; i++) {
    d = document.createElement('div');
    d.className = 'cl-row';
    d.innerHTML =
      '<div class="cl-num"></div><div class="cl-logo"><img alt=""></div>' +
      '<div class="cl-text"><span class="cl-name"></span><span class="cl-dot">&#9679;</span><span class="cl-prog"></span></div>' +
      '<div class="cl-left"></div><div class="cl-bar"><div class="cl-fill"></div></div><div class="cl-fav"></div>';
    box.appendChild(d);
    UI.chlRows.push({
      root: d,
      num: d.childNodes[0],
      img: d.childNodes[1].firstChild,
      name: d.childNodes[2].childNodes[0],
      dot: d.childNodes[2].childNodes[1],
      prog: d.childNodes[2].childNodes[2],
      left: d.childNodes[3],
      bar: d.childNodes[4],
      fill: d.childNodes[4].firstChild,
      fav: d.childNodes[5]
    });
    UI.chlRows[i].img.onerror = UI.hideImg(UI.chlRows[i].img);

    d = document.createElement('div');
    d.className = 'ep-row';
    d.innerHTML =
      '<div class="ep-time"></div><div class="ep-title"></div>' +
      '<div class="ep-arch"><div class="ep-tri ep-tri1"></div><div class="ep-tri ep-tri2"></div></div>';
    ebox.appendChild(d);
    UI.epgRows.push({ root: d, time: d.childNodes[0], title: d.childNodes[1], arch: d.childNodes[2] });
  }
};

// spin=false: без индикатора (например, экран ошибки)
UI.splash = function (text, spin) {
  UI.el('splash-text').innerHTML = text;
  UI.el('splash').style.display = 'block';
  if (spin === false) { UI.spinStop(); } else { UI.spinStart(); }
};
UI.hideSplash = function () { UI.el('splash').style.display = 'none'; UI.spinStop(); UI.splashNote(''); UI.splashBar(-1); };

// Строка над ходом загрузки (например, «Сервер недоступен»)
UI.splashNote = function (text) { UI.el('splash-note').innerHTML = text || ''; };

// Полоска хода загрузки: pct 0..100, -1 — скрыть
UI.splashBar = function (pct) {
  var bar = UI.el('splash-bar');
  if (pct < 0 || pct === undefined || pct === null) { bar.style.display = 'none'; return; }
  bar.style.display = 'block';
  UI.el('splash-fill').style.width = Math.max(0, Math.min(100, pct)) + '%';
};

// ----- индикатор загрузки -----
// 8 клеток по краю сетки 3x3 + центральная. «Змейка» из 6 клеток бежит по кругу,
// голова ярче, хвост бледнее, 2 клетки пустые.
UI.SPIN_RING = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]];
UI.spinCells = null; UI.spinTimer = null; UI.spinStep = 0;

UI.spinBuild = function () {
  var box = UI.el('spinner'), i, d, pos;
  UI.spinCells = [];
  for (i = 0; i < 9; i++) {
    d = document.createElement('div');
    d.className = 'sp-cell';
    pos = i < 8 ? UI.SPIN_RING[i] : [1, 1];
    d.style.left = (pos[0] * 56) + 'px';
    d.style.top = (pos[1] * 56) + 'px';
    box.appendChild(d);
    UI.spinCells.push(d);
  }
  UI.spinCells[8].style.opacity = '0.35';
};

UI.spinDraw = function () {
  var i, k, head = UI.spinStep % 8, LEN = 6;
  for (i = 0; i < 8; i++) {
    k = (head - i + 8) % 8;               // 0 — голова, дальше хвост
    UI.spinCells[i].style.opacity = k < LEN ? String(0.5 - k * 0.07) : '0';   // лёгкая, полупрозрачная
  }
  UI.spinStep++;
};

UI.spinStart = function () {
  if (!UI.spinCells) { UI.spinBuild(); }
  UI.el('spinner').style.display = 'block';
  if (!UI.spinTimer) { UI.spinDraw(); UI.spinTimer = setInterval(UI.spinDraw, 220); }
};

UI.spinStop = function () {
  if (UI.spinTimer) { clearInterval(UI.spinTimer); UI.spinTimer = null; }
  if (UI.el('spinner')) { UI.el('spinner').style.display = 'none'; }
};

// Короткое сообщение внизу экрана
// center=true — посередине экрана (например, «Позиция сохранена»), иначе внизу
UI.toast = function (text, ms, center) {
  UI.el('toast-text').innerHTML = text;
  UI.el('toast').className = center ? 'center' : '';
  UI.el('toast').style.display = 'block';
  if (UI.toastTimer) { clearTimeout(UI.toastTimer); }
  UI.toastTimer = setTimeout(function () { UI.el('toast').style.display = 'none'; }, ms || 3000);
};

UI.tick = function () {
  UI.el('clock').innerHTML = U.hhmm(U.nowSec());
  UI.el('ib-clock').innerHTML = U.hhmm(U.nowSec());
  Hol.render();   // наступил новый день — значки праздников меняются
};

UI.list = function () {
  if (UI.screen === 'pls') { return Main.pls; }
  if (UI.screen === 'cams') { return Cams.list; }
  return UI.screen === 'groups' ? UI.groups : (UI.group ? UI.group.channels : []);
};

// ----- экран «Плейлисты» (если их несколько) -----
// Плитки как у групп: имя плейлиста и число каналов. OK — войти, Return — запрос выхода, 0 — обновить все.
UI.showPls = function () {
  var i;
  UI.closeOverlays();
  UI.numCancel();
  UI.screen = 'pls';
  UI.group = null;
  UI.idx = 0;
  for (i = 0; i < Main.pls.length; i++) { if (Main.pl && Main.pls[i].id === Main.pl.id) { UI.idx = i; } }
  UI.curPage = -1;
  UI.refresh(true);
};

// Тот же плейлист уже загружен — к его группам (рамка там, где была)
UI.showGroups = function () {
  UI.screen = 'groups';
  UI.group = null;
  UI.idx = Math.max(0, Math.min(UI.groupIdx || 0, UI.groups.length - 1));
  UI.curPage = -1;
  UI.refresh(true);
};

// keep=true: после перезагрузки остаться в той же группе и на той же позиции
UI.setGroups = function (groups, channels, keep) {
  var i, open = [], ext = [], closed = [], oldGroup = keep && UI.group ? UI.group.name : '', oldScreen = UI.screen, oldIdx = UI.idx;
  UI.channels = channels || [];
  UI.favGroup = { name: 'Избранное', fav: true, adult: false, channels: [], index: 0 };
  // порядок: основные, расширенные (видны в расширенном режиме), закрытые (видны, когда показаны)
  for (i = 0; i < groups.length; i++) { (groups[i].adult ? closed : (groups[i].ext ? ext : open)).push(groups[i]); }
  UI.allGroups = [UI.favGroup].concat(open, ext, closed);
  // Камеры (0.8.1): служебная плитка последней; видна, только когда сервер на связи и камеры разрешены
  UI.allGroups.push({ name: 'Камеры', cams: true, adult: false, ext: false, fav: false, channels: [] });
  UI.filterGroups();
  UI.favLoad();
  UI.group = null;
  UI.screen = 'groups';
  UI.idx = 0;
  if (keep && oldScreen === 'channels') {
    for (i = 0; i < UI.groups.length; i++) {
      if (UI.groups[i].name === oldGroup) {
        UI.group = UI.groups[i];
        UI.groupIdx = i;
        UI.screen = 'channels';
        UI.idx = Math.max(0, Math.min(oldIdx, UI.group.channels.length - 1));
        break;
      }
    }
  } else if (keep) {
    UI.idx = Math.max(0, Math.min(oldIdx, UI.groups.length - 1));
  }
  UI.curPage = -1;
  UI.refresh(true);
};

// Видимые группы: закрытые — только когда показаны. index — позиция среди видимых.
UI.filterGroups = function () {
  var i, g;
  UI.groups = [];
  for (i = 0; i < UI.allGroups.length; i++) {
    g = UI.allGroups[i];
    if (g.cams) {
      if (typeof Cams !== 'undefined' && Cams.avail()) { g.index = UI.groups.length; UI.groups.push(g); } else { g.index = -1; }
    } else if ((!g.adult || UI.closedShown) && (!g.ext || UI.extMode)) { g.index = UI.groups.length; UI.groups.push(g); } else { g.index = -1; }
  }
};

// ----- отрисовка -----

UI.fillTile = function (t, item, now) {
  var tile = UI.tiles[t], pls = UI.screen === 'pls', cams = UI.screen === 'cams';
  tile.root.className = 'tile' + (UI.screen === 'groups' || pls || cams ? ' group' : '') + (cams && item.online === false ? ' cam-off' : '');
  if (UI.screen === 'groups' || pls || cams) {
    tile.name.innerHTML = UI.esc(item.name);
    tile.logoBox.style.display = 'none';
    tile.lock.innerHTML = !pls && !cams && item.adult && !UI.unlocked ? '&#128274;' : '';
    tile.fill.style.width = '0';
    tile.sub.innerHTML = cams ? (item.online === false ? 'офлайн' : 'онлайн')
      : (item.cams ? UI.plural(Cams.count(), 'камера', 'камеры', 'камер')
      : UI.plural(pls ? (+item.channels || 0) : item.channels.length, 'канал', 'канала', 'каналов'));
    tile.arch.style.display = 'none';
    tile.fav.style.display = 'none';
    return;
  }
  tile.name.innerHTML = item.num + ' ' + UI.esc(item.name);
  tile.lock.innerHTML = '';
  tile.logoBox.style.display = 'block';
  UI.setLogo(tile.img, item.logo);
  var p = item.tvgId ? EPG.at(item.tvgId, now) : null;
  tile.sub.innerHTML = p ? UI.esc(p.t) : '';
  tile.fill.style.width = UI.percent(p, now) + '%';
  tile.arch.style.display = item.rec > 0 ? 'block' : 'none';
  tile.fav.style.display = UI.isFav(item) ? 'block' : 'none';
};

// Логотип показывается только если он есть в плейлисте и загрузился
UI.setLogo = function (img, url) {
  if (url && !UI.badLogos[url]) {
    img.style.display = 'inline';
    if (img.getAttribute('src') !== url) { img.setAttribute('src', url); }
  } else {
    img.style.display = 'none';
  }
};

UI.percent = function (p, t) {
  if (!p) { return 0; }
  return Math.max(0, Math.min(100, Math.round((t - p.s) * 100 / (p.e - p.s))));
};

// «1 канал», «3 канала», «5 каналов», «11 каналов», «21 канал»
UI.plural = function (n, one, few, many) {
  var m10 = n % 10, m100 = n % 100, w;
  if (m10 === 1 && m100 !== 11) { w = one; }
  else if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) { w = few; }
  else { w = many; }
  return n + ' ' + w;
};

// Номера страниц квадратиками: до 10 штук вокруг текущей, по краям ‹ › если есть ещё
UI.pagerHtml = function (page, pages) {
  var MAX = 10, start = 0, end, i, h = '';
  if (pages > MAX) { start = Math.max(0, Math.min(page - Math.floor(MAX / 2) + 1, pages - MAX)); }
  end = Math.min(pages, start + MAX);
  h += '<span class="pg-more">' + (start > 0 ? '&#8249;' : '') + '</span>';
  for (i = start; i < end; i++) { h += '<span class="pg' + (i === page ? ' cur' : '') + '">' + (i + 1) + '</span>'; }
  h += '<span class="pg-more">' + (end < pages ? '&#8250;' : '') + '</span>';
  return h;
};

UI.esc = function (s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
};

UI.refresh = function (full) {
  if (typeof Cams !== 'undefined' && UI.screen !== 'cams') { Cams.dropView(); }   // 0.8.7
  var list = UI.list(), per = UI.per, page = Math.floor(UI.idx / per), start = page * per, t, now = U.nowSec();
  if (full || page !== UI.curPage) {
    for (t = 0; t < per; t++) {
      if (start + t < list.length) { UI.fillTile(t, list[start + t], now); }
      else { UI.tiles[t].root.className = 'tile empty'; }
    }
    UI.curPage = page;
    var pages = Math.max(1, Math.ceil(list.length / per));
    // одна страница — номер не показываем (и на экране групп, и на экране каналов)
    UI.el('pageinfo').innerHTML = pages === 1 ? '' : UI.pagerHtml(page, pages);
  }
  for (t = 0; t < per; t++) {
    var cls = UI.tiles[t].root.className.replace(/ ?sel/g, '');
    if (start + t === UI.idx && start + t < list.length) { cls += ' sel'; }
    UI.tiles[t].root.className = cls;
  }
  // при нескольких плейлистах — имя текущего мелко перед названием экрана
  UI.el('title').innerHTML = UI.screen === 'pls' ? 'Плейлисты' :
    (Main.multi() && Main.pl ? UI.esc(Main.pl.name) + ' · ' : '') + (UI.screen === 'groups' ? 'Группы' : (UI.screen === 'cams' ? 'Камеры' : UI.esc(UI.group.name)));
  Hol.render();
  UI.el('empty').style.display = UI.screen === 'channels' && !list.length ? 'block' : 'none';
  UI.el('hint').innerHTML = '';   // подсказки убраны; позже — по кнопке Info
};

// Раз в 30 секунд и после загрузки программы передач
UI.updateProgress = function () {
  if (UI.screen === 'groups' || UI.screen === 'channels') { UI.refresh(true); }
  if (UI.chlOpen) { UI.renderChList(); }
  if (UI.epgOpen) { UI.renderEpg(); }
};

// ----- навигация по сетке -----

// Сетка заполняется по столбцам. Все переходы идут по кругу: с первого элемента на последний и обратно.
UI.move = function (dir) {
  var len = UI.list().length, R = CONFIG.ROWS, per = UI.per, idx = UI.idx, n, page, pages;
  if (!len) { return; }
  page = Math.floor(idx / per);
  pages = Math.ceil(len / per);
  if (dir === 'up') { idx = idx > 0 ? idx - 1 : len - 1; }
  else if (dir === 'down') { idx = idx < len - 1 ? idx + 1 : 0; }
  else if (dir === 'left') { n = idx - R; idx = n >= 0 ? n : len - 1; }
  else if (dir === 'right') {
    n = idx + R;
    if (n < len) { idx = n; }
    else if (Math.floor(idx / R) < Math.floor((len - 1) / R)) { idx = len - 1; }
    else { idx = 0; }
  }
  else if (dir === 'pgup') { n = page > 0 ? page - 1 : pages - 1; idx = Math.min(len - 1, n * per + idx % per); }
  else if (dir === 'pgdown') { n = page < pages - 1 ? page + 1 : 0; idx = Math.min(len - 1, n * per + idx % per); }
  UI.idx = idx;
  UI.refresh(false);
};

// ----- выбор канала по номеру -----
// Цифры копятся (до 4), номер и название канала видны справа вверху.
// Через 2 секунды без нажатий или по OK номер применяется, Назад отменяет.

UI.numStart = function (d) {
  UI.numBuf += d;
  if (UI.numBuf.length > 4) { UI.numBuf = d; }
  var n = parseInt(UI.numBuf, 10), ch = UI.channelByNum(n);
  UI.el('nb-num').innerHTML = UI.numBuf;
  UI.el('nb-name').innerHTML = ch ? UI.esc(ch.name) : 'нет канала';
  UI.el('numbox').style.display = 'block';
  if (UI.numTimer) { clearTimeout(UI.numTimer); }
  UI.numTimer = setTimeout(UI.numCommit, 2000);
};

UI.numCancel = function () {
  if (UI.numTimer) { clearTimeout(UI.numTimer); UI.numTimer = null; }
  UI.numBuf = '';
  UI.el('numbox').style.display = 'none';
};

// Набранный номер сразу включает канал (на любом экране)
// Канал по сквозному номеру; каналы закрытых групп набором номера не включаются никогда («нет канала»)
UI.channelByNum = function (n) {
  var ch = UI.channels[n - 1];
  return ch && !ch.g.adult && (!ch.g.ext || UI.extMode) ? ch : null;
};

UI.numCommit = function () {
  var ch = UI.channelByNum(parseInt(UI.numBuf, 10));
  UI.numCancel();
  if (!ch) { return; }
  UI.selectChannel(ch, true);
};

// Позиция канала в группе или -1
UI.indexIn = function (g, ch) {
  var i;
  if (!g) { return -1; }
  for (i = 0; i < g.channels.length; i++) { if (g.channels[i] === ch) { return i; } }
  return -1;
};

// Перейти в группу канала: текущую, если канал в ней есть (например, Избранное), иначе в его собственную.
// Возвращает позицию канала в группе.
UI.useGroupOf = function (ch) {
  var i = UI.indexIn(UI.group, ch);
  if (i < 0) { UI.group = ch.g; i = ch.gi; }
  UI.groupIdx = UI.group.index;
  return i;
};

UI.selectChannel = function (ch, play) {
  var go = function () {
    var gi = UI.useGroupOf(ch);
    if (play) {
      var inList = UI.chlOpen;
      UI.startChannel(gi, 0);
      if (inList) {
        UI.chlGroup = UI.group;
        UI.chlIdx = gi;
        UI.el('cl-title').innerHTML = UI.esc(UI.group.name);
        UI.renderChList();
        UI.chlKick();
      } else {
        UI.showInfo(true);
      }
    } else {
      UI.screen = 'channels';
      UI.idx = gi;
      UI.curPage = -1;
      UI.refresh(true);
    }
  };
  UI.needAccess(ch.g, go);
};

// ----- открытие групп и каналов -----

UI.openItem = function () {
  var list = UI.list(), item = list[UI.idx];
  if (!item) { return; }
  if (UI.screen === 'pls') { Main.openPl(item); return; }
  if (UI.screen === 'cams') { Cams.view(UI.idx); return; }
  if (UI.screen === 'groups') {
    if (item.cams) { Cams.open(); return; }
    var gi = UI.idx;
    UI.needAccess(item, function () { UI.enterGroup(gi); });
  } else {
    UI.play(UI.idx);
  }
};

UI.enterGroup = function (i) {
  UI.group = UI.groups[i];
  UI.groupIdx = i;
  UI.screen = 'channels';
  UI.idx = 0;
  UI.curPage = -1;
  UI.refresh(true);
};

// P+/P- на плитках каналов: следующая/предыдущая группа по кругу, вместе с Избранным
// (пустое Избранное пропускается). Закрытые группы в карусель не входят.
// Соседняя группа для карусели (P± на плитках, ◀▶ в списке каналов): пустое Избранное и закрытые группы
// пропускаются — в закрытые входят только с экрана групп. Из закрытой группы карусель не работает (null).
UI.nextGroup = function (from, d) {
  var len = UI.groups.length, n = from ? from.index : 0, tries, g;
  if (from && from.adult) { return null; }
  if (n < 0) { n = 0; }
  for (tries = 0; tries < len; tries++) {
    n = (n + d + len) % len;
    g = UI.groups[n];
    if (g.cams || g.adult || (g.fav && !g.channels.length)) { continue; }
    return g === from ? null : g;
  }
  return null;
};

UI.switchGroup = function (d) {
  var g = UI.nextGroup(UI.group, d);
  if (g) { UI.enterGroup(g.index); }
};

UI.backToGroups = function () {
  // вышли из закрытой группы на главный экран — повторный вход только через PIN
  if (UI.group && UI.group.adult) { UI.unlocked = false; UI.freeUntil = 0; }
  UI.screen = 'groups';
  UI.idx = UI.groupIdx || 0;
  UI.curPage = -1;
  UI.refresh(true);
};

// ----- плеер -----

// Запуск канала i текущей группы: эфир или архив с момента archStart (секунды Unix).
// zapDelay (мс): при листании подключаемся только к каналу, на котором остановились
UI.startChannel = function (i, archStart, zapDelay) {
  var ch = UI.group.channels[i];
  if (!ch) { return; }
  if (ch.g.adult && !UI.closedAccess()) {
    UI.needAccess(ch.g, function () { UI.startChannel(i, archStart, 0); UI.showInfo(true); });
    return;
  }
  if (typeof Cams !== 'undefined') { Cams.dropView(); }   // канал из окна поверх камеры (0.8.7)
  UI.seekCancel();
  UI.playIdx = i;
  UI.idx = i;
  UI.screen = 'player';
  UI.paused = false;
  UI.status = '';
  document.body.className = 'playing';
  if (archStart) { Player.playArchive(ch, archStart); }
  else { Player.playLive(ch, zapDelay || 0); }
};

UI.play = function (i) {
  UI.startChannel(i, 0);
  UI.showInfo(true);
};

UI.leavePlayer = function () {
  if (typeof Resume !== 'undefined') { Resume.clear(); }   // вышли из канала в меню — потом с экрана групп (1.0.9)
  UI.seekCancel();
  Player.stop();
  UI.hideInfo();
  UI.closeEpg(true);
  UI.closeChList();
  document.body.className = '';
  UI.screen = 'channels';
  UI.curPage = -1;
  UI.refresh(true);
};

UI.switchChannel = function (delta) {
  var len = UI.group.channels.length, n = UI.playIdx + delta;
  if (n < 0) { n = len - 1; }
  if (n >= len) { n = 0; }
  UI.startChannel(n, 0, CONFIG.ZAP_DELAY_MS === undefined ? 400 : CONFIG.ZAP_DELAY_MS);
  UI.showInfo(true);
};

// Панель канала. autoHide=true: после старта показываем Live, затем разрешение и скрываем.
// Пока идёт подключение или есть ошибка, панель не скрывается.
UI.showInfo = function (autoHide) {
  if (UI.chlOpen || UI.epgOpen) { return; }
  UI.infoVisible = true;
  UI.infoAuto = autoHide;
  UI.infoShownAt = Date.now();
  UI.el('infobar').style.display = 'block';
  if (typeof Notify !== 'undefined') { Notify.place(); }   // строка уведомления — над панелью
  UI.updateInfo();
  if (!UI.infoTimer) { UI.infoTimer = setInterval(UI.updateInfo, 500); }
};

UI.hideInfo = function () {
  UI.infoVisible = false;
  UI.el('infobar').style.display = 'none';
  if (typeof Notify !== 'undefined') { Notify.place(); }
  if (UI.infoTimer) { clearInterval(UI.infoTimer); UI.infoTimer = null; }
};

UI.setStatus = function (text) { UI.status = text; if (UI.infoVisible) { UI.updateInfo(); } };

UI.LIVE_SHOW_MS = 1500;   // сколько держится надпись Live после старта
UI.RES_SHOW_MS = 2000;    // затем столько держится разрешение

UI.updateInfo = function () {
  var ch = Player.channel;
  if (!ch || !UI.infoVisible) { return; }
  var now = Date.now(), pos = UI.seekPending ? UI.seekTarget : Player.archivePosition(),
    arch = UI.seekPending ? U.nowSec() - UI.seekTarget >= CONFIG.LIVE_EDGE_SEC : Player.mode === 'archive',
    p = UI.progAt(ch, pos), nx = UI.hasEpg(ch) ? EPG.next(ch.tvgId, pos) : null,
    st = UI.el('ib-status'), p2 = UI.el('ib-p2'), since, label, res;

  UI.el('ib-name').innerHTML = ch.num + ' ' + UI.esc(ch.name);
  UI.spkShown = Player.audioCount() > 1;
  // в архиве значок — после «архив 28.10 22:06», чтобы надпись не сдвигалась; в эфире — на её месте
  UI.el('ib-sub').innerHTML = arch ? 'архив ' + U.dayhhmm(pos) + (UI.spkShown ? UI.SPEAKER.replace('class="spk"', 'class="spk after"') : '') :
    (UI.spkShown ? UI.SPEAKER : '');
  UI.el('ib-clock').innerHTML = U.hhmm(U.nowSec());
  UI.setLogo(UI.el('ib-img'), ch.logo);
  UI.el('ib-fill').style.width = UI.percent(p, pos) + '%';

  UI.el('ib-t1').innerHTML = p ? U.hhmm(p.s) + ' - ' + U.hhmm(p.e) : '';
  UI.el('ib-p1').innerHTML = p ? UI.esc(p.t) : 'Нет данных о передаче';
  UI.el('ib-n1').innerHTML = p ? '+' + Math.max(0, Math.ceil((p.e - pos) / 60)) : '';

  if (UI.status) {
    UI.el('ib-t2').innerHTML = '';
    UI.el('ib-n2').innerHTML = '';
    p2.className = 'ib-title err';
    p2.innerHTML = UI.esc(UI.status);
  } else {
    p2.className = 'ib-title';
    UI.el('ib-t2').innerHTML = nx ? U.hhmm(nx.s) + ' - ' + U.hhmm(nx.e) : '';
    p2.innerHTML = nx ? UI.esc(nx.t) : '';
    UI.el('ib-n2').innerHTML = nx ? '+' + Math.round((nx.e - nx.s) / 60) : '';
  }

  // статус: Connecting -> Live (Archive) -> разрешение
  label = arch ? 'Archive' : 'Live';
  st.className = UI.status ? 'err' : '';
  if (UI.status) { st.innerHTML = 'Error'; }
  else if (UI.seekPending) { st.innerHTML = label; }
  else if (Player.connecting()) { st.innerHTML = 'Connecting'; }
  else if (Player.bufferingLong()) { st.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>'; }
  else if (UI.paused) { st.innerHTML = 'Pause'; }
  else {
    since = now - Player.startedAt;
    res = Player.resolution();
    st.innerHTML = since < UI.LIVE_SHOW_MS || !res ? label : res;
  }

  // автоскрытие: только когда картинка пошла и нет ошибки/паузы
  if (UI.infoAuto && !UI.status && !UI.paused && !UI.seekPending && !Player.connecting() && !Player.bufferingLong() &&
      now >= Math.max(UI.infoShownAt + 5000, Player.startedAt + UI.LIVE_SHOW_MS + UI.RES_SHOW_MS)) {
    UI.hideInfo();
  }
};

// ----- перемотка архива -----
// Короткое нажатие влево/вправо — шаг перемотки (30 с – 5 мин), удержание или RW/FF — быстрый шаг (1–10 мин).
// Нажатия копятся, поток перезапускается один раз, когда нажатия прекратились.

UI.SEEK_STEP = 120;
UI.SEEK_BIG = 600;
UI.seekPending = false; UI.seekTarget = 0; UI.seekTimer = null; UI.seekLastDir = 0; UI.seekLastAt = 0;

UI.seekKey = function (dir, big) {
  var ch = Player.channel, now = Date.now(), hold, step;
  if (!ch || ch.rec <= 0) { UI.showInfo(true); return; }
  // кнопку держат: флаг автоповтора, а если его нет — нажатия чаще чем раз в 120 мс
  hold = UI.keyRepeat || (UI.seekLastDir === dir && now - UI.seekLastAt < 120);
  UI.seekLastDir = dir;
  UI.seekLastAt = now;
  step = big || hold ? (CONFIG.ARCHIVE_BIG_STEP_SEC || UI.SEEK_BIG) : (CONFIG.ARCHIVE_STEP_SEC || UI.SEEK_STEP);
  if (!UI.seekPending) {
    UI.seekTarget = Player.mode === 'archive' ? Player.archivePosition() : U.nowSec();
    UI.seekPending = true;
  }
  UI.seekTarget = Player.clampTarget(UI.seekTarget + dir * step);
  if (UI.seekTimer) { clearTimeout(UI.seekTimer); }
  UI.seekTimer = setTimeout(UI.seekApply, 700);
  UI.showInfo(true);
};

UI.seekApply = function () {
  UI.seekTimer = null;
  if (!UI.seekPending) { return; }
  UI.seekPending = false;
  UI.paused = false;
  Player.seekTo(UI.seekTarget);
  UI.showInfo(true);
};

UI.seekCancel = function () {
  if (UI.seekTimer) { clearTimeout(UI.seekTimer); UI.seekTimer = null; }
  UI.seekPending = false;
};

// ----- Избранное -----
// Хранится на телевизоре (localStorage) списком ключей «tvg-id|название».
// Каналы в группе идут по сквозным номерам.

UI.favKeys = {};

UI.favKey = function (ch) { return (ch.tvgId || '') + '|' + ch.name; };
UI.isFav = function (ch) { return !!(ch && UI.favKeys[UI.favKey(ch)]); };

UI.favLoad = function () {
  var raw = Main.getStored('arctv.fav'), arr = [], i;
  UI.favKeys = {};
  try { arr = raw ? JSON.parse(raw) : []; } catch (e) { arr = []; }
  for (i = 0; i < arr.length; i++) { UI.favKeys[arr[i]] = true; }
  UI.favRebuild();
};

UI.favList = function () {
  var arr = [], k;
  for (k in UI.favKeys) { if (UI.favKeys.hasOwnProperty(k)) { arr.push(k); } }
  return arr;
};

UI.favSave = function () { U.store.set(Main.key('arctv.fav'), JSON.stringify(UI.favList())); };

// Избранное с сервера (общее для всех телевизоров)
UI.favSet = function (arr) {
  var i;
  UI.favKeys = {};
  for (i = 0; i < arr.length; i++) { UI.favKeys[arr[i]] = true; }
  UI.favSave();
};

UI.favRebuild = function () {
  var list = [], i;
  if (!UI.favGroup) { return; }          // плейлист ещё не открыт (экран «Плейлисты»)
  // каналы закрытых групп в Избранном не бывают; расширенных — видны только в расширенном режиме
  for (i = 0; i < UI.channels.length; i++) {
    if (UI.isFav(UI.channels[i]) && !UI.channels[i].g.adult && (!UI.channels[i].g.ext || UI.extMode)) { list.push(UI.channels[i]); }
  }
  UI.favGroup.channels = list;     // UI.channels уже по порядку сквозных номеров
};

// ----- цвет оформления -----
// Меняется только акцентный цвет (рамка выделения, полоски прогресса, статус, рамка PIN).
// Красная кнопка, Избранное и ошибки остаются красными.
UI.ACCENTS = {
  crimson: ['Малиновый', '#e0245e'], blue: ['Синий', '#2f80ed'], teal: ['Бирюзовый', '#13a89e'],
  green: ['Зелёный', '#2fa84f'], orange: ['Оранжевый', '#f2994a'], violet: ['Фиолетовый', '#9b51e0']
};
UI.ACCENT_ORDER = ['crimson', 'blue', 'teal', 'green', 'orange', 'violet'];

// Цвет оформления и прозрачность окон (своя настройка у каждого телевизора): окно — OVERLAY_OPACITY %,
// заголовок окна (вкладка сверху) — на 10 плотнее
UI.applyAccent = function (name) {
  var c = (UI.ACCENTS[name] || UI.ACCENTS.crimson)[1], el = UI.el('accent-style'),
    o = Math.max(50, Math.min(95, +CONFIG.OVERLAY_OPACITY || 75)) / 100, oh = Math.min(1, o + 0.1),
    bg = 'rgba(8, 10, 14, ' + o.toFixed(2) + ') !important', bgh = 'rgba(8, 10, 14, ' + oh.toFixed(2) + ') !important';
  if (!el) {
    el = document.createElement('style');
    el.id = 'accent-style';
    document.getElementsByTagName('head')[0].appendChild(el);
  }
  el.innerHTML =
    '.tile.sel, .cl-row.sel, .ep-row.sel, .tl-row.sel { border-color: ' + c + '; }' +
    '.t-fill, #ib-fill { background: ' + c + '; }' +
    '#ib-status { color: ' + c + '; }' +
    '#pin { border-color: ' + c + '; }' +
    '.acc-dot { background: ' + c + '; }' +
    '.ov-body, #numbox, #exitq, #ask, #favq, #pin, #descbox, #door, #ntf { background: ' + bg + '; }' +
    // окно описания поверх списка каналов или программы — на 10 плотнее (поверх видео — как в настройке)
    '.ov-head, #descbox.dense, #door-head { background: ' + bgh + '; }';
};

// ----- Info: подсказки и состояние -----
UI.infoOpen = false;

UI.fmtTime = function (ms) {
  if (!ms) { return '—'; }
  var d = new Date(ms);
  return U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes()) + ' ' + U.pad2(d.getDate()) + '.' + U.pad2(d.getMonth() + 1);
};

UI.openInfo = function () {
  var i = Srv.info || {}, rows = [], keys, h, off = Math.round(U.offset / 1000);
  UI.closeOverlays();
  rows.push(['Приложение', 'Наталкин Кинозал ' + Srv.VERSION]);
  rows.push(['Телевизор', (i.name ? '«' + i.name + '» · ' : '') + (Srv.model || '—')]);
  rows.push(['Сервер', (Srv.url || 'не задан') + (Srv.onBackup ? ' · запасной' : '') + (Srv.enabled() ? (Srv.on ? ' · на связи' + (i.server ? ', версия ' + i.server : '') : ' · недоступен') : '')]);
  if (UI.screen === 'pls') {
    rows.push(['Плейлисты', Main.pls.map(function (x) { return x.name; }).join(', ')]);
  } else {
    rows.push(['Плейлист', (Main.multi() && Main.pl ? '«' + Main.pl.name + '» · ' : '') + UI.channels.length + ' каналов, ' + (UI.groups.length - 1 - (UI.groups.length && UI.groups[UI.groups.length - 1].cams ? 1 : 0)) + ' групп' +
      (Main.pl && Main.pl.at ? ' · сервер обновил ' + UI.fmtTime(Main.pl.at) : (i.playlistAt ? ' · сервер обновил ' + UI.fmtTime(i.playlistAt) : ''))]);
  }
  rows.push(['Программа передач', EPG.loaded ? Object.keys(EPG.data).length + ' каналов · загружена ' + UI.fmtTime(EPG.gotAt) : (EPG.loading ? 'загружается ' + EPG.progress + '%' : 'нет')]);
  rows.push(['Время', Srv.on ? 'по серверу' + (off ? ' (часы телевизора ' + (off > 0 ? 'отстают на ' : 'спешат на ') + Math.abs(off) + ' с)' : '') : 'по телевизору']);
  rows.push(['Избранное, сохранения', (UI.favGroup ? UI.favGroup.channels.length : '—') + ' · ' + UI.saves.length]);
  keys = [
    ['OK', 'открыть группу, включить канал; в плеере — список каналов'],
    ['P+ / P−', 'на плитках — соседняя группа, в плеере — соседний канал'],
    ['Цифры', 'номер канала; 0 на плитках — обновить плейлист и программу'],
    ['<span class="key-dot" style="background:#e53935"></span>', 'в Избранное / убрать'],
    ['<span class="key-dot" style="background:#2fa84f"></span>', 'программа передач'],
    ['<span class="key-dot" style="background:#f2c94c"></span>', 'сохранения; в списке — запустить'],
    ['<span class="key-dot" style="background:#2f80ed"></span>', 'в плеере — сохранить место'],
    ['◀ ▶', 'в плеере — перемотка архива'],
    ['Info / Tools', 'эта страница / настройки']
  ];
  h = '<div class="if-col if-left"><div class="if-h">Состояние</div>';
  rows.forEach(function (r) { h += '<div class="if-row"><span class="if-k">' + r[0] + '</span><span class="if-v">' + UI.esc(r[1]) + '</span></div>'; });
  h += '</div><div class="if-col if-right"><div class="if-h">Кнопки</div>';
  keys.forEach(function (r) { h += '<div class="if-row if-key"><span class="if-k2">' + r[0] + '</span><span class="if-v2">' + r[1] + '</span></div>'; });
  h += '</div><div class="if-tools tl-row sel">Настройки<span class="if-ok">OK</span></div>';
  UI.el('if-body').innerHTML = h;
  UI.infoOpen = true;
  UI.el('infov').style.display = 'block';
};

UI.closeInfo = function () { UI.infoOpen = false; UI.el('infov').style.display = 'none'; };

UI.handleInfo = function (a) {
  if (a === 'ok' || a === 'tools') { UI.closeInfo(); UI.openTools(); }
  else if (a === 'back' || a === 'info' || a === 'exit') { UI.closeInfo(); }
};

// Закрыть всё, что открыто поверх экрана
UI.closeOverlays = function () {
  UI.closeDesc();
  UI.hideInfo();
  UI.closeEpg(true);
  UI.closeChList();
  UI.closeSaves();
  if (UI.infoOpen) { UI.closeInfo(); }
};

// ----- Tools: настройки на телевизоре -----
// Общие — для всех телевизоров, свои — только для этого. Меняются стрелками сразу и уходят на сервер;
// если ту же настройку изменили на сервере позже, при следующем запуске победит она.
UI.toolsOpen = false; UI.tlIdx = 1; UI.tlRows = []; UI.tlEdit = null;

UI.fmtSec = function (v) { return v % 60 === 0 && v >= 60 ? (v / 60) + ' мин' : v + ' с'; };

UI.TL_ROWS = 16;          // строк в Tools (строки чуть ниже, чем в списках)
UI.TOOLS_ALL = [
  { head: 'Общие для всех телевизоров' },
  { key: 'EPG_SHIFT_MIN', label: 'Сдвиг программы передач', step: 5, min: -720, max: 720,
    fmt: function (v) { return v ? (v > 0 ? '+' : '−') + Math.abs(v) + ' мин' : 'нет'; } },
  { key: 'ARCHIVE_STEP_SEC', label: 'Шаг перемотки', step: 30, min: 30, max: 300, fmt: UI.fmtSec },
  { key: 'ARCHIVE_BIG_STEP_SEC', label: 'Быстрая перемотка (удержание, RW/FF)', step: 60, min: 60, max: 600, fmt: UI.fmtSec },
  { key: 'LIVE_EDGE_SEC', label: 'Граница эфира', step: 5, min: 5, max: 300, fmt: UI.fmtSec },
  { head: 'Этот телевизор' },
  { key: 'START_BUFFER_SEC', label: 'Стартовый буфер плеера', step: 1, min: 1, max: 30, fmt: function (v) { return v + ' с'; } },
  { key: 'START_LOW_BITRATE', label: 'Начинать с низкого качества', bool: true },
  { key: 'ZAP_DELAY_MS', label: 'Пауза перед подключением при листании', list: [0, 100, 200, 300, 400, 500, 700, 1000, 1500, 2000], fmt: function (v) { return v + ' мс'; } },
  { key: 'CHLIST_HIDE_SEC', label: 'Автоскрытие списка каналов', list: [5, 10, 15, 20, 30, 45, 60, 90, 120], fmt: function (v) { return v + ' с'; } },
  { key: 'ACCENT', label: 'Цвет оформления', list: UI.ACCENT_ORDER,
    fmt: function (v) { return '<span class="acc-dot"></span>' + (UI.ACCENTS[v] || UI.ACCENTS.crimson)[0]; }, html: true },
  { key: 'OVERLAY_OPACITY', label: 'Прозрачность окон', step: 5, min: 50, max: 95, fmt: function (v) { return v + ' %'; } },
  { key: '_SERVER', label: 'Адрес сервера', action: 'server', fmt: function () { return UI.esc(Srv.url.replace(/^https?:\/\//, '') || 'не задан') + '  · OK — изменить'; } },
  // расширенный режим и показ закрытых групп — только на этом телевизоре (не синхронизируются); последние пункты
  { key: '_EXT', label: 'Расширенный режим', action: 'ext', fmt: function () { return UI.extMode ? 'OK — скрыть' : 'OK — показать'; } },
  { key: '_CLOSED', label: 'Закрытые группы', action: 'closed', fmt: function () { return UI.closedShown ? 'OK — скрыть' : 'OK — показать'; } }
];
UI.TOOLS = UI.TOOLS_ALL;

UI.buildTools = function () {
  var box = UI.el('tl-rows'), i, d;
  for (i = 0; i < UI.TL_ROWS; i++) {
    d = document.createElement('div');
    d.className = 'ep-row tl-row';
    d.innerHTML = '<div class="tl-label"></div><div class="tl-value"></div>';
    box.appendChild(d);
    UI.tlRows.push({ root: d, label: d.childNodes[0], value: d.childNodes[1] });
  }
};

UI.openTools = function () {
  if (!UI.tlRows.length) { UI.buildTools(); }
  UI.closeOverlays();
  UI.toolsOpen = true;
  UI.tlEdit = null;
  // пункт «Закрытые группы» — только если этому телевизору они разрешены (страница сервера)
  UI.TOOLS = UI.TOOLS_ALL.filter(function (t) {
    return (t.key !== '_CLOSED' || CONFIG.CLOSED_ALLOWED !== false) && (t.key !== '_EXT' || CONFIG.EXT_ALLOWED !== false);   // расширенные — 0.7.2
  });
  // рамка всегда на первой настройке (а не там, где закрыли)
  UI.tlIdx = 1;
  UI.el('toolsv').style.display = 'block';
  UI.renderTools();
};

UI.closeTools = function () { UI.toolsOpen = false; UI.tlEdit = null; UI.el('toolsv').style.display = 'none'; };

UI.renderTools = function () {
  var i, r, t, v;
  if (!UI.tlRows.length) { return; }
  for (i = 0; i < UI.TL_ROWS; i++) {
    r = UI.tlRows[i];
    t = UI.TOOLS[i];
    if (!t) { r.root.className = 'ep-row tl-row empty'; continue; }
    if (t.head) {
      r.root.className = 'ep-row ep-day tl-row';
      r.label.innerHTML = t.head;
      r.value.innerHTML = '';
      continue;
    }
    r.root.className = 'ep-row tl-row' + (i === UI.tlIdx ? ' sel' : '');
    r.label.innerHTML = t.label;
    if (UI.tlEdit && i === UI.tlIdx) { r.value.innerHTML = UI.serverEditHtml(); continue; }
    v = CONFIG[t.key];
    r.value.innerHTML = t.bool ? (v ? 'Да' : 'Нет') : (t.html ? t.fmt(v) : UI.esc(t.fmt ? t.fmt(v) : v));
    if (!t.action && !UI.tlEdit && i === UI.tlIdx) { r.value.innerHTML = '◀  ' + r.value.innerHTML + '  ▶'; }
  }
};

// Следующее значение настройки стрелкой: dir = -1 / +1
UI.toolsStep = function (t, dir) {
  var v = CONFIG[t.key], i, n;
  if (t.bool) { return !v; }
  if (t.list) {
    i = -1;
    for (n = 0; n < t.list.length; n++) { if (t.list[n] === v) { i = n; } }
    if (i < 0) {   // значение не из списка (задано на сервере) — ближайшее в нужную сторону
      for (n = 0; n < t.list.length; n++) { if ((dir > 0 && t.list[n] > v) || (dir < 0 && t.list[n] < v)) { i = n; if (dir > 0) { break; } } }
      return i < 0 ? v : t.list[i];
    }
    n = Math.max(0, Math.min(t.list.length - 1, i + dir));
    if (typeof v === 'string') { n = (i + dir + t.list.length) % t.list.length; }   // цвета — по кругу
    return t.list[n];
  }
  // равномерный шаг: сначала к ближайшему значению на шаге, потом шаг
  v = Math.round((+v || 0) / t.step) * t.step;
  return Math.max(t.min, Math.min(t.max, v + dir * t.step));
};

UI.toolsSet = function (key, v) {
  var old = CONFIG[key];
  if (old === v) { return; }
  Srv.setSetting(key, v);
  if (key === 'ACCENT' || key === 'OVERLAY_OPACITY') { UI.applyAccent(CONFIG.ACCENT); }
  if (key === 'EPG_SHIFT_MIN') { EPG.reshift(); UI.updateProgress(); }
};

UI.handleTools = function (a) {
  var t = UI.TOOLS[UI.tlIdx], n;
  if (UI.tlEdit) { UI.serverEditKey(a); return; }
  if (a === 'back' || a === 'tools' || a === 'exit') { UI.closeTools(); return; }
  if (a === 'info') { UI.closeTools(); UI.openInfo(); return; }
  if (a === 'up' || a === 'down') {
    n = UI.tlIdx;
    do { n = (n + (a === 'up' ? -1 : 1) + UI.TOOLS.length) % UI.TOOLS.length; } while (UI.TOOLS[n].head);
    UI.tlIdx = n;
  }
  else if ((a === 'left' || a === 'right') && !t.action) { UI.toolsSet(t.key, UI.toolsStep(t, a === 'left' ? -1 : 1)); }
  else if (a === 'ok') {
    if (t.bool) { UI.toolsSet(t.key, !CONFIG[t.key]); }
    else if (t.action === 'server') { UI.serverEditStart(); }
    else if (t.action === 'ext') { UI.extToggle(); return; }
    else if (t.action === 'closed') {
      if (UI.closedShown) { UI.hideClosed(); UI.toast('Закрытые группы скрыты'); }
      else if (UI.screen === 'pls' || !Main.parsed) { UI.toast('Сначала откройте плейлист'); }
      else { UI.showClosedAsk(); }
    }
  }
  UI.renderTools();
};

// Адрес сервера: четыре числа IP и порт. Цифры — в выделенное поле, ◀ ▶ — соседнее поле,
// OK — сохранить и переподключиться, Return — отмена. Хранится только на этом телевизоре.
UI.serverEditStart = function () {
  var m = /(\d+)\.(\d+)\.(\d+)\.(\d+)(?::(\d+))?/.exec(Srv.url || '');
  UI.tlEdit = { parts: m ? [m[1], m[2], m[3], m[4], m[5] || '18090'] : ['192', '168', '1', '', '18090'], idx: m ? 0 : 3, fresh: true };
};

UI.serverEditHtml = function () {
  var e = UI.tlEdit, h = '', i;
  for (i = 0; i < 5; i++) {
    if (i) { h += i === 4 ? ':' : '.'; }
    h += '<span class="se' + (i === e.idx ? ' cur' : '') + '">' + (e.parts[i] || '&nbsp;') + '</span>';
  }
  return h + '<span class="se-hint">OK — сохранить</span>';
};

UI.serverEditKey = function (a) {
  var e = UI.tlEdit, d = /^digit(\d)$/.exec(a), max = e.idx === 4 ? 5 : 3, url;
  if (d) {
    if (e.fresh) { e.parts[e.idx] = ''; e.fresh = false; }
    if (e.parts[e.idx].length >= max) { e.parts[e.idx] = ''; }
    e.parts[e.idx] += d[1];
    if (e.parts[e.idx].length >= max && e.idx < 4) { e.idx++; e.fresh = true; }
  }
  else if (a === 'left') { e.idx = Math.max(0, e.idx - 1); e.fresh = true; }
  else if (a === 'right') { e.idx = Math.min(4, e.idx + 1); e.fresh = true; }
  else if (a === 'back') { UI.tlEdit = null; }
  else if (a === 'ok') {
    if (!e.parts[0] || !e.parts[1] || !e.parts[2] || !e.parts[3] || !e.parts[4] || +e.parts[0] > 255 || +e.parts[1] > 255 || +e.parts[2] > 255 || +e.parts[3] > 255) {
      UI.toast('Адрес неполный или неверный');
      return;
    }
    url = 'http://' + (+e.parts[0]) + '.' + (+e.parts[1]) + '.' + (+e.parts[2]) + '.' + (+e.parts[3]) + ':' + (+e.parts[4]);
    UI.tlEdit = null;
    Srv.setServer(url);
    UI.closeTools();
    UI.toast('Адрес сервера сохранён: ' + url.replace(/^http:\/\//, ''));
    Main.reload();
    return;
  }
  UI.renderTools();
};

// ----- закрытые группы -----
// Закрыты по словам в названии (ADULT_KEYWORDS) и вручную на сервере (CLOSED_GROUPS); стоят в конце списка.
// По умолчанию скрыты. Tools → «Закрытые группы» + PIN — показаны, и 1 минуту вход в них без PIN.
// Вернулись на главный экран из закрытой группы — вход снова через PIN. 15 минут без нажатий на плитках
// закрытой группы — выход на главный экран (если играет плеер — не выходим). Ещё 15 минут без входа
// в закрытую группу — скрываются. Выключение, выход, другое приложение поверх — скрываются сразу.
UI.CLOSED_IDLE_MS = 15 * 60 * 1000;
UI.CLOSED_FREE_MS = 60 * 1000;

UI.closedAccess = function () { return UI.unlocked || Date.now() < UI.freeUntil; };

// Вход в группу (или её канал): открытая — сразу; закрытая скрытая — нельзя; показанная — по правилам PIN
UI.needAccess = function (g, onOk) {
  if (!g || !g.adult) { onOk(); return; }
  if (!UI.closedShown) { return; }
  if (UI.closedAccess()) { UI.unlocked = true; UI.closedUsedAt = Date.now(); onOk(); return; }
  UI.showPin(onOk);
};

UI.showClosedAsk = function () {
  var pin = String(CONFIG.ADULT_PIN);
  UI.pinAsk('PIN закрытых групп', pin.length, function (b) {
    if (b !== pin) { return 'Неверный PIN'; }
    var i;
    UI.closedShown = true;
    UI.freeUntil = Date.now() + UI.CLOSED_FREE_MS;
    UI.closedUsedAt = Date.now();
    // сразу на экран групп, рамка — на первой закрытой группе (плеер, если играл, останавливается)
    UI.closeTools();
    UI.closeOverlays();
    if (UI.screen === 'player') { UI.leavePlayer(); }
    UI.applyClosed();
    UI.screen = 'groups';
    UI.idx = 0;
    for (i = 0; i < UI.groups.length; i++) { if (UI.groups[i].adult) { UI.idx = i; break; } }
    UI.curPage = -1;
    UI.refresh(true);
    UI.toast('Закрытые группы показаны');
    return true;
  });
};

// Скрыть закрытые группы; если сейчас внутри закрытой группы — на главный экран
UI.hideClosed = function () {
  var inside = UI.closedContext();
  UI.closedShown = false;
  UI.unlocked = false;
  UI.freeUntil = 0;
  if (inside) {
    UI.closeOverlays();
    if (UI.screen === 'player') { Player.stop(); document.body.className = ''; }
    UI.group = null;
    UI.groupIdx = 0;
    UI.screen = 'groups';
    UI.idx = 0;
  }
  UI.applyClosed();
};

// ----- расширенный режим -----
// Включается в Tools без пароля; держится до выхода из приложения, ухода в фон (выключение телевизора,
// другое приложение) или выключения в Tools. Программа расширенных групп загружается только при включении.
UI.setExt = function (on) {
  var inside;
  if (on === UI.extMode) { return; }
  if (on) {
    UI.extMode = true;
    UI.applyClosed();
    UI.favRebuild();
    UI.renderTools();
    UI.toast('Расширенный режим включён');
    Main.loadEpgExt();
    return;
  }
  inside = (UI.screen === 'channels' && UI.group && UI.group.ext) ||
    (UI.screen === 'player' && Player.channel && Player.channel.g.ext) || (UI.chlOpen && UI.chlGroup && UI.chlGroup.ext);
  UI.extMode = false;
  if (inside) {
    UI.closeOverlays();
    if (UI.screen === 'player') { Player.stop(); document.body.className = ''; }
    UI.group = null;
    UI.screen = 'groups';
    UI.idx = 0;
  }
  UI.applyClosed();
  UI.favRebuild();
  if (UI.screen !== 'player') { UI.curPage = -1; UI.refresh(true); }
  UI.renderTools();
  EPG.drop(Main.extIds());
  if (UI.toolsOpen) { UI.toast('Расширенный режим выключен'); }
};

// Tools → «Расширенный режим» (0.7.3), как «Закрытые группы»: показать / скрыть и сразу на экран групп
// (Tools закрывается, плеер останавливается); при показе рамка — на первой расширенной группе
UI.extToggle = function () {
  var on = !UI.extMode, i;
  if (UI.screen === 'pls' || !Main.parsed) { UI.toast('Сначала откройте плейлист'); return; }
  UI.closeTools();
  UI.closeOverlays();
  if (UI.screen === 'player') { UI.leavePlayer(); }
  UI.group = null;
  UI.screen = 'groups';
  UI.idx = 0;
  UI.setExt(on);
  if (on) { for (i = 0; i < UI.groups.length; i++) { if (UI.groups[i].ext) { UI.idx = i; break; } } }
  UI.curPage = -1;
  UI.refresh(true);
  UI.toast(on ? 'Расширенные группы показаны' : 'Расширенные группы скрыты');
};

// Сейчас открыта закрытая группа или играет её канал
UI.closedContext = function () {
  return !!((UI.screen === 'channels' && UI.group && UI.group.adult) ||
    (UI.screen === 'player' && Player.channel && Player.channel.g.adult) ||
    (UI.chlOpen && UI.chlGroup && UI.chlGroup.adult));
};

// Пересобрать видимые группы и экран
UI.applyClosed = function () {
  var cur = UI.screen === 'groups' ? UI.groups[UI.idx] : null;
  UI.filterGroups();
  if (UI.group) { UI.groupIdx = Math.max(0, UI.group.index); }
  if (cur) { UI.idx = Math.max(0, cur.index); }
  if (UI.screen !== 'player') { UI.curPage = -1; UI.refresh(true); }
};

// Раз в 30 секунд: таймеры закрытых групп
UI.closedTick = function () {
  var now = Date.now();
  if (!UI.closedShown) { return; }
  if (UI.closedContext()) { UI.closedUsedAt = now; }
  if (UI.screen === 'channels' && UI.group && UI.group.adult && now - UI.lastKeyAt > UI.CLOSED_IDLE_MS && !UI.toolsOpen) {
    UI.closeOverlays();
    UI.backToGroups();
    return;
  }
  if (!UI.closedContext() && now - UI.closedUsedAt > UI.CLOSED_IDLE_MS) { UI.hideClosed(); }
};

// ----- описание передачи (Info в плеере, в списке каналов, в программе передач) -----
// Окно внизу, на месте панели канала. Описание сервер отдаёт по одной передаче.
UI.descOpen = false;
UI.descSeq = 0;

UI.showDesc = function (ch, t, prog) {
  var p = prog || (ch ? UI.progAt(ch, t) : null), box = UI.el('descbox'), seq = ++UI.descSeq, txt = UI.el('ds-text');
  if (!ch) { return; }
  UI.hideInfo();
  UI.el('ds-name').innerHTML = ch.num + ' ' + UI.esc(ch.name);
  UI.el('ds-time').innerHTML = p ? UI.dayLabel(p.s) + ', ' + U.hhmm(p.s) + ' – ' + U.hhmm(p.e) : '';
  UI.el('ds-title').innerHTML = p ? UI.esc(p.t) : 'Нет данных о передаче';
  txt.innerHTML = '';
  box.className = UI.chlOpen || UI.epgOpen ? 'dense' : '';
  box.style.display = 'block';
  UI.descOpen = true;
  if (UI.chlOpen) { UI.chlKick(); }
  if (!p || p.gen || !ch.tvgId) { txt.innerHTML = '<span class="ds-none">Описания нет</span>'; return; }
  if (!Srv.on) { txt.innerHTML = '<span class="ds-none">Описание недоступно: сервер не отвечает</span>'; return; }
  txt.innerHTML = '<span class="ds-none">Загрузка описания…</span>';
  U.get(Srv.url + '/api/desc?ch=' + encodeURIComponent(ch.tvgId) + '&s=' + (p.s - EPG.shift) + (Main.plId ? '&pl=' + Main.plId : ''), { timeout: 5000 }, function (err, text) {
    var r = null;
    if (seq !== UI.descSeq || !UI.descOpen) { return; }
    if (!err) { try { r = JSON.parse(text); } catch (e) { r = null; } }
    txt.innerHTML = r && r.d ? UI.esc(r.d) : '<span class="ds-none">Описания нет</span>';
  });
};

UI.closeDesc = function () {
  if (!UI.descOpen) { return; }
  UI.descOpen = false;
  UI.descSeq++;
  UI.el('descbox').style.display = 'none';
};

// ----- звуковые дорожки (Guide в плеере) -----
// Значок динамика в панели канала — если дорожек несколько. Выбор не запоминается: на другом канале
// и при возврате — дорожка по умолчанию.
UI.SPEAKER = '<svg class="spk" width="30" height="26" viewBox="0 0 30 26"><path d="M2 9h6l8-7v22l-8-7H2z" fill="#fff"/>' +
  '<path d="M20 7c2.5 2.5 2.5 9.5 0 12M24 3c5 5 5 15 0 20" stroke="#fff" stroke-width="2.4" fill="none" stroke-linecap="round"/></svg>';

UI.spkShown = false;

UI.audioNext = function () {
  var r = Player.nextAudio();
  if (!r) { return; }
  // только табличка; панель канала не открываем
  // без языка: на Tizen плеер его не отдаёт (0.6.9), на Orsay тоже не показываем — одинаково
  UI.toast('Звук: дорожка ' + r.i + ' из ' + r.n, 2500);
};

// Окно «…Нажмите ещё раз 🔴»: повторная красная — onYes, любая другая кнопка или 6 секунд — отмена.
// Используется для Избранного и удаления сохранений.
UI.confirmRed = function (text, onYes) {
  UI.favqOpen = true;
  UI.favqYes = onYes;
  UI.el('favq-text').innerHTML = text;
  UI.el('favq').style.display = 'block';
  if (UI.favqTimer) { clearTimeout(UI.favqTimer); }
  UI.favqTimer = setTimeout(UI.closeFavq, 6000);
  if (UI.chlOpen) { UI.chlKick(); }
};

UI.closeFavq = function () {
  UI.favqOpen = false;
  UI.favqYes = null;
  UI.el('favq').style.display = 'none';
  if (UI.favqTimer) { clearTimeout(UI.favqTimer); UI.favqTimer = null; }
};

// Красная кнопка на канале: добавить в Избранное или убрать
UI.favAsk = function (ch) {
  if (!ch || ch.g.adult) { return; }                 // каналы закрытых групп в Избранное не добавляются
  UI.confirmRed((UI.isFav(ch) ? 'Убрать из Избранного: ' : 'Добавить в Избранное: ') + ch.num + ' ' + UI.esc(ch.name),
    function () { UI.favToggle(ch); });
};

UI.favToggle = function (ch) {
  var k = UI.favKey(ch);
  if (UI.favKeys[k]) { delete UI.favKeys[k]; Srv.push('/api/fav', { remove: [k], pl: Main.plId || undefined }); }
  else { UI.favKeys[k] = true; Srv.push('/api/fav', { add: [k], pl: Main.plId || undefined }); }
  UI.favSave();
  UI.favChanged();
};

// Избранное изменилось (здесь или на другом телевизоре): пересобрать группу и экран
UI.favChanged = function () {
  var wasIdx = UI.idx, playing = Player.channel;
  if (!UI.favGroup) { return; }
  UI.favRebuild();
  if (UI.group === UI.favGroup) {
    if (UI.screen === 'player' && playing) {
      // текущий канал убрали из Избранного: дальше листаем его собственную группу
      UI.playIdx = UI.useGroupOf(playing);
      UI.idx = UI.playIdx;
    } else {
      UI.idx = Math.max(0, Math.min(wasIdx, UI.favGroup.channels.length - 1));
    }
    if (UI.chlOpen && UI.chlGroup === UI.favGroup) {
      UI.chlIdx = Math.max(0, Math.min(UI.chlIdx, UI.chlGroup.channels.length - 1));
      if (!UI.chlGroup.channels.length) { UI.closeChList(); }
    }
  }
  if (UI.chlOpen) { UI.renderChList(); UI.chlKick(); }
  if (UI.screen !== 'player') { UI.curPage = -1; UI.refresh(true); }
};

// ----- сохранения -----
// Синяя кнопка в плеере сохраняет текущее место (эфир — момент «сейчас», архив — текущую минуту).
// Жёлтая — список сохранений; в списке OK или жёлтая запускают выбранное (две жёлтые подряд — последнее).
// Взрослые каналы не сохраняются,
// у канала без архива сохранять нечего. Сохранение живёт, пока его место есть в архиве канала;
// всего не больше 100. Общие для всех телевизоров (через сервер), без сервера ждут в очереди.

UI.SV_MAX = 100;
UI.saves = [];               // новые первыми
UI.svOpen = false; UI.svIdx = 0; UI.svRows = [];

UI.savesStore = function () { U.store.set('arctv.saves', JSON.stringify(UI.saves)); };

UI.savesPrune = function () {
  var now = U.nowSec(), out = [], i, v;
  for (i = 0; i < UI.saves.length; i++) {
    v = UI.saves[i];
    if (v && v.pos && v.pos >= now - (v.rec > 0 ? v.rec : 7) * 86400) { out.push(v); }
  }
  out.sort(function (a, b) { return b.at - a.at; });
  if (out.length > UI.SV_MAX) { out.length = UI.SV_MAX; }
  UI.saves = out;
};

UI.savesLoad = function () {
  var raw = U.store.get('arctv.saves');
  try { UI.saves = raw ? JSON.parse(raw) : []; } catch (e) { UI.saves = []; }
  UI.savesPrune();
};

// Сохранения с сервера
UI.savesSet = function (list) {
  // список открыт: рамка остаётся на том же сохранении (на первой строке — остаётся первой, самое новое)
  var selId = UI.svOpen && UI.svIdx > 0 && UI.saves[UI.svIdx] ? UI.saves[UI.svIdx].id : '', i;
  UI.saves = (list || []).slice();
  UI.savesPrune();
  UI.savesStore();
  if (UI.svOpen) {
    if (selId) { for (i = 0; i < UI.saves.length; i++) { if (UI.saves[i].id === selId) { UI.svIdx = i; break; } } }
    UI.svIdx = Math.min(UI.svIdx, Math.max(0, UI.saves.length - 1));
    UI.renderSaves();
  }
};

// Синяя кнопка в плеере
UI.saveHere = function () {
  var ch = Player.channel, pos, p, v;
  if (!ch || Player.mode === 'stop') { return; }
  if (ch.g.adult) { return; }                                    // взрослые — не сохраняем, молча
  if (ch.rec <= 0) { UI.toast('У канала нет архива', 2000, true); return; }
  pos = Math.floor(UI.seekPending ? UI.seekTarget : (Player.mode === 'archive' ? Player.archivePosition() : U.nowSec()));
  p = UI.progAt(ch, pos);
  v = {
    id: Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36),
    ck: UI.favKey(ch), ch: ch.num + ' ' + ch.name, t: p ? p.t : UI.NO_PROG,
    ps: p ? p.s : 0, pe: p ? p.e : 0, pos: pos, rec: ch.rec, at: U.nowMs(), pl: Main.plId || 0
  };
  UI.saves.unshift(v);
  if (UI.saves.length > UI.SV_MAX) { UI.saves.length = UI.SV_MAX; }
  UI.savesStore();
  Srv.push('/api/save', { add: v });
  UI.toast('Позиция сохранена', 2000, true);
};

UI.SV_BACK = 10;

// Канал сохранения в текущем плейлисте
UI.saveChannel = function (v) {
  var i;
  for (i = 0; i < UI.channels.length; i++) { if (UI.favKey(UI.channels[i]) === v.ck) { return UI.channels[i]; } }
  return null;
};

UI.savePlay = function (v) {
  // сохранение другого плейлиста — сначала войти в него (без экрана «Плейлисты»), потом запустить
  if (Main.multi() && v.pl && v.pl !== Main.loadedId) {
    var pl = Main.plById(v.pl);
    if (!pl) { UI.toast('Этого плейлиста больше нет'); return; }
    UI.closeSaves();
    Main.openPl(pl, function () { UI.savePlay(v); });
    return;
  }
  var ch = UI.saveChannel(v);
  if (!ch) { UI.toast('Этого канала нет в плейлисте'); return; }
  if (ch.g.ext && !UI.extMode) { UI.toast('Канал расширенной группы — включите расширенный режим (Tools)', 4000); return; }
  if (v.pos < U.nowSec() - ch.rec * 86400) { UI.toast('Передача уже не в архиве'); return; }
  UI.closeSaves();
  UI.closeEpg(true);
  UI.closeChList();
  // ближе «границы эфира» к «сейчас» — просто эфир (Player.playArchive решает сам)
  // на 10 секунд раньше сохранённого места: архив идёт кусками по 5–10 с, эфир в плеере отстаёт от часов
  UI.startChannel(UI.useGroupOf(ch), v.pos - UI.SV_BACK);
  UI.showInfo(true);
};

UI.buildSaves = function () {
  var box = UI.el('sv-rows'), i, d;
  for (i = 0; i < UI.ROWS; i++) {
    d = document.createElement('div');
    d.className = 'ep-row';
    d.innerHTML = '<div class="sv-when"></div><div class="sv-ch"></div><div class="sv-title"></div>';
    box.appendChild(d);
    UI.svRows.push({ root: d, when: d.childNodes[0], ch: d.childNodes[1], title: d.childNodes[2] });
  }
};

UI.openSaves = function () {
  if (!UI.svRows.length) { UI.buildSaves(); }
  UI.savesPrune();
  UI.hideInfo();
  UI.closeEpg(true);
  UI.closeChList();
  UI.svOpen = true;
  UI.svIdx = 0;
  UI.el('svlist').style.display = 'block';
  UI.renderSaves();
  // сразу спрашиваем сервер: сохранения с других телевизоров видны без ожидания (обычно доли секунды)
  if (Srv.enabled() && !Main.loading) { Srv.sync(function (ok) { if (ok) { UI.favChanged(); } }); }
};

UI.closeSaves = function () {
  if (!UI.svOpen) { return; }
  UI.svOpen = false;
  UI.el('svlist').style.display = 'none';
};

UI.svWhen = function (sec) {
  var d = new Date(sec * 1000);
  return UI.DAYS[d.getDay()] + ' ' + U.dayhhmm(sec);
};

UI.renderSaves = function () {
  var list = UI.saves, rows = UI.ROWS, start = Math.floor(UI.svIdx / rows) * rows, i, r, v;
  for (i = 0; i < rows; i++) {
    r = UI.svRows[i];
    v = list[start + i];
    if (!v) { r.root.className = 'ep-row empty'; continue; }
    r.root.className = 'ep-row' + (start + i === UI.svIdx ? ' sel' : '');
    r.when.innerHTML = UI.svWhen(v.pos);
    // плейлистов несколько — перед каналом имя плейлиста
    r.ch.innerHTML = (Main.multi() && Main.plById(v.pl) ? '<span class="sv-pl">' + UI.esc(Main.plById(v.pl).name) + ' · </span>' : '') + UI.esc(v.ch);
    r.title.innerHTML = UI.esc(v.t || '');
  }
  if (!list.length) {
    r = UI.svRows[0];
    r.root.className = 'ep-row ep-day';
    r.when.innerHTML = '';
    r.ch.innerHTML = '';
    r.title.innerHTML = 'Сохранений нет. Синяя кнопка в плеере сохраняет текущее место.';
  }
  UI.setThumb('sv-thumb', start, list.length);
};

UI.handleSaves = function (a) {
  var len = UI.saves.length, rows = UI.ROWS, pages, page, v;
  if (a === 'back') { UI.closeSaves(); return; }
  if (!len) { if (a === 'ok' || a === 'yellow') { UI.closeSaves(); } return; }
  if (a === 'up') { UI.svIdx = UI.svIdx > 0 ? UI.svIdx - 1 : len - 1; }
  else if (a === 'down') { UI.svIdx = UI.svIdx < len - 1 ? UI.svIdx + 1 : 0; }
  else if (a === 'left' || a === 'chdown' || a === 'right' || a === 'chup') {
    pages = Math.ceil(len / rows);
    page = Math.floor(UI.svIdx / rows) + (a === 'left' || a === 'chdown' ? -1 : 1);
    if (page < 0) { page = pages - 1; }
    if (page >= pages) { page = 0; }
    UI.svIdx = Math.min(len - 1, page * rows + UI.svIdx % rows);
  }
  else if (a === 'ok' || a === 'yellow') { UI.savePlay(UI.saves[UI.svIdx]); return; }
  else if (a === 'red') {
    v = UI.saves[UI.svIdx];
    UI.confirmRed('Удалить сохранение: ' + UI.esc(v.ch) + ', ' + UI.svWhen(v.pos), function () { UI.saveDelete(v); });
    return;
  }
  else { return; }
  UI.renderSaves();
};

UI.saveDelete = function (v) {
  var i;
  for (i = 0; i < UI.saves.length; i++) { if (UI.saves[i].id === v.id) { UI.saves.splice(i, 1); break; } }
  UI.savesStore();
  Srv.push('/api/save', { remove: v.id });
  UI.svIdx = Math.max(0, Math.min(UI.svIdx, UI.saves.length - 1));
  if (UI.svOpen) { UI.renderSaves(); }
};

// ----- окно подтверждения: OK — да, любая другая кнопка — нет -----

// onNo — для Return (необязательно), остальные кнопки просто закрывают окно. hint — своя подсказка.
UI.ask = function (html, onYes, onNo, hint) {
  UI.askOpen = true;
  UI.askYes = onYes;
  UI.askNo = onNo || null;
  UI.el('ask-text').innerHTML = html;
  UI.el('ask-hint').innerHTML = hint || 'OK — да &nbsp;&nbsp; Return — нет';
  UI.el('ask').style.display = 'block';
  if (UI.chlOpen) { UI.chlKick(); }
};

// yes: true — OK, false — Return, null — другая кнопка (просто закрыть)
UI.askAnswer = function (yes) {
  var f = UI.askYes, g = UI.askNo;
  UI.askOpen = false;
  UI.askYes = null;
  UI.askNo = null;
  UI.el('ask').style.display = 'none';
  if (yes === true && f) { f(); }
  else if (yes === false && g) { g(); }
};

// ----- выход из приложения -----

// key — кнопка, открывшая окно: 'exit' или 'back' (по умолчанию); выйти можно только ею же
UI.askExit = function (key) {
  UI.exitKey = key === 'exit' ? 'exit' : 'back';
  UI.exitOpen = true;
  UI.el('exitq').innerHTML = 'Нажмите ' + (UI.exitKey === 'exit' ? 'Exit' : 'Return') + ' ещё раз для выхода';
  UI.el('exitq').style.display = 'block';
  if (UI.exitTimer) { clearTimeout(UI.exitTimer); }
  UI.exitTimer = setTimeout(UI.closeExit, 6000);
};

UI.closeExit = function () {
  UI.exitOpen = false;
  UI.el('exitq').style.display = 'none';
  if (UI.exitTimer) { clearTimeout(UI.exitTimer); UI.exitTimer = null; }
};

// Полоса прокрутки: start — первая видимая строка, total — всего строк
UI.setThumb = function (id, start, total) {
  var th = UI.el(id), H = 924, h, top;
  if (total <= UI.ROWS) { th.style.display = 'none'; return; }
  h = Math.max(30, Math.round(H * UI.ROWS / total));
  top = Math.round((H - h) * start / (total - UI.ROWS));
  th.style.display = 'block';
  th.style.height = h + 'px';
  th.style.top = Math.max(0, Math.min(H - h, top)) + 'px';
};

// ----- список каналов поверх видео -----

UI.openChList = function () {
  UI.hideInfo();
  UI.chlOpen = true;
  UI.chlGroup = UI.group;
  UI.chlIdx = UI.playIdx;
  UI.el('cl-title').innerHTML = UI.esc(UI.chlGroup.name);
  UI.el('chlist').style.display = 'block';
  UI.renderChList();
  UI.chlKick();
};

// Автоскрытие списка после паузы в нажатиях
UI.chlKick = function () {
  if (UI.chlTimer) { clearTimeout(UI.chlTimer); }
  UI.chlTimer = setTimeout(UI.closeChList, (CONFIG.CHLIST_HIDE_SEC || 20) * 1000);
};

UI.closeChList = function () {
  if (UI.chlTimer) { clearTimeout(UI.chlTimer); UI.chlTimer = null; }
  if (!UI.chlOpen) { return; }
  UI.chlOpen = false;
  UI.el('chlist').style.display = 'none';
};

UI.renderChList = function () {
  var list = UI.chlGroup.channels, rows = UI.ROWS, start = Math.floor(UI.chlIdx / rows) * rows,
    now = U.nowSec(), i, r, ch, p;
  for (i = 0; i < rows; i++) {
    r = UI.chlRows[i];
    ch = list[start + i];
    if (!ch) { r.root.className = 'cl-row empty'; continue; }
    r.root.className = 'cl-row' + (start + i === UI.chlIdx ? ' sel' : '');
    r.num.innerHTML = ch.num;
    UI.setLogo(r.img, ch.logo);
    r.name.innerHTML = UI.esc(ch.name);
    r.dot.style.display = ch.rec > 0 ? 'inline' : 'none';
    p = ch.tvgId ? EPG.at(ch.tvgId, now) : null;
    r.prog.innerHTML = p ? UI.esc(p.t) : '';
    r.left.innerHTML = p ? '+' + Math.max(0, Math.ceil((p.e - now) / 60)) : '';
    r.bar.style.display = p ? 'block' : 'none';
    r.fill.style.width = UI.percent(p, now) + '%';
    r.fav.style.display = UI.isFav(ch) ? 'block' : 'none';
  }
  UI.setThumb('cl-thumb', start, list.length);
};

UI.chlMove = function (delta) {
  var len = UI.chlGroup.channels.length, n = UI.chlIdx + delta;
  if (n < 0) { n = len - 1; }
  if (n >= len) { n = 0; }
  UI.chlIdx = n;
  UI.renderChList();
};

// Листание страницами по кругу
UI.chlPage = function (dir) {
  var len = UI.chlGroup.channels.length, rows = UI.ROWS, pages = Math.ceil(len / rows),
    page = Math.floor(UI.chlIdx / rows) + dir;
  if (page < 0) { page = pages - 1; }
  if (page >= pages) { page = 0; }
  UI.chlIdx = Math.min(len - 1, page * rows + UI.chlIdx % rows);
  UI.renderChList();
};

// ◀ ▶ в списке каналов: соседняя группа по кругу (как P± на плитках; закрытые пропускаются)
UI.chlSwitchGroup = function (d) {
  var g = UI.nextGroup(UI.chlGroup, d);
  if (!g) { return; }
  UI.chlGroup = g;
  UI.chlIdx = Math.max(0, UI.indexIn(g, Player.channel));
  UI.el('cl-title').innerHTML = UI.esc(g.name);
  UI.renderChList();
  UI.chlKick();
};

UI.handleChList = function (a) {
  UI.chlKick();
  if (a === 'up') { UI.chlMove(-1); }
  else if (a === 'down') { UI.chlMove(1); }
  else if (a === 'left') { UI.chlSwitchGroup(-1); }
  else if (a === 'right') { UI.chlSwitchGroup(1); }
  else if (a === 'chdown') { UI.chlPage(-1); }
  else if (a === 'chup') { UI.chlPage(1); }
  else if (a === 'ok') {
    if (UI.chlGroup === UI.group && UI.chlIdx === UI.playIdx && Player.mode === 'live') { UI.closeChList(); }
    else {
      // канал из другой группы: эта группа становится текущей (P± в плеере листает её)
      UI.group = UI.chlGroup;
      UI.groupIdx = UI.group.index;
      UI.startChannel(UI.chlIdx, 0);
      UI.renderChList();
    }
  }
  else if (a === 'green') { UI.openEpg(UI.chlGroup.channels[UI.chlIdx], 'list'); }
  else if (a === 'red') { UI.favAsk(UI.chlGroup.channels[UI.chlIdx]); }
  else if (a === 'info') { UI.showDesc(UI.chlGroup.channels[UI.chlIdx], U.nowSec()); }
  else if (a === 'back') { UI.closeChList(); }
  else { UI.closeChList(); UI.handlePlayer(a); }
};

// ----- программа передач канала -----

UI.DAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

UI.dayKey = function (sec) {
  var d = new Date(sec * 1000);
  return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
};

UI.dayLabel = function (sec) {
  // «Сегодня, ср 28.10», «Вчера, вт 27.10», «Завтра, чт 29.10», остальные «пн 26.10»
  var d = new Date(sec * 1000), now = U.nowSec(), k = UI.dayKey(sec), w = '';
  if (k === UI.dayKey(now)) { w = 'Сегодня, '; }
  else if (k === UI.dayKey(now - 86400)) { w = 'Вчера, '; }
  else if (k === UI.dayKey(now + 86400)) { w = 'Завтра, '; }
  return w + UI.DAYS[d.getDay()] + ' ' + U.pad2(d.getDate()) + '.' + U.pad2(d.getMonth() + 1);
};

// Передача есть в архиве: уже началась и не старше глубины архива канала
UI.inArchive = function (ch, p, now) {
  return ch.rec > 0 && p.s < now && p.s >= now - ch.rec * 86400;
};

// ----- почасовые блоки для каналов с архивом, но без программы передач -----

UI.NO_PROG = 'Нет программы';

UI.hasEpg = function (ch) { return !!(ch.tvgId && EPG.list(ch.tvgId).length); };

// Нужны ли часовые блоки: программа уже загружена (или не грузится), а у канала её нет, но есть архив
UI.useHours = function (ch) { return ch.rec > 0 && !EPG.loading && !UI.hasEpg(ch); };

// Часовой блок, в который попадает момент t
UI.hourAt = function (t) {
  // от абсолютного времени: без зацикливания на переводе часов (часовые пояса с целым смещением)
  var s = Math.floor(t / 3600) * 3600;
  return { s: s, e: s + 3600, t: UI.NO_PROG, gen: true };
};

// Передача в момент t: из программы или часовой блок
UI.progAt = function (ch, t) {
  if (UI.hasEpg(ch)) { return EPG.at(ch.tvgId, t); }
  return UI.useHours(ch) ? UI.hourAt(t) : null;
};

// Список передач канала: программа или часовые блоки за глубину архива до текущего часа
UI.progList = function (ch) {
  var list = [], now = U.nowSec(), b, last;
  if (UI.hasEpg(ch)) { return EPG.list(ch.tvgId); }
  if (!UI.useHours(ch)) { return list; }
  b = UI.hourAt(now - ch.rec * 86400);
  if (b.s < now - ch.rec * 86400) { b = UI.hourAt(b.e); }        // первый целый час внутри архива
  last = UI.hourAt(now).s;
  while (b.s <= last) { list.push(b); b = UI.hourAt(b.e); }
  return list;
};

// from: 'list' (из списка каналов), 'player', 'grid' (из сетки каналов)
UI.openEpg = function (channel, from) {
  var all = UI.progList(channel), now = U.nowSec(), items = [], i, k, lastDay = -1, cur = -1;
  for (i = 0; i < all.length; i++) {
    k = UI.dayKey(all[i].s);
    if (k !== lastDay) { items.push({ day: UI.dayLabel(all[i].s) }); lastDay = k; }
    if (cur < 0 && all[i].e > now) { cur = items.length; }
    items.push(all[i]);
  }
  if (cur < 0) { cur = items.length - 1; }
  UI.epgChannel = channel;
  UI.epgItems = items;
  UI.epgIdx = cur < 0 ? 0 : cur;
  // при открытии текущая передача посередине окна, даже если следующих передач мало (ниже — пустые строки)
  UI.epgStart = Math.max(0, UI.epgIdx - Math.floor(UI.ROWS / 2));
  UI.epgFrom = from;
  UI.epgOpen = true;
  if (from === 'list') {
    if (UI.chlTimer) { clearTimeout(UI.chlTimer); UI.chlTimer = null; }
    UI.el('chlist').style.display = 'none';
  }
  UI.hideInfo();
  UI.el('ep-title').innerHTML = channel.num + ' ' + UI.esc(channel.name);
  UI.el('epgv').style.display = 'block';
  UI.renderEpg();
};

// silent=true: закрыть без возврата в список каналов
UI.closeEpg = function (silent) {
  if (!UI.epgOpen) { return; }
  UI.epgOpen = false;
  UI.el('epgv').style.display = 'none';
  if (UI.epgFrom === 'list' && !silent && UI.chlOpen) {
    UI.el('chlist').style.display = 'block';
    UI.renderChList();
    UI.chlKick();
  }
};

UI.renderEpg = function () {
  var items = UI.epgItems, rows = UI.ROWS, now = U.nowSec(), ch = UI.epgChannel, start, i, r, it, cls;
  if (!items.length) {
    for (i = 0; i < rows; i++) { UI.epgRows[i].root.className = 'ep-row empty'; }
    r = UI.epgRows[0];
    r.root.className = 'ep-row ep-day';
    r.time.innerHTML = '';
    r.title.innerHTML = EPG.loaded ? 'Нет программы передач для этого канала' : 'Программа передач ещё загружается… ' + EPG.progress + '%';
    UI.setThumb('ep-thumb', 0, 0);
    UI.el('ep-day').style.display = 'none';
    return;
  }
  UI.epgFit();
  start = UI.epgStart;
  for (i = 0; i < rows; i++) {
    r = UI.epgRows[i];
    it = items[start + i];
    if (!it) { r.root.className = 'ep-row empty'; continue; }
    if (it.day) {
      r.root.className = 'ep-row ep-day';
      r.time.innerHTML = '';
      r.title.innerHTML = it.day;
      continue;
    }
    cls = 'ep-row';
    if (start + i === UI.epgIdx) { cls += ' sel'; }
    if (it.s <= now && now < it.e) { cls += ' live'; }
    else if (it.s > now) { cls += ' future'; }
    if (UI.inArchive(ch, it, now)) { cls += ' has-arch'; }
    r.root.className = cls;
    r.time.innerHTML = U.hhmm(it.s) + ' - ' + U.hhmm(it.e);
    r.title.innerHTML = UI.esc(it.t);
  }
  UI.setThumb('ep-thumb', start, items.length);
  // день выделенной передачи — во вкладке справа сверху
  it = items[UI.epgIdx];
  UI.el('ep-day').innerHTML = it && !it.day ? UI.dayLabel(it.s) : '';
  UI.el('ep-day').style.display = it && !it.day ? 'block' : 'none';
};

// Страница стоит на месте, пока рамка внутри неё; вышла за край — листаем на 15 строк
UI.epgFit = function () {
  var rows = UI.ROWS;
  while (UI.epgIdx < UI.epgStart) { UI.epgStart = Math.max(0, UI.epgStart - rows); }
  while (UI.epgIdx >= UI.epgStart + rows) { UI.epgStart += rows; }
};

// Листание целой страницы: рамка остаётся на той же строке
UI.epgPage = function (dir) {
  var items = UI.epgItems, rows = UI.ROWS, start, n;
  if (!items.length) { return; }
  start = UI.epgStart + dir * rows;
  if (start < 0 && UI.epgStart > 0) { start = 0; }            // докручиваем до самого начала
  if (start < 0 || start >= items.length) { return; }      // край, без перехода по кругу
  n = Math.min(items.length - 1, UI.epgIdx + dir * rows);
  if (n < 0) { n = 0; }
  UI.epgStart = start;
  if (items[n].day) {
    // на строке с датой стоять нельзя: соседняя передача, по возможности на этой же странице
    if (n + 1 < items.length && n + 1 < start + rows) { n = n + 1; }
    else if (n - 1 >= start && !items[n - 1].day) { n = n - 1; }
    else { n = n + 1; }
  }
  UI.epgIdx = n;
  UI.renderEpg();
};

// Перемещение по программе, строки с датой пропускаются
UI.epgMove = function (delta) {
  var items = UI.epgItems, n = UI.epgIdx + delta, step = delta > 0 ? 1 : -1;
  if (!items.length) { return; }
  if (n < 0) { n = 0; }
  if (n > items.length - 1) { n = items.length - 1; }
  while (n >= 0 && n < items.length && items[n].day) { n += step; }
  if (n < 0 || n >= items.length) {
    // упёрлись в край: ищем ближайшую передачу в обратную сторону
    n = Math.max(0, Math.min(items.length - 1, n));
    while (n >= 0 && n < items.length && items[n].day) { n -= step; }
    if (n < 0 || n >= items.length) { return; }
  }
  UI.epgIdx = n;
  UI.renderEpg();
};

UI.epgOk = function () {
  var it = UI.epgItems[UI.epgIdx], ch = UI.epgChannel, now = U.nowSec(), archStart = 0;
  if (!it || it.day) { return; }
  if (it.s > now) { return; }                       // будущая передача
  if (it.e <= now) {
    if (!UI.inArchive(ch, it, now)) { return; }      // нет в архиве
    archStart = it.s;
  } else if (UI.inArchive(ch, it, now)) {
    // идущая передача из списка программ (зелёная) — с начала (0.8.10); если с начала прошло меньше
    // «Границы эфира» (Tools, 30 с), Player.playArchive сам включит эфир. Канал без архива — эфир.
    // Плитки и списки каналов — по-прежнему эфир с текущего момента.
    archStart = it.s;
  }
  UI.closeEpg(true);
  UI.closeChList();
  UI.startChannel(UI.useGroupOf(ch), archStart);
  UI.showInfo(true);
};

UI.handleEpg = function (a) {
  if (a === 'info') {
    var it = UI.epgItems[UI.epgIdx];
    if (it && !it.day) { UI.showDesc(UI.epgChannel, it.s, it); }
    return;
  }
  if (a === 'up') { UI.epgMove(-1); }
  else if (a === 'down') { UI.epgMove(1); }
  else if (a === 'left' || a === 'chdown') { UI.epgPage(-1); }
  else if (a === 'right' || a === 'chup') { UI.epgPage(1); }
  else if (a === 'ok') { UI.epgOk(); }
  else if (a === 'back' || a === 'green') { UI.closeEpg(false); }
};

// ----- PIN -----

// onOk вызывается после верного PIN
// Окно ввода цифр (PIN). len — сколько цифр (ввод закончится сам), 0 — от 4 до 8, ввод заканчивает OK.
// onDone(цифры) возвращает true — закрыть окно, или текст ошибки — показать и начать заново.
// Если onDone открыл следующее окно (смена PIN), текущее не закрывается поверх него.
UI.pinAsk = function (title, len, onDone) {
  UI.pinOpen = true;
  UI.pinBuf = '';
  UI.pinMode = { title: title, len: len, onDone: onDone };
  UI.el('pin-title').innerHTML = title;
  UI.el('pin').style.display = 'block';
  UI.el('pin-msg').innerHTML = len ? '' : '<span class="pin-hint">OK — готово</span>';
  UI.renderPin();
};

// Вход во взрослую группу
UI.showPin = function (onOk) {
  UI.pinAsk('Введите PIN-код', String(CONFIG.ADULT_PIN).length, function (b) {
    if (b !== String(CONFIG.ADULT_PIN)) { return 'Неверный PIN'; }
    UI.unlocked = true;
    UI.closedUsedAt = Date.now();
    if (onOk) { onOk(); }
    return true;
  });
};

UI.renderPin = function () {
  var m = UI.pinMode, n = m.len || Math.max(4, UI.pinBuf.length + (UI.pinBuf.length < 8 ? 1 : 0)), s = '', i;
  for (i = 0; i < n; i++) { s += i < UI.pinBuf.length ? '●' : '○'; }
  UI.el('pin-dots').innerHTML = s;
};

UI.closePin = function () { UI.pinOpen = false; UI.pinMode = null; UI.el('pin').style.display = 'none'; };

UI.pinSubmit = function () {
  var m = UI.pinMode, r = m.onDone(UI.pinBuf);
  if (r === true) { if (UI.pinMode === m) { UI.closePin(); } return; }
  UI.pinBuf = '';
  UI.el('pin-msg').innerHTML = UI.esc(r || '');
  UI.renderPin();
};

UI.pinDigit = function (d) {
  var m = UI.pinMode;
  if (UI.pinBuf.length >= (m.len || 8)) { return; }
  UI.pinBuf += d;
  UI.renderPin();
  if (m.len && UI.pinBuf.length >= m.len) { UI.pinSubmit(); }
};

// ----- обработка команд пульта -----

UI.handle = function (a) {
  var digit = /^digit(\d)$/.exec(a);
  UI.lastKeyAt = Date.now();
  // камера на весь экран (0.8.1): свои кнопки, жёлтая/Tools/Info проходят к обычным окнам
  if (typeof Cams !== 'undefined' && Cams.viewOpen && Cams.key(a)) { return; }
  // окно описания: любая кнопка закрывает его (Info и Return — только закрывают)
  if (UI.descOpen) {
    UI.closeDesc();
    if (a === 'info' || a === 'back') { return; }
  }

  if (UI.pinOpen) {
    if (digit) { UI.pinDigit(digit[1]); }
    else if (a === 'ok' && !UI.pinMode.len) { UI.pinSubmit(); }
    else if (a === 'back') { UI.closePin(); }
    return;
  }

  if (UI.favqOpen) {
    var yes = UI.favqYes;
    UI.closeFavq();
    if (a === 'red' && yes) { yes(); }
    if (UI.chlOpen) { UI.chlKick(); }
    return;
  }

  if (UI.askOpen) {
    if (a === 'ok') { UI.askAnswer(true); } else if (a === 'back') { UI.askAnswer(false); } else { UI.askAnswer(null); }
    return;
  }

  // настройки (Tools) и информация (Info)
  if (UI.toolsOpen) { UI.handleTools(a); return; }
  if (UI.infoOpen) { UI.handleInfo(a); return; }
  if (a === 'tools') { UI.numCancel(); UI.openTools(); return; }
  if (a === 'info' && UI.screen !== 'player' && !UI.epgOpen && !UI.svOpen) { UI.numCancel(); UI.openInfo(); return; }

  // жёлтая — везде: открыть список сохранений; в списке жёлтая запускает выбранное (две жёлтые — последнее)
  if (UI.svOpen) { UI.handleSaves(a); return; }
  if (a === 'yellow') { UI.numCancel(); UI.openSaves(); return; }

  if (UI.epgOpen) { UI.handleEpg(a); return; }

  // 0 первой цифрой на экранах групп и плиток — перезагрузка плейлиста и программы передач
  // (на экране «Плейлисты» — всех плейлистов; остальные цифры там не работают)
  if (digit && digit[1] === '0' && !UI.numBuf && UI.screen !== 'player' && !UI.chlOpen) { Main.reload(); return; }
  if (UI.screen === 'pls') {
    if (digit || a === 'red' || a === 'green' || a === 'blue') { return; }
    if (a === 'up' || a === 'down' || a === 'left' || a === 'right') { UI.move(a); }
    else if (a === 'chup') { UI.move('pgup'); }
    else if (a === 'chdown') { UI.move('pgdown'); }
    else if (a === 'ok') { UI.openItem(); }
    else if (a === 'back') { UI.askExit(); }
    return;
  }

  // набор номера канала (на экране камер номеров нет)
  if (digit) { if (UI.screen !== 'cams') { UI.numStart(digit[1]); } return; }
  if (UI.numBuf) {
    if (a === 'ok') { UI.numCommit(); return; }
    if (a === 'back') { UI.numCancel(); return; }
    UI.numCancel();
  }

  if (UI.chlOpen) { UI.handleChList(a); return; }
  if (UI.screen === 'player') { UI.handlePlayer(a); return; }

  if (a === 'up' || a === 'down' || a === 'left' || a === 'right') { UI.move(a); }
  else if (a === 'chup') { if (UI.screen === 'channels') { UI.switchGroup(1); } else { UI.move('pgup'); } }
  else if (a === 'chdown') { if (UI.screen === 'channels') { UI.switchGroup(-1); } else { UI.move('pgdown'); } }
  else if (a === 'ok') { UI.openItem(); }
  else if (a === 'green' && UI.screen === 'channels' && UI.group.channels[UI.idx]) { UI.openEpg(UI.group.channels[UI.idx], 'grid'); }
  else if (a === 'red' && UI.screen === 'channels' && UI.group.channels[UI.idx]) { UI.favAsk(UI.group.channels[UI.idx]); }
  else if (a === 'back') {
    if (UI.screen === 'cams') { Cams.back(); }
    else if (UI.screen === 'channels') { UI.backToGroups(); }
    else if (Main.multi()) { Main.toPls(); }                // несколько плейлистов — к экрану «Плейлисты»
    else { UI.askExit(); }                                  // на главном экране Return — запрос выхода
  }
};

UI.handlePlayer = function (a) {
  UI.status = '';
  if (a === 'back') { UI.leavePlayer(); }
  else if (a === 'chup') { UI.switchChannel(1); }        // Channel Up: следующий канал
  else if (a === 'chdown') { UI.switchChannel(-1); }     // Channel Down: предыдущий канал
  else if (a === 'down') { UI.showInfo(true); }          // вниз: показать панель канала
  else if (a === 'up') { UI.hideInfo(); }                // вверх: скрыть панель канала
  else if (a === 'ok') { UI.openChList(); }
  else if (a === 'info') { UI.showDesc(Player.channel, Player.mode === 'archive' ? Player.archivePosition() : U.nowSec()); }
  else if (a === 'guide') { UI.audioNext(); }
  else if (a === 'left') { UI.seekKey(-1, false); }
  else if (a === 'right') { UI.seekKey(1, false); }
  else if (a === 'rw') { UI.seekKey(-1, true); }
  else if (a === 'ff') { UI.seekKey(1, true); }
  else if (a === 'green') { UI.openEpg(Player.channel, 'player'); }
  else if (a === 'red') { UI.favAsk(Player.channel); }
  else if (a === 'blue') { UI.saveHere(); }
  else if (a === 'pause') { UI.paused = true; Player.pause(); Resume.save(true); UI.showInfo(false); }
  else if (a === 'play') { UI.paused = false; Player.resume(); UI.showInfo(true); }
  else if (a === 'playpause') {
    UI.paused = !UI.paused;
    if (UI.paused) { Player.pause(); Resume.save(true); } else { Player.resume(); }
    UI.showInfo(!UI.paused);
  }
  else if (a === 'stop') { UI.leavePlayer(); }
};
