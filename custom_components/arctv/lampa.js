// ArcTV — плагин для Lampa (@VERSION@): поиск с телефона и голосом; что идёт, пауза, перемотка, серии — в Home Assistant;
// окно звонка в дверь (фильм на паузу, потом дальше) и строка сообщений поверх фильма.
// Ждёт команды от Home Assistant и сообщает ему состояние плеера. Кнопки пульта не трогает.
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

  function info() {
    if (document.hidden) return { st: 'hidden' };
    if (!Lampa.Player.opened()) return { st: 'idle' };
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
  var CSS = '#arctv-door{position:fixed;right:3vh;top:9vh;width:63vh;z-index:99990;background:rgba(8,10,14,.85);border:.2vh solid rgba(255,255,255,.35);color:#fff;font-family:inherit;display:none}' +
    '#arctv-door .h{height:6vh;line-height:6vh;padding:0 2vh;font-size:3.2vh;border-bottom:.2vh solid rgba(255,255,255,.2)}' +
    '#arctv-door .h b{float:right;font-weight:400;font-size:2.8vh;color:#cfd4da}' +
    '#arctv-door .c{position:relative;margin:1.3vh 1.3vh 0;height:34vh;background:#000;overflow:hidden}' +
    '#arctv-door .c img{position:absolute;left:0;top:0;width:100%;height:100%;visibility:hidden}' +
    '#arctv-door .s{padding:1.4vh 2vh;font-size:3vh;line-height:4vh;text-align:center}' +
    '#arctv-ntf{position:fixed;left:5.5vh;right:5.5vh;bottom:3vh;height:6vh;z-index:99991;background:rgba(8,10,14,.85);border:.2vh solid rgba(255,255,255,.35);color:#fff;display:none}' +
    '#arctv-ntf.up{bottom:26vh}' +
    '#arctv-ntf .c{position:absolute;left:2.2vh;right:2.2vh;top:0;bottom:0;overflow:hidden}' +
    '#arctv-ntf .t{position:absolute;left:0;top:0;white-space:nowrap;font-size:3vh;line-height:5.6vh}' +
    '#arctv-ntf.red{border-color:#E24B4A;background:rgba(110,22,22,.9)}#arctv-ntf.yellow{border-color:#EFB027;background:rgba(100,68,8,.9)}' +
    '#arctv-ntf.green{border-color:#6CB33A;background:rgba(32,72,14,.9)}#arctv-ntf.blue{border-color:#3D8FE0;background:rgba(14,48,96,.9)}';
  var ui = null, bell = { on: false, at: 0, paused: false, cur: 0, busy: false, cam: false }, notes = [], note = false;

  function layer() {
    if (ui) return ui;
    var st = document.createElement('style'), d = document.createElement('div'), n = document.createElement('div');
    st.textContent = CSS; document.head.appendChild(st);
    d.id = 'arctv-door'; d.innerHTML = '<div class="h"><b></b>Звонок в дверь</div><div class="c"><img><img></div><div class="s"></div>';
    n.id = 'arctv-ntf'; n.innerHTML = '<div class="c"><div class="t"></div></div>';
    document.body.appendChild(d); document.body.appendChild(n);
    ui = { door: d, time: d.querySelector('b'), cam: d.querySelector('.c'), img: d.querySelectorAll('img'), st: d.querySelector('.s'), ntf: n, clip: n.querySelector('.c'), txt: n.querySelector('.t') };
    return ui;
  }

  function video() { try { return Lampa.Player.opened() ? Lampa.PlayerVideo.video() : null; } catch (e) { return null; } }

  // Звонок: фильм на паузу; закончился — дальше, если паузу ставили мы и её с тех пор не снимали
  function door(v) {
    var u = layer(), p = video(), t = new Date((v.at || 0) * 1000), again = v.on && v.at !== bell.at;
    if (!v.on) {
      u.door.style.display = 'none';
      bell.on = false;
      if (bell.paused && p && p.paused) Lampa.PlayerVideo.play();
      bell.paused = false;
      u.img[0].style.visibility = u.img[1].style.visibility = 'hidden';
      return;
    }
    if (again && p && !p.paused) { Lampa.PlayerVideo.pause(); bell.paused = p; bell.t = Date.now(); }
    bell.on = true; bell.at = v.at; bell.cam = v.cam;
    u.time.textContent = t.getHours() + ':' + ('0' + t.getMinutes()).slice(-2);
    u.cam.style.display = v.cam ? '' : 'none';
    u.st.textContent = { open: 'Дверь открывается', answer: 'Ответили на домашней панели', hangup: 'Вызов завершён' }[v.st] || 'Кто-то пришёл';
    u.door.style.display = 'block';
    frame();
  }

  // Кадр грузится в скрытую картинку и показывается готовым — без мигания
  function frame() {
    if (!bell.on || !bell.cam || bell.busy) return;
    var u = layer(), next = u.img[1 - bell.cur], end = false;
    function done(ok) {
      if (end) return;
      end = true; bell.busy = false; clearTimeout(limit);
      if (ok && bell.on) { next.style.visibility = 'visible'; u.img[bell.cur].style.visibility = 'hidden'; bell.cur = 1 - bell.cur; }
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
      Lampa.Player.close();
      if (Lampa.Player.opened()) Lampa.Player.close();   // первым закрылось окно сведений поверх фильма
      return 'ok';
    }
    return 'error';
  }

  function handle(r) {
    if (r.id === lastId) return answer(r.id, lastState);          // ответ не дошёл — повторить, второй раз не выполнять
    if (r.cmd) {
      var res;
      try { res = command(r); } catch (e) { res = 'error'; console.log('ArcTV', r.cmd, e); }
      answer(r.id, res);
      return setTimeout(report, 400);
    }
    if (Lampa.Player.opened() && !r.force) return answer(r.id, 'busy');   // идёт фильм — спросит телефон
    lastId = r.id; lastState = 'opened';
    try { Lampa.Controller.toContent(); } catch (e) { /* закрывать нечего */ }
    setTimeout(function () {
      var state = 'opened';
      try { Lampa.Search.open({ input: r.q }); } catch (e) { state = 'error'; console.log('ArcTV', 'search', e); }
      answer(r.id, state);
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
    if (document.hidden && poll) { try { poll.abort(); } catch (e) { /* уже закрыт */ } }
    report();
  });
  // паузу после звонка сняли сами или включили другое — потом не трогать
  setInterval(function () { var p = bell.paused && video(); if (bell.paused && Date.now() - bell.t > 3000 && (p !== bell.paused || !p.paused)) bell.paused = false; report(); }, 1000);
  loop();
})();
