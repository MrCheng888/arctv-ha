// ArcTV — плагин для Lampa (@VERSION@): поиск с телефона и голосом; что идёт, пауза, перемотка, серии — в Home Assistant.
// Ждёт команды от Home Assistant и сообщает ему состояние плеера. Кнопки пульта не трогает.
// Ставится в Lampa: Настройки → Расширения → Добавить плагин → @BASE@/arctv/lampa.js
(function () {
  'use strict';
  if (window.arctv_lampa) return;
  window.arctv_lampa = '@VERSION@';
  var BASE = '@BASE@', lastId = '', lastState = '', fails = 0, poll = null, sent = '', sentPos = 0, sentAt = 0, busy = false;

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

  function command(r) {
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
    poll = get('/arctv/lampa/poll?v=@VERSION@', 40000, function (r) {
      poll = null;
      if (document.hidden) return setTimeout(loop, 1000);
      if (!r) { sent = ''; fails = Math.min(fails + 1, 6); return setTimeout(loop, fails * 5000); }   // HA мог перезапуститься — сообщить заново
      fails = 0;
      if (r.id && !document.hidden) handle(r);
      setTimeout(loop, r.id && !r.cmd ? 1500 : 100);
    });
  }

  document.addEventListener('visibilitychange', function () {
    sent = '';
    if (document.hidden && poll) { try { poll.abort(); } catch (e) { /* уже закрыт */ } }
    report();
  });
  setInterval(report, 1000);
  loop();
})();
