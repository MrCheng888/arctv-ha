// ArcTV — плагин для Lampa (@VERSION@): поиск с телефона и голосом; что идёт, пауза, перемотка, серии — в Home Assistant;
// окно звонка в дверь и строка сообщений поверх фильма.
// Ждёт команды от Home Assistant и сообщает ему состояние плеера. Кнопки пульта не трогает, кроме зелёной, красной и Return, пока на экране окно звонка.
// Ставится в Lampa: Настройки → Расширения → Добавить плагин → @BASE@/arctv/lampa.js
(function () {
  'use strict';
  if (window.arctv_lampa) return;
  window.arctv_lampa = '@VERSION@';
  var BASE = '@BASE@', lastId = '', lastState = '', fails = 0, poll = null, sent = '', sentPos = 0, sentAt = 0, busy = false, first = true;

  function get(path, timeout, done) {
    var x = new XMLHttpRequest(), end = false;
    function fin(r) { if (!end) { end = true; done(r); } }
    x.open('GET', BASE + path + (path.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now(), true);
    x.timeout = timeout;
    x.onload = function () {
      var r = null;
      if (x.status === 200) { try { r = JSON.parse(x.responseText); } catch (e) { r = null; } }
      fin(r);
    };
    x.onerror = x.ontimeout = x.onabort = function () { fin(null); };
    try { x.send(); } catch (e) { fin(null); }
    return x;
  }

  function ready() { return window.appready && window.Lampa && Lampa.Search && Lampa.Player && Lampa.Controller; }

  function answer(id, state) {
    lastId = id; lastState = state;
    get('/arctv/lampa/ack?id=' + encodeURIComponent(id) + '&s=' + state, 8000, function () {});
  }

  // ----- что идёт -----
  function num(v) { v = +v; return isFinite(v) && v > 0 ? v : 0; }
  function text(v) { return String(v || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200); }

  // На экране плеер с ошибкой (Lampa сама ставит эту отметку и снимает, если помогла запасная ссылка) — фильма нет
  function broken() { return !!document.querySelector('.player-video--error'); }
  function closePlayer() {
    Lampa.Player.close();
    if (Lampa.Player.opened()) Lampa.Player.close();   // первым закрылось окно сведений поверх фильма
  }
  // Ошибка не прошла за 4 с — выйти из плеера в меню. Место в фильме Lampa запоминает при закрытии
  var badAt = 0;
  function watch() {
    if (document.hidden || !ready() || !Lampa.Player.opened() || !broken()) { badAt = 0; return; }
    if (!badAt) { badAt = Date.now(); return; }
    if (Date.now() - badAt < 4000) return;
    badAt = 0;
    try { closePlayer(); Lampa.Noty.show('Видео остановилось с ошибкой, плеер закрыт'); } catch (e) { console.log('ArcTV', 'close', e); }
  }

  function info() {
    if (document.hidden) return { st: 'hidden' };
    if (!Lampa.Player.opened() || broken()) return { st: 'idle' };
    var d = (Lampa.Player.playdata && Lampa.Player.playdata()) || {}, v = null, card = d.card || d.movie || null, act, o = { st: 'playing' };
    try { v = Lampa.PlayerVideo.video(); } catch (e) { v = null; }
    if (!card) { try { act = Lampa.Activity.active(); card = act.card || act.movie || null; } catch (e) { card = null; } }
    card = card || {};
    try { if (v && v.paused) o.st = 'paused'; } catch (e) { /* плеер ещё готовится */ }
    try { o.dur = Math.round(num(v.duration)); o.pos = Math.round(num(v.currentTime)); } catch (e) { o.dur = o.pos = 0; }
    o.t = text(card.title || card.name || d.first_title || d.title);
    if (num(d.episode)) { o.e = num(d.episode); o.s = num(d.season); }
    try { o.next = Lampa.PlayerPlaylist.canNext() ? 1 : 0; o.prev = Lampa.PlayerPlaylist.position() > 0 ? 1 : 0; } catch (e) { o.next = o.prev = 0; }
    try {
      if (card.poster_path) o.img = Lampa.TMDB.image('t/p/w300' + card.poster_path);
      else if (card.img) o.img = card.img;
      if (o.img) o.img = String(o.img).split('?')[0];   // Lampa дописывает к адресу почту аккаунта — в HA ей не место
    } catch (e) { /* без картинки */ }
    return o;
  }

  // Сообщить, если что-то изменилось (место — если ушло дальше 3 с от ожидаемого)
  function report() {
    if (busy || !ready()) return;
    var o = info(), now = Date.now(), pos = o.pos || 0;
    var key = [o.st, o.t, o.s, o.e, o.dur, o.next, o.prev].join('|');
    var want = sentPos + (o.st === 'playing' ? (now - sentAt) / 1000 : 0);
    if (key === sent && Math.abs(pos - want) <= 3) return;
    busy = true;
    var x = new XMLHttpRequest(), end = false;
    function fin(ok) { if (end) return; end = true; busy = false; if (ok) { sent = key; sentPos = pos; sentAt = now; } }
    x.open('POST', BASE + '/arctv/lampa/state', true);
    x.timeout = 8000;
    x.setRequestHeader('Content-Type', 'text/plain');
    x.onload = function () { fin(x.status === 200); };
    x.onerror = x.ontimeout = x.onabort = function () { fin(false); };
    try { x.send(JSON.stringify(o)); } catch (e) { fin(false); }
  }

  // ----- управление -----
  function seek(sec) {
    var v = Lampa.PlayerVideo.video(), dur = num(v.duration);
    if (!dur) return 'no';
    sec = Math.max(0, Math.min(sec, dur - 3));
    if (v.paused) v.currentTime = sec; else Lampa.PlayerVideo.to(sec);   // на паузе — остаться на паузе
    return 'ok';
  }

  // ----- поверх экрана: звонок в дверь и сообщения -----
  // Размеры — в vh: у Lampa разный масштаб страницы. Вид — как в «Наталкином кинозале»
  var CSS = '#arctv-door,#arctv-ntf{font-family:Roboto,Arial,"Helvetica Neue",sans-serif;font-weight:400;letter-spacing:normal;text-align:left;color:#fff;-webkit-box-sizing:border-box;box-sizing:border-box;border:.185vh solid rgba(255,255,255,.35);background:rgba(8,10,14,.75);display:none;position:fixed}' +
    '#arctv-door{right:2.78vh;top:8.89vh;width:62.96vh;z-index:99990}' +
    '#arctv-door .h{height:5.93vh;padding:0 2.04vh;border-bottom:.185vh solid rgba(255,255,255,.2);white-space:nowrap;background:rgba(8,10,14,.85)}' +
    '#arctv-door svg{display:inline-block;vertical-align:top;width:2.96vh;height:2.96vh;margin:1.48vh 1.3vh 0 0}' +
    '#arctv-door .n{display:inline-block;vertical-align:top;font-size:3.15vh;line-height:5.93vh}' +
    '#arctv-door .a{float:right;font-size:2.78vh;line-height:5.93vh;color:#cfd4da}' +
    '#arctv-door .d{float:right;width:1.48vh;height:1.48vh;margin:2.22vh 1.3vh 0 0;border-radius:50%;background:#e0245e}' +
    '#arctv-door .c{position:relative;margin:1.3vh 1.3vh 0;height:33.89vh;background:#000;overflow:hidden}' +
    '#arctv-door img{position:absolute;left:0;top:0;width:100%;height:100%;visibility:hidden}' +
    '#arctv-door .w{position:absolute;left:0;right:0;top:14.8vh;text-align:center;font-size:2.59vh;color:#8a929c}' +
    '#arctv-door .s{margin:1.3vh 1.3vh 0;padding:.93vh 1.67vh;font-size:2.96vh;line-height:4.26vh;text-align:center;background:rgba(255,255,255,.12)}' +
    '#arctv-door .r{padding:1.3vh 2.04vh 1.67vh;font-size:2.59vh;line-height:4.44vh;color:#e8eaed;white-space:nowrap}' +
    '#arctv-door .r span{display:inline-block;width:13.89vh;vertical-align:middle}' +
    '#arctv-door i{display:inline-block;font-style:normal;min-width:6.11vh;padding:0 .93vh;margin-right:.93vh;border:.185vh solid rgba(255,255,255,.5);font-size:2.22vh;line-height:3.15vh;text-align:center;color:#fff;vertical-align:middle}' +
    '#arctv-door u{display:inline-block;width:2.04vh;height:2.04vh;border-radius:50%;margin-right:.74vh;vertical-align:middle;background:#43a047}#arctv-door u.x{background:#e53935}' +
    '#arctv-ntf{left:5.56vh;right:5.56vh;bottom:2.96vh;height:5.93vh;z-index:99991}' +
    '#arctv-ntf.up{bottom:26vh}' +
    '#arctv-ntf .c{position:absolute;left:2.22vh;right:2.22vh;top:0;bottom:0;overflow:hidden}' +
    '#arctv-ntf .t{position:absolute;left:0;top:0;white-space:nowrap;font-size:2.96vh;line-height:5.56vh}' +
    '#arctv-ntf.red,#arctv-ntf.yellow,#arctv-ntf.green,#arctv-ntf.blue{border-width:.28vh}' +
    '#arctv-ntf.red{border-color:#E24B4A;background:rgba(110,22,22,.85)}#arctv-ntf.yellow{border-color:#EFB027;background:rgba(100,68,8,.85)}' +
    '#arctv-ntf.green{border-color:#6CB33A;background:rgba(32,72,14,.85)}#arctv-ntf.blue{border-color:#3D8FE0;background:rgba(14,48,96,.85)}';
  var ui = null, bell = { on: false, at: 0, cur: 0, busy: false, cam: false }, notes = [], note = false;

  function layer() {
    if (ui) return ui;
    var st = document.createElement('style'), d = document.createElement('div'), n = document.createElement('div');
    st.textContent = CSS; document.head.appendChild(st);
    d.id = 'arctv-door'; d.innerHTML = '<div class="h"><svg viewBox="0 0 24 24"><path fill="#fff" d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11c0-3.1-1.6-5.6-4.5-6.3V4a1.5 1.5 0 0 0-3 0v.7C7.6 5.4 6 7.9 6 11v5l-2 2v1h16v-1z"/></svg><span class="n">Звонок в дверь</span><span class="a"></span><span class="d"></span></div>' +
      '<div class="c"><img><img><div class="w">Картинка с камеры…</div></div><div class="f"></div>';
    n.id = 'arctv-ntf'; n.innerHTML = '<div class="c"><div class="t"></div></div>';
    document.body.appendChild(d); document.body.appendChild(n);
    ui = { door: d, time: d.querySelector('.a'), dot: d.querySelector('.d'), wait: d.querySelector('.w'), cam: d.querySelector('.c'), img: d.querySelectorAll('img'), foot: d.querySelector('.f'), ntf: n, clip: n.querySelector('.c'), txt: n.querySelector('.t') };
    return ui;
  }

  // Звонок: окно поверх, фильм не трогаем — надо, поставят на паузу сами (решено пользователем 26.12)
  function door(v) {
    var u = layer(), t = new Date((v.at || 0) * 1000), again = v.on && v.at !== bell.at;
    if (v.on && v.at === bell.hidden) return;   // скрыли кнопкой Return — до следующего звонка
    if (!v.on) {
      u.door.style.display = 'none';
      bell.on = false; bell.local = ''; unconfirm(); colors(false);
      u.img[0].style.visibility = u.img[1].style.visibility = 'hidden'; u.wait.style.display = '';
      return;
    }
    bell.on = true; bell.at = v.at; bell.cam = v.cam;
    u.time.textContent = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2);
    u.cam.style.display = v.cam ? '' : 'none';
    if (again) { bell.local = ''; unconfirm(); }   // новый звонок — кнопки снова работают
    bell.st = v.st || ''; bell.open = !!v.open; bell.hangup = !!v.hangup;
    if (!canOpen()) unconfirm();
    foot();
    colors(true);
    u.door.style.display = 'block';
    frame();
  }

  // ----- кнопки окна звонка — как в кинозале (door.js): зелёная дважды — открыть дверь, красная — сбросить вызов,
  // Return — скрыть окно до следующего звонка. Дверь открывает Home Assistant и только пока идёт вызов.
  var BACK = { 10009: 1, 8: 1, 27: 1, 461: 1, 88: 1 }, RED = 403, GREEN = 404, eat = 0, eatAt = 0, asked = null;
  var STATUS = { open: 'Открываю дверь…', hangup: 'Вызов сброшен' };
  function canOpen() { return bell.open && !bell.local && bell.st !== 'open'; }
  function canHangup() { return bell.hangup && !bell.local && !bell.st; }
  function unconfirm() { clearTimeout(asked); asked = null; }

  function foot() {
    var u = layer(), st = bell.local || STATUS[bell.st] || '', ret = '<div><span><i>Return</i></span>скрыть окно</div>', h;
    u.dot.style.display = st ? 'none' : '';
    if (asked) {
      h = '<div class="s">Нажмите <u></u> ещё раз, чтобы открыть</div><div class="r">' + (canHangup() ? '<u class="x"></u>сбросить вызов &nbsp;&nbsp; ' : '') + '<i>Return</i>скрыть</div>';
    } else {
      h = (st ? '<div class="s">' + text(st) + '</div>' : '') + '<div class="r">' + (canOpen() ? '<div><span><u></u></span>открыть дверь</div>' : '') +
        (canHangup() ? '<div><span><u class="x"></u></span>сбросить вызов</div>' : '') + ret + '</div>';
    }
    u.foot.innerHTML = h;
  }

  // Цветные кнопки телевизор отдаёт приложению только по просьбе — просим на время звонка
  function colors(on) {
    try { ['ColorF0Red', 'ColorF1Green'].forEach(function (k) { tizen.tvinputdevice[on ? 'registerKey' : 'unregisterKey'](k); }); } catch (e) { /* не Tizen */ }
  }

  function press(cmd) {
    var x = new XMLHttpRequest(), at = bell.at, end = false;
    function fin(err) {
      if (end) return;
      end = true;
      if (at !== bell.at || !bell.on) return;
      bell.local = err ? 'Не получилось: ' + err : '';   // дальше состояние пришлёт Home Assistant
      foot();
      if (err) setTimeout(function () { if (at === bell.at && bell.on) { bell.local = ''; foot(); } }, 4000);
    }
    unconfirm();
    bell.local = cmd === 'open' ? 'Открываю дверь…' : 'Сбрасываю вызов…';
    foot();
    x.open('POST', BASE + '/arctv/lampa/door', true);
    x.timeout = 10000;
    x.onload = function () {
      var r = {};
      try { r = JSON.parse(x.responseText); } catch (e) { /* пустой ответ */ }
      if (x.status === 200) bell.st = cmd;
      fin(x.status === 200 ? '' : r.error || 'ответ ' + x.status);
    };
    x.onerror = x.ontimeout = function () { fin('нет связи с Home Assistant'); };
    x.send(JSON.stringify({ cmd: cmd, at: at }));
  }

  // true — окно забрало кнопку; остальные работают как обычно
  function button(c, held) {
    if (BACK[c]) { bell.hidden = bell.at; door({ on: false }); return true; }
    if (c === GREEN) {
      if (held || !canOpen()) return true;   // удержание — не второе нажатие
      if (asked) { press('open'); return true; }
      asked = setTimeout(function () { asked = null; if (bell.on) foot(); }, 5000);
      foot();
      return true;
    }
    if (c === RED) { if (!held && canHangup()) press('hangup'); return true; }
    if (asked) { unconfirm(); foot(); return true; }   // любая другая кнопка убирает «Нажмите ещё раз»
    return false;
  }

  function key(e) {
    if (e.type === 'keydown') guard = null;   // пульт в руках — дальше решает человек
    var c = e.keyCode, held = eat === c && Date.now() - eatAt < 700;
    if (e.type === 'keyup') { if (eat !== c) return; eat = 0; }
    else {
      if (!(held && !bell.on) && !(bell.on && button(c, held || !!e.repeat))) return;
      eat = c; eatAt = Date.now();
    }
    e.preventDefault(); e.stopImmediatePropagation();
  }
  window.addEventListener('keydown', key, true); window.addEventListener('keyup', key, true);
  window.addEventListener('mousedown', function () { guard = null; }, true);   // пульт-указка

  // Кадр грузится в скрытую картинку и показывается готовым — без мигания
  function frame() {
    if (!bell.on || !bell.cam || bell.busy) return;
    var u = layer(), next = u.img[1 - bell.cur], end = false;
    function done(ok) {
      if (end) return;
      end = true; bell.busy = false; clearTimeout(limit);
      if (ok && bell.on) { next.style.visibility = 'visible'; u.img[bell.cur].style.visibility = 'hidden'; bell.cur = 1 - bell.cur; u.wait.style.display = 'none'; }
      setTimeout(frame, 1000);
    }
    var limit = setTimeout(function () { done(false); }, 8000);
    bell.busy = true;
    next.onload = function () { done(true); };
    next.onerror = function () { done(false); };
    next.src = BASE + '/arctv/lampa/frame.jpg?t=' + Date.now();
  }

  function slide(el, px, ms) {
    el.style.webkitTransition = ms ? '-webkit-transform ' + ms + 'ms linear' : 'none'; el.style.transition = ms ? 'transform ' + ms + 'ms linear' : 'none';
    el.style.webkitTransform = el.style.transform = 'translateX(' + px + 'px)';
  }

  // Строка: короткая — 10 с по центру; длинная — прокрутка 4 символа в секунду; несколько — по очереди
  function showNote() {
    if (note || !notes.length) return;
    var u = layer(), n = notes.shift(), over, ms, panel = document.querySelector('.player-panel.panel--visible');
    note = true;
    u.ntf.className = (panel ? 'up ' : '') + n.color;
    u.txt.textContent = n.text;
    u.ntf.style.display = 'block';
    over = u.txt.offsetWidth - u.clip.offsetWidth;
    slide(u.txt, over < 0 ? Math.floor(-over / 2) : 0, 0);
    ms = over > 0 ? Math.round(over / (u.txt.offsetWidth / n.text.length) / 4 * 1000) : 0;
    if (ms) setTimeout(function () { slide(u.txt, -over, ms); }, 1500);
    setTimeout(function () { u.ntf.style.display = 'none'; note = false; setTimeout(showNote, 400); }, Math.max(10000, ms ? ms + 2500 : 0));
  }

  function command(r) {
    if (r.cmd === 'door') { door(r.v || {}); return 'ok'; }
    if (r.cmd === 'msg') { if (notes.length < 10) notes.push({ text: String(r.v.text), color: /^(red|yellow|green|blue)$/.test(r.v.color) ? r.v.color : '' }); showNote(); return 'ok'; }
    if (!Lampa.Player.opened()) return 'idle';
    var v = Lampa.PlayerVideo.video(), P = Lampa.PlayerPlaylist;
    if (r.cmd === 'pause') { if (!v.paused) Lampa.PlayerVideo.pause(); return 'ok'; }
    if (r.cmd === 'play') { if (v.paused) Lampa.PlayerVideo.play(); return 'ok'; }
    if (r.cmd === 'seek') return seek(num(r.v));
    if (r.cmd === 'seekby') return seek(num(v.currentTime) + (+r.v || 0));
    if (r.cmd === 'next') { if (!P.canNext()) return 'no'; P.next(); return 'ok'; }
    if (r.cmd === 'prev') { P.active(); if (P.position() <= 0) return 'no'; P.prev(); return 'ok'; }
    if (r.cmd === 'stop') {
      closePlayer();
      return 'ok';
    }
    return 'error';
  }

  // Поиск держим открытым (1.2.3). Lampa спала в фоне больше 6 часов — при пробуждении она обновляет все экраны и
  // закрывает поиск (29.12). Закрылся без нажатий на пульт — открыть снова.
  // Время считаем шагами по 0,5 с, а не часами: они и прыгают.
  // 1.2.4: при включении телевизора Lampa на миг уходит с экрана — не бросать; ушла дольше 10 с или телевизор уснул — бросить
  var guard = null;
  function searching() {
    var n = '';
    try { n = Lampa.Controller.enabled().name; } catch (e) { /* старая Lampa */ }
    return document.body.classList.contains('search--open') && n !== 'content' && n !== 'menu' && n !== 'head';
  }
  function hold(id, q) {
    var g = guard = { n: 0, lost: 0, again: 0, away: 0, at: Date.now() };
    var t = setInterval(function () {
      var now = Date.now(), slept = now - g.at > 60000 && (document.hidden || g.away);
      g.at = now;
      if (guard !== g || ++g.n > 90 || slept || g.away > 20 || Lampa.Player.opened()) { clearInterval(t); if (guard === g) guard = null; return; }
      if (document.hidden) { g.away++; g.lost = 0; return; }
      g.away = 0;
      if (searching()) { g.lost = 0; return; }
      if (++g.lost < 2) return;   // секунду нет — не мигание
      g.lost = 0;
      if (++g.again > 4) { guard = null; return; }
      try {
        if (document.body.classList.contains('search--open') && Lampa.Search.close) Lampa.Search.close();
        Lampa.Search.open({ input: q });
      } catch (e) { console.log('ArcTV', 'search again', e); }
      get('/arctv/lampa/ack?id=' + encodeURIComponent(id) + '&s=again' + Math.round(g.n / 2), 8000, function () {});
    }, 500);
  }

  function handle(r) {
    if (r.id === lastId) return answer(r.id, lastState);          // ответ не дошёл — повторить, второй раз не выполнять
    if (r.cmd) {
      var res;
      try { res = command(r); } catch (e) { res = 'error'; console.log('ArcTV', r.cmd, e); }
      answer(r.id, res);
      return setTimeout(report, 400);
    }
    if (Lampa.Player.opened() && !broken() && !r.force) return answer(r.id, 'busy');   // идёт фильм — спросит телефон
    lastId = r.id; lastState = 'opened'; guard = null;
    try { Lampa.Controller.toContent(); } catch (e) { /* закрывать нечего */ }
    setTimeout(function () {
      var state = 'opened';
      try { Lampa.Search.open({ input: r.q }); } catch (e) { state = 'error'; console.log('ArcTV', 'search', e); }
      answer(r.id, state);
      hold(r.id, r.q);
    }, 400);
  }

  function loop() {
    if (document.hidden || !ready()) return setTimeout(loop, 1000);
    poll = get('/arctv/lampa/poll?v=@VERSION@' + (first ? '&n=1' : ''), 40000, function (r) {
      poll = null;
      if (document.hidden) return setTimeout(loop, 1000);
      if (!r) { sent = ''; fails = Math.min(fails + 1, 6); return setTimeout(loop, fails * 5000); }   // HA мог перезапуститься — сообщить заново
      fails = 0; first = false;
      if (r.id && !document.hidden) handle(r);
      setTimeout(loop, r.id && !r.cmd ? 1500 : 100);
    });
  }

  document.addEventListener('visibilitychange', function () {
    sent = '';
    // Вышли из Lampa — плеер закрыть: в фоне связь с видео рвётся, и потом на экране ошибка (решено пользователем 26.12)
    if (document.hidden && ready() && Lampa.Player.opened()) { try { closePlayer(); } catch (e) { console.log('ArcTV', 'close', e); } }
    if (document.hidden && poll) { try { poll.abort(); } catch (e) { /* уже закрыт */ } }
    report();
  });
  setInterval(function () { watch(); report(); }, 1000);
  loop();
})();
