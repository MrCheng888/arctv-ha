// ArcTV: поиск в Lampa с телефона и голосом — плагин для Lampa (@VERSION@).
// Ждёт запрос от Home Assistant и открывает обычный поиск Lampa с готовым текстом. Кнопки пульта не трогает.
// Ставится в Lampa: Настройки → Расширения → Добавить плагин → @BASE@/arctv/lampa.js
(function () {
  'use strict';
  if (window.arctv_lampa) return;
  window.arctv_lampa = '@VERSION@';
  var BASE = '@BASE@', lastId = '', lastState = '', fails = 0;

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
  }

  function ready() { return window.appready && window.Lampa && Lampa.Search && Lampa.Player && Lampa.Controller; }

  function answer(id, state) {
    lastId = id; lastState = state;
    get('/arctv/lampa/ack?id=' + encodeURIComponent(id) + '&s=' + state, 8000, function () {});
  }

  function handle(r) {
    if (r.id === lastId) return answer(r.id, lastState);          // ответ не дошёл — повторить, поиск второй раз не открывать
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
    get('/arctv/lampa/poll?v=@VERSION@', 40000, function (r) {
      if (!r) { fails = Math.min(fails + 1, 6); return setTimeout(loop, fails * 5000); }
      fails = 0;
      if (r.id && !document.hidden) handle(r);
      setTimeout(loop, r.id ? 1500 : 100);
    });
  }
  loop();
})();
