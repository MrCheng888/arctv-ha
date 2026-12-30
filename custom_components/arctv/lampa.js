// ArcTV — плагин для Lampa (@VERSION@): поиск с телефона и голосом; что идёт, пауза, перемотка, серии — в Home Assistant;
// окно звонка в дверь и строка сообщений поверх фильма; автовыбор TorrServer; без окон «купите Showy PRO».
// Ждёт команды от Home Assistant и сообщает ему состояние плеера. Кнопки пульта не трогает, кроме зелёной, красной и Return, пока на экране окно звонка.
// Ставится в Lampa: Настройки → Расширения → Добавить плагин → @BASE@/arctv/lampa.js
(function () {
  'use strict';
  if (window.arctv_lampa) return;
  window.arctv_lampa = '@VERSION@';
  var BASE = '@BASE@', lastId = '', lastState = '', fails = 0, poll = null, sent = '', sentPos = 0, sentAt = 0, busy = false, first = true;

  // ----- старые телевизоры (1.2.6, Гостиная 30.12) -----
  // Нет MutationObserver — Lampa ставит замену, которая ~30 раз в секунду сверяет всю страницу: процессор занят только ею.
  // Сверяем, лишь когда на странице что-то добавили или убрали, и тем реже, чем дольше длится одна сверка
  function easeObserver() {
    var M = window.MutationObserver, P = M && M.prototype, take, look, n = 0, seen = 0, el;
    function up() { n++; }
    if (!M || !M._period || !P || !P.takeRecords || !P.observe) return false;   // настоящий MutationObserver
    M._period = 200;
    document.addEventListener('DOMNodeInserted', up, true);
    document.addEventListener('DOMNodeRemoved', up, true);
    el = document.createElement('i'); document.body.appendChild(el); document.body.removeChild(el);
    seen = n;                                            // телевизор сообщает об изменениях
    take = P.takeRecords; look = P.observe;
    P.observe = function (t, c) { if (c && (c.attributes || c.attributeFilter || c.characterData)) this._arctvAll = true; return look.apply(this, arguments); };
    P.takeRecords = function () {
      var t = Date.now(), r;
      if (this._arctvNext && t < this._arctvNext && this._arctvNext - t < 5000) return [];   // часы могли прыгнуть
      if (seen && !this._arctvAll && this._arctvN === n) return [];
      this._arctvN = n;
      r = take.call(this);
      this._arctvNext = Date.now() + Math.min(3000, Math.max(0, Date.now() - t) * 4);
      return r;
    };
    return true;
  }
  var slow = false;
  try { slow = easeObserver(); } catch (e) { console.log('ArcTV', 'observer', e); }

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
    if (Date.now() - badAt < (tsOn() && tsPlay() && !ts.alive ? 15000 : 4000)) return;   // встал TorrServer — сначала решит автовыбор
    badAt = 0;
    try { closePlayer(); Lampa.Noty.show('Видео остановилось с ошибкой, плеер закрыт'); } catch (e) { console.log('ArcTV', 'close', e); }
  }

  // ----- автовыбор TorrServer (1.2.5, решено пользователем 29–30.12) -----
  // Ссылки — из настроек Lampa: основная и дополнительная; здесь только выбор между ними. Основной не ответил два раза
  // подряд, а дополнительный отвечает — переключить. Вернуться — когда основной поработал и фильм не идёт.
  // Фильм встал из-за своего сервера — закрыть плеер, вернуться к торрентам, попросить запустить снова: ссылки в списке
  // файлов собраны для прежнего сервера. Счёт — секундами-шагами, не часами: они прыгают. Выключатель — в настройках TorrServer
  var ts = { added: false, wait: 2, busy: false, bad: 0, good: 0, dead: 0, told: false, fast: true, pos: -1, stall: 0, alive: false };
  var TS_NAME = { one: 'Основной', two: 'Дополнительный' };

  function tsUrl(n) {
    var u = text(Lampa.Storage.get(n === 'two' ? 'torrserver_url_two' : 'torrserver_url', ''));
    return u ? String(Lampa.Utils.checkEmptyUrl(u)).replace(/\/+$/, '') : '';
  }
  function tsCur() { return Lampa.Storage.field('torrserver_use_link') === 'two' ? 'two' : 'one'; }
  function tsOther(n) { return n === 'two' ? 'one' : 'two'; }
  function tsOn() {
    var a, b;
    if (!ts.added || !Lampa.Storage.field('arctv_ts_auto')) return false;
    a = tsUrl('one'); b = tsUrl('two');
    return !!a && !!b && a !== b;
  }

  // С какого сервера идёт фильм; '' — не с них
  function tsPlay() {
    var d, u;
    if (!Lampa.Player.opened()) return '';
    d = (Lampa.Player.playdata && Lampa.Player.playdata()) || {};
    u = String(d.url || '');
    return u.indexOf(tsUrl('one') + '/') === 0 ? 'one' : u.indexOf(tsUrl('two') + '/') === 0 ? 'two' : '';
  }

  function tsAlive(url, done) {
    var end = false, x, limit;
    function fin(ok) { if (end) return; end = true; clearTimeout(limit); done(ok); }
    function ask(method, path, body, no) {
      x = new XMLHttpRequest();
      x.onload = function () { if (x.status === 200 || x.status === 401 || x.status === 403) fin(true); else no(); };
      x.onerror = x.onabort = no;
      try { x.open(method, url + path, true); x.send(body); } catch (e) { no(); }
    }
    limit = setTimeout(function () { fin(false); try { x.abort(); } catch (e) { /* уже закрыт */ } }, 4000);   // свой срок: старые телевизоры не знают timeout
    ask('GET', '/echo?t=' + Date.now(), null, function () {
      if (!end) ask('POST', '/settings', '{"action":"get"}', function () { fin(false); });   // этим же запросом сервер проверяет сама Lampa
    });
  }

  function tsModal() { return !!document.querySelector('.modal'); }
  // Закрыть окно торрента (набор буфера, список файлов, загрузку) — как кнопкой «Назад»
  function tsLeave(n) {
    var c = '';
    try {
      c = Lampa.Controller.enabled().name;
      if (c !== 'loading' && !(c === 'modal' && tsModal())) return;
      Lampa.Controller.back();
      if ((n || 0) < 2) setTimeout(function () { tsLeave((n || 0) + 1); }, 400);
    } catch (e) { console.log('ArcTV', 'torrserver back', e); }
  }
  function tsSay(t, color) { notes.push({ text: t, color: color || '' }); showNote(); }
  function tsSet(n) { ts.bad = ts.good = 0; Lampa.Storage.set('torrserver_use_link', n); }

  function tsDecide(ok) {
    var c = tsCur(), p = tsPlay(), o;
    ts.wait = 30;
    if (!ok.one && !ok.two) {
      ts.good = 0;
      if (++ts.dead < 3) { ts.wait = 5; return; }
      if (!ts.told) { ts.told = true; tsSay('Не отвечают оба TorrServer: основной и дополнительный', 'red'); }
      return;
    }
    ts.dead = 0; ts.told = false;
    if (Lampa.Player.opened()) {
      ts.good = 0;
      if (!p) return;                                   // фильм не с TorrServer — не мешать
      ts.alive = ok[p];
      if (ok[p]) { ts.bad = 0; if (stalled()) ts.wait = 5; return; }
      if (++ts.bad < 2) { ts.wait = 2; return; }
      if (!stalled()) { ts.wait = 3; return; }          // ещё идёт из запаса — не прерывать
      o = tsOther(p);
      tsSet(o);
      try { closePlayer(); } catch (e) { console.log('ArcTV', 'close', e); }
      setTimeout(function () { tsLeave(); }, 500);
      tsSay(TS_NAME[p] + ' TorrServer остановился, включён ' + TS_NAME[o].toLowerCase() + '. Запустите торрент снова', 'yellow');
      return;
    }
    if (!ok[c]) {
      if (++ts.bad < 2) { ts.wait = 2; return; }
      o = tsOther(c);
      tsSet(o);
      if (tsModal()) { tsLeave(); tsSay(TS_NAME[c] + ' TorrServer не отвечает, включён ' + TS_NAME[o].toLowerCase() + '. Откройте торрент снова', 'yellow'); }
      else tsSay(TS_NAME[c] + ' TorrServer не отвечает, включён ' + TS_NAME[o].toLowerCase());
      ts.fast = false;
      return;
    }
    ts.bad = 0;
    if (c === 'two') {
      ts.good = ok.one ? ts.good + 1 : 0;
      if (ok.one && (ts.fast || ts.good >= 3) && !tsModal()) { tsSet('one'); tsSay('Основной TorrServer снова работает'); }   // окно торрента открыто — позже
    }
    ts.fast = false;
  }

  function stalled() { return broken() || ts.stall >= 6; }
  function tsCheck() {
    var ok = {}, left = 2;
    ts.busy = true;
    ['one', 'two'].forEach(function (n) {
      tsAlive(tsUrl(n), function (r) {
        ok[n] = r;
        if (--left) return;
        ts.busy = false;
        if (document.hidden || !tsOn()) { ts.wait = 2; return; }
        try { tsDecide(ok); } catch (e) { ts.wait = 30; console.log('ArcTV', 'torrserver', e); }
      });
    });
  }

  function tsInit() {
    ts.added = true;
    try {
      Lampa.SettingsApi.addParam({
        component: 'server', param: { name: 'arctv_ts_auto', type: 'trigger', 'default': true },
        field: { name: 'Автовыбор TorrServer', description: 'Основная ссылка не отвечает — включить дополнительную, потом вернуться' }
      });
      Lampa.Storage.listener.follow('change', function (e) { if (/^(torrserver_url|torrserver_url_two|arctv_ts_auto)$/.test(e.name)) { ts.bad = ts.good = ts.dead = 0; ts.told = false; ts.wait = 1; } });
      Lampa.Listener.follow('activity', function (e) { if (e.type === 'start' && e.component === 'torrents') ts.wait = 0; });   // перед просмотром
    } catch (e) { ts.added = false; ts.off = true; console.log('ArcTV', 'torrserver init', e); }
  }

  // Раз в секунду: стоит ли картинка и не пора ли проверить
  function tsTick() {
    var v, now, was;
    if (document.hidden || !ready() || ts.off) return;
    if (!ts.added) tsInit();
    if (!tsOn()) return;
    was = stalled();
    if (!broken()) ts.alive = ts.stall ? ts.alive : false;
    if (tsPlay()) {
      try { v = Lampa.PlayerVideo.video(); now = num(v.currentTime); } catch (e) { v = null; now = 0; }
      if ((v && v.paused && !broken() && now) || Math.abs(now - ts.pos) > 0.05) ts.stall = 0; else ts.stall++;
      ts.pos = now;
    } else { ts.stall = 0; ts.pos = -1; }
    if (stalled() && !was) ts.wait = 0;
    if (ts.busy) return;
    if (ts.wait > 0) { ts.wait--; return; }
    tsCheck();
  }

  // ----- предложения купить Showy PRO (1.2.5, решено пользователем 30.12) -----
  // Тексты и цвета каждый раз другие. Окно узнаём по кнопкам со сроками, рамку в списке — по значку «SHOWY PRO».
  // Только прячем рекламу: платное не открывается. Выключатель — Настройки → Остальное
  var ads = { added: false, tries: 0, err: 0 };
  function tag(el) { return text(el.textContent).toLowerCase(); }

  function adWindow() {
    var b = document.querySelectorAll('.selector,.modal__button,.simple-button'), i, t, n = 0, el = null, seen = {};
    for (i = 0; i < b.length; i++) {
      t = b[i].textContent.length < 60 ? tag(b[i]) : '';
      t = /^(подключить|вернуть|продлить|купить|оформить)?\s*(pro)?\s*на 6 месяцев$/.test(t) ? 'half' : /^(подключить|вернуть|продлить|купить|оформить)?\s*(pro)?\s*на (1 )?год$/.test(t) ? 'year' : t === 'другие сроки' ? 'more' : '';
      if (t && !seen[t]) { seen[t] = 1; n++; el = b[i]; }
    }
    if (n < 2) return null;
    while (el.parentNode && el.parentNode !== document.body && !/(^| )modal( |$)/.test(el.className)) el = el.parentNode;
    return /pro|showy/i.test(el.textContent) ? el : null;
  }

  function adClose(el) {
    var n = '';
    el.style.opacity = '0';                              // не мелькать
    if (++ads.tries < 4) {
      try { n = Lampa.Controller.enabled().name; Lampa.Controller.back(); } catch (e) { console.log('ArcTV', 'showy', n, e); }
      return;
    }
    if (/(^| )modal( |$)/.test(el.className)) { ads.tries = 0; Lampa.Modal.close(); Lampa.Controller.toggle('content'); }   // «Назад» окно не закрывает
    else if (ads.tries === 4) { el.style.opacity = ''; }  // чужое окно без «Назад» — вернуть как было
  }

  function adFrames() {
    var low = 'abcdefghijklmnopqrstuvwxyz', r, i, el, up, sel, list = [], hid = false, inner, k;
    r = document.evaluate("//*[text()[normalize-space(translate(.,'" + low.toUpperCase() + "','" + low + "'))='showy pro']]", document.body, null, 7, null);
    for (i = 0; i < r.snapshotLength; i++) list.push(r.snapshotItem(i));
    for (i = 0; i < list.length; i++) {
      el = list[i];
      if (el.offsetParent === null || adIn(el, '.modal') || adIn(el, '.settings') || adIn(el, '.menu') || adIn(el, '.extensions')) continue;
      // вверх до рамки: пока в родителе нет ничего выбираемого кроме неё самой
      while ((up = el.parentNode) && up !== document.body && !/(^| )(scroll__body|activity)( |$)/.test(up.className)) {
        sel = up.querySelectorAll('.selector'); inner = 0;
        for (k = 0; k < sel.length; k++) if (el.contains(sel[k]) || sel[k] === el) inner++;
        if (sel.length > inner || up.textContent.length > 600 || (/(^| )selector( |$)/.test(el.className))) break;
        el = up;
      }
      if (el.textContent.length > 600) continue;
      el.style.display = 'none'; el.classList.remove('selector'); el.classList.add('hide');
      sel = el.querySelectorAll('.selector');
      for (k = 0; k < sel.length; k++) sel[k].classList.remove('selector');
      hid = true;
    }
    if (hid && Lampa.Controller.enabled().name === 'content') Lampa.Controller.toggle('content');   // пульт — на то, что осталось
  }
  function adIn(el, s) { while (el && el.nodeType === 1) { if ((' ' + el.className + ' ').indexOf(' ' + s.slice(1) + ' ') >= 0) return true; el = el.parentNode; } return false; }

  function adTick() {
    var el;
    if (document.hidden || !ready() || ads.off) return;
    if (!ads.added) {
      ads.added = true;
      try { Lampa.SettingsApi.addParam({ component: 'more', param: { name: 'arctv_showy_ads', type: 'trigger', 'default': true }, field: { name: 'Скрывать предложения Showy PRO', description: 'Окно и рамка с предложением купить PRO' } }); }
      catch (e) { ads.off = true; return; }
    }
    if (Lampa.Player.opened() || !Lampa.Storage.field('arctv_showy_ads')) return;
    el = adWindow();
    if (el) adClose(el); else ads.tries = 0;
    adFrames();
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
    ts.fast = true; ts.wait = 2; ts.bad = ts.good = ts.dead = 0;   // проснулись — выбрать сервер сразу
    // Вышли из Lampa — плеер закрыть: в фоне связь с видео рвётся, и потом на экране ошибка (решено пользователем 26.12)
    if (document.hidden && ready() && Lampa.Player.opened()) { try { closePlayer(); } catch (e) { console.log('ArcTV', 'close', e); } }
    if (document.hidden && poll) { try { poll.abort(); } catch (e) { /* уже закрыт */ } }
    report();
  });
  setInterval(function () { try { tsTick(); } catch (e) { console.log('ArcTV', 'torrserver', e); } watch(); report(); }, 1000);
  setInterval(function () { try { adTick(); ads.err = 0; } catch (e) { console.log('ArcTV', 'showy', e); if (++ads.err > 5) ads.off = true; } }, slow ? 1500 : 300);   // не получается — выключить только это
  loop();
})();
