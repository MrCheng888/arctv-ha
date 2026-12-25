// Уведомления (1.0.9, ES5): строка с текстом из Home Assistant внизу экрана, поверх любого экрана.
// Приходят по каналу домофона (ответ /api/door/wait: notes, nid, nspeed) — только телевизорам с флажком
// «Уведомления» на странице сервера. Короткий текст виден 10 с; длинный: 1,5 с начало, затем медленная
// прокрутка влево до конца (скорость — символов в секунду, настройка сервера), 1 с конец. Несколько — по очереди.
// Показываем только пришедшее, пока приложение на экране (1.0.18, решено пользователем 23.12): уведомление
// раньше запуска или пробуждения (по часам сервера) — не показываем; пришедшее после — сразу, даже если оно
// первое в ответе сервера (в 1.0.13 первый ответ после пробуждения пропускался целиком — терялось).
// Пока открыта нижняя панель плеера, строка над ней.
// 1.0.19: короткое (помещается) — по центру рамки; цвет (n.color: red/yellow/green/blue) — цветная рамка и фон
// (класс c-<цвет>), без цвета — обычное, белая рамка (решено пользователем 23.12).
var Notify = {
  lastId: 0, shownFrom: Date.now(), q: [], cur: null, color: '', speed: 4, timers: [],
  MIN_MS: 10000, HEAD_MS: 1500, TAIL_MS: 1000, MAX_AGE_MS: 60000, GAP_MS: 400
};

Notify.el = function (id) { return document.getElementById(id); };

// Ответ сервера (из Door.poll)
Notify.feed = function (v) {
  var list = v.notes || [], i, n, nowSrv = +v.now || Date.now(),
    from = Notify.shownFrom + (nowSrv - Date.now()) - 500;   // момент запуска / пробуждения по часам сервера (с запасом 0,5 с)
  if (v.nspeed) { Notify.speed = +v.nspeed || 4; }
  if (typeof Main !== 'undefined' && Main.asleep) { return; }
  for (i = 0; i < list.length; i++) {
    n = list[i];
    if (n.id <= Notify.lastId) { continue; }
    Notify.lastId = n.id;
    if (n.at < from || nowSrv - n.at > Notify.MAX_AGE_MS) { continue; }   // пришло, пока приложения не было на экране
    Notify.q.push({ text: n.text, color: /^(red|yellow|green|blue)$/.test(n.color || '') ? n.color : '' });
  }
  if (!Notify.cur) { Notify.next(); }
};

// Уход в фон / сон: строку убрать, очередь очистить
Notify.reset = function () {
  Notify.q = [];
  Notify.stop();
};

// Снова на экране (пробуждение): показывать только то, что придёт с этого момента
Notify.woke = function () {
  Notify.q = [];
  Notify.shownFrom = Date.now();
};

Notify.clearTimers = function () {
  var i;
  for (i = 0; i < Notify.timers.length; i++) { clearTimeout(Notify.timers[i]); }
  Notify.timers = [];
};
Notify.later = function (f, ms) { Notify.timers.push(setTimeout(f, ms)); };

Notify.stop = function () {
  Notify.clearTimers();
  Notify.cur = null;
  var box = Notify.el('ntf');
  if (box) { box.style.display = 'none'; }
};

Notify.setX = function (el, px, ms) {
  var tr = ms ? '-webkit-transform ' + ms + 'ms linear' : 'none', tf = 'translateX(' + px + 'px)';
  el.style.webkitTransition = tr; el.style.transition = ms ? 'transform ' + ms + 'ms linear' : 'none';
  el.style.webkitTransform = tf; el.style.transform = tf;
};

Notify.next = function () {
  var box = Notify.el('ntf'), txt = Notify.el('ntf-text'), text, w, full, over, scrollMs, total;
  if (!box || !Notify.q.length) { Notify.cur = null; return; }
  if (typeof Main !== 'undefined' && Main.asleep) { Notify.q = []; Notify.cur = null; return; }
  text = Notify.q.shift();
  Notify.cur = text;
  Notify.color = text.color;
  text = text.text;
  Notify.clearTimers();
  txt.innerHTML = UI.esc(text);
  Notify.setX(txt, 0, 0);
  Notify.place();
  box.style.display = 'block';
  w = Notify.el('ntf-clip').offsetWidth;
  full = txt.offsetWidth;
  over = full - w;
  total = Notify.MIN_MS;
  if (over <= 0) { Notify.setX(txt, Math.floor(-over / 2), 0); }   // помещается — по центру (1.0.19)
  if (over > 0) {
    // скорость в символах: средняя ширина символа этого текста
    scrollMs = Math.round(over / (full / Math.max(1, text.length)) / Math.max(1, Notify.speed) * 1000);
    total = Math.max(Notify.MIN_MS, Notify.HEAD_MS + scrollMs + Notify.TAIL_MS);
    Notify.later(function () { Notify.setX(txt, -over, scrollMs); }, Notify.HEAD_MS);
  }
  Notify.later(function () {
    box.style.display = 'none';
    Notify.cur = null;
    Notify.later(Notify.next, Notify.GAP_MS);
  }, total);
};

// Над нижней панелью плеера, когда она открыта
Notify.place = function () {
  var box = Notify.el('ntf');
  if (!box) { return; }
  var ib = Notify.el('infobar');
  box.className = (ib && ib.style.display === 'block' ? 'up' : '') + (Notify.cur && Notify.color ? ' c-' + Notify.color : '');
};
