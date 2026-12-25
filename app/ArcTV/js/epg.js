// Программа передач XMLTV: потоковый разбор порциями, хранится только нужное окно времени (ES5)
var EPG = {
  data: {},     // tvgId -> [{s,e,t}] отсортировано по началу
  loaded: false,
  loading: false,
  progress: 0,  // 0..100 при загрузке
  shift: 0,     // сдвиг времени программы, секунд (EPG_SHIFT_MIN)
  gotAt: 0,    // когда программа получена (Date.now())
  gen: 0        // поколение: при смене плейлиста загрузка прежнего бросается (EPG.reset)
};

// Другой плейлист: программа прежнего не нужна; если она ещё загружается — результат выбросим
EPG.reset = function () {
  EPG.gen++;
  EPG.data = {};
  EPG.loaded = false;
  EPG.loading = false;
  EPG.progress = 0;
  EPG.gotAt = 0;
};

EPG.setShift = function () { EPG.shift = Math.round((+CONFIG.EPG_SHIFT_MIN || 0) * 60); };

// "20261028190000 +0200" -> секунды Unix
EPG.parseTime = function (str) {
  var m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+\-]\d{4})?/.exec(str || '');
  if (!m) { return 0; }
  var t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0) / 1000;
  if (m[7]) {
    var sign = m[7].charAt(0) === '-' ? -1 : 1;
    var off = parseInt(m[7].substring(1, 3), 10) * 3600 + parseInt(m[7].substring(3, 5), 10) * 60;
    t -= sign * off;
  }
  return t;
};

var EPG_RE_CH = /channel="([^"]*)"/;
var EPG_RE_START = /start="([^"]*)"/;
var EPG_RE_STOP = /stop="([^"]*)"/;
var EPG_RE_TITLE = /<title[^>]*>([\s\S]*?)<\/title>/;

// Обрабатывает накопленный текст, возвращает необработанный хвост.
// ctx.ids[tvgId] = начало окна (секунды) для этого канала
EPG.consume = function (buf, ctx) {
  var pos = 0, i, j, gt, head, ch, from, s, e, tm, title, block;
  for (;;) {
    i = buf.indexOf('<programme', pos);
    if (i < 0) { return buf.length - pos > 20 ? buf.substring(buf.length - 20) : buf.substring(pos); }
    j = buf.indexOf('</programme>', i);
    if (j < 0) { return buf.substring(i); }
    pos = j + 12;

    gt = buf.indexOf('>', i);
    head = buf.substring(i, gt);
    ch = EPG_RE_CH.exec(head);
    if (!ch) { continue; }
    ch = ch[1].indexOf('&') >= 0 ? U.decodeEntities(ch[1]) : ch[1];
    from = ctx.ids[ch];
    if (from === undefined) { continue; }
    s = EPG_RE_START.exec(head);
    e = EPG_RE_STOP.exec(head);
    if (!s || !e) { continue; }
    s = EPG.parseTime(s[1]) + EPG.shift;
    e = EPG.parseTime(e[1]) + EPG.shift;
    if (!s || !e || e < from || s > ctx.to) { continue; }
    block = buf.substring(gt, j);
    tm = EPG_RE_TITLE.exec(block);
    title = tm ? U.decodeEntities(tm[1].replace(/<!\[CDATA\[|\]\]>/g, '')) : '';
    if (!ctx.data[ch]) { ctx.data[ch] = []; }
    ctx.data[ch].push({ s: s, e: e, t: title });
  }
};

// Загружает программу. channels — список каналов плейлиста. cb(err)
// Для каналов с архивом хранится прошлое на глубину архива (tvg-rec дней),
// для остальных — EPG_PAST_HOURS. Разбор идёт порциями, экран не замирает.
EPG.load = function (url, channels, cb, merge) {
  if (EPG.loading) { return; }
  EPG.loading = true;
  EPG.progress = 0;
  EPG.setShift();
  var gen = EPG.gen;
  var now = U.nowSec();
  var baseFrom = now - (CONFIG.EPG_PAST_HOURS || 24) * 3600;
  var ctx = { ids: {}, data: {}, to: now + (CONFIG.EPG_FUTURE_HOURS || 24) * 3600 };
  var i, anyId = false, id, from;
  for (i = 0; i < channels.length; i++) {
    id = channels[i].tvgId;
    if (!id) { continue; }
    from = channels[i].rec > 0 ? Math.min(baseFrom, now - channels[i].rec * 86400) : baseFrom;
    if (ctx.ids[id] === undefined || from < ctx.ids[id]) { ctx.ids[id] = from; }
    anyId = true;
  }
  if (!anyId) { EPG.loading = false; cb('Нет tvg-id'); return; }

  function fail(ex) {
    if (gen !== EPG.gen) { return; }
    EPG.loading = false;
    cb(String(ex && ex.message ? ex.message : ex));
  }

  U.get(url, { binary: true, timeout: CONFIG.EPG_TIMEOUT_MS }, function (err, buf) {
    if (gen !== EPG.gen) { return; }                 // плейлист сменился — эта программа уже не нужна
    if (err) { EPG.loading = false; cb(err); return; }
    var bytes, dec, rest = '', pos = 0, inf = null, STEP;
    try {
      bytes = new Uint8Array(buf);
      dec = new U.Utf8Stream();
      if (bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
        inf = new pako.Inflate({ chunkSize: 65536 });
        inf.onData = function (chunk) { rest = EPG.consume(rest + dec.decode(chunk), ctx); };
        STEP = 32768;      // сжатые данные: ~300 КБ текста за порцию
      } else {
        STEP = 262144;
      }
    } catch (ex0) { fail(ex0); return; }

    function step() {
      if (gen !== EPG.gen) { return; }
      // пока плеер подключается к потоку, разбор программы ждёт, чтобы не отнимать процессор
      if (typeof Player !== 'undefined' && Player.connecting() && Date.now() - Player.t0 < 10000) {
        setTimeout(step, 150);
        return;
      }
      try {
        var end = Math.min(pos + STEP, bytes.length);
        if (inf) {
          inf.push(bytes.subarray(pos, end), end >= bytes.length);
          if (inf.err) { throw new Error('gzip: ' + (inf.msg || inf.err)); }
        } else {
          rest = EPG.consume(rest + dec.decode(bytes.subarray(pos, end)), ctx);
        }
        pos = end;
        EPG.progress = Math.floor(pos * 100 / bytes.length);
        if (pos < bytes.length) { setTimeout(step, 0); return; }
        bytes = null; buf = null;
        var k;
        for (k in ctx.data) {
          if (ctx.data.hasOwnProperty(k)) { ctx.data[k] = EPG.fix(ctx.data[k]); }
        }
        EPG.commit(ctx.data, merge);
        EPG.loaded = true;
        EPG.loading = false;
        if (!merge) { EPG.gotAt = Date.now(); }
        cb(null);
      } catch (ex) { fail(ex); }
    }
    step();
  });
};

// ----- программа с домашнего сервера -----
// Текст: строка на канал «tvg-id<TAB>[[начало,конец,"название"],...]», уже отобранный сервером.
// part: 'now' (от 4 часов назад, быстро) или 'full' (вся глубина архива).
// Строки разбираются порциями, экран не замирает. cb(err)
EPG.loadServer = function (part, cb, set) {
  if (EPG.loading) { cb('Загрузка уже идёт'); return; }
  EPG.loading = true;
  EPG.progress = 0;
  EPG.setShift();
  var gen = EPG.gen;
  // set: 'main' — основные и закрытые группы, 'ext' — расширенные (догружаются к уже загруженной)
  U.get(Srv.url + '/api/epg' + Srv.q() + '&set=' + (set || 'main') + (part === 'now' ? '&part=now' : ''), { timeout: CONFIG.EPG_TIMEOUT_MS || 60000 }, function (err, text) {
    if (gen !== EPG.gen) { return; }
    if (err) { EPG.loading = false; cb(err); return; }
    var data = {}, pos = 0, len = text.length, shift = EPG.shift;
    function step() {
      if (gen !== EPG.gen) { return; }
      if (typeof Player !== 'undefined' && Player.connecting() && Date.now() - Player.t0 < 10000) { setTimeout(step, 150); return; }
      try {
        var stop = Math.min(len, pos + 200000), nl, tab, arr, k;
        while (pos < len) {
          nl = text.indexOf('\n', pos);
          if (nl < 0) { nl = len; }
          if (nl > stop && pos < stop) { stop = nl; }
          tab = text.indexOf('\t', pos);
          if (tab > pos && tab < nl) {
            arr = JSON.parse(text.substring(tab + 1, nl));
            for (k = 0; k < arr.length; k++) { arr[k] = { s: arr[k][0] + shift, e: arr[k][1] + shift, t: arr[k][2] }; }
            data[text.substring(pos, tab)] = EPG.fix(arr);
          }
          pos = nl + 1;
          if (pos >= stop) { break; }
        }
        EPG.progress = len ? Math.floor(Math.min(pos, len) * 100 / len) : 100;
        if (pos < len) { setTimeout(step, 0); return; }
        text = null;
        EPG.commit(data, set === 'ext');
        EPG.loaded = true;
        EPG.loading = false;
        if (set !== 'ext') { EPG.part = part; EPG.gotAt = Date.now(); }
        cb(null);
      } catch (ex) {
        if (gen !== EPG.gen) { return; }
        EPG.loading = false;
        cb(String(ex && ex.message ? ex.message : ex));
      }
    }
    step();
  });
};

// Новая программа: merge — добавить к загруженной (расширенные группы); иначе заменить, но программу
// расширенных групп, если режим включён, сохранить (её грузят отдельно)
EPG.commit = function (data, merge) {
  var k, keep = !merge && typeof UI !== 'undefined' && UI.extMode ? Main.extIds() : null;
  if (merge) {
    for (k in data) { if (data.hasOwnProperty(k)) { EPG.data[k] = data[k]; } }
    return;
  }
  if (keep) {
    for (k in keep) { if (keep.hasOwnProperty(k) && EPG.data[k] && !data[k]) { data[k] = EPG.data[k]; } }
  }
  EPG.data = data;
};

// Выбросить программу каналов ids ({tvgId: true}) — расширенный режим выключили
EPG.drop = function (ids) {
  var k;
  for (k in ids) { if (ids.hasOwnProperty(k)) { delete EPG.data[k]; } }
};

// Сдвиг программы изменили в Tools: двигаем уже загруженную программу на разницу
EPG.reshift = function () {
  var old = EPG.shift, k, arr, i, d;
  EPG.setShift();
  d = EPG.shift - old;
  if (!d) { return; }
  for (k in EPG.data) {
    if (!EPG.data.hasOwnProperty(k)) { continue; }
    arr = EPG.data[k];
    for (i = 0; i < arr.length; i++) { arr[i].s += d; arr[i].e += d; }
  }
};

// Порядок и ошибки провайдера (0.8.16): по началу; передача длится не дальше начала следующей; конец раньше начала
// (HGTV HD: начало 19.11 05:30, конец 18.11 06:00) — тоже до начала следующей; пустые выбрасываются.
// Без этого двоичный поиск ниже на такой передаче уходил мимо текущей — на плитке не было передачи и полоски.
EPG.fix = function (arr) {
  var i, p, n, out = [];
  arr.sort(function (a, b) { return a.s - b.s; });
  for (i = 0; i < arr.length; i++) {
    p = arr[i]; n = arr[i + 1];
    if (n && n.s > p.s && (p.e > n.s || p.e <= p.s)) { p.e = n.s; }
    if (p.e > p.s) { out.push(p); }
  }
  return out;
};

// Передача, идущая в момент t (секунды), или null. Двоичный поиск.
EPG.at = function (tvgId, t) {
  var arr = EPG.data[tvgId], lo = 0, hi, mid;
  if (!arr || !arr.length) { return null; }
  hi = arr.length - 1;
  while (lo <= hi) {
    mid = (lo + hi) >> 1;
    if (arr[mid].e <= t) { lo = mid + 1; }
    else if (arr[mid].s > t) { hi = mid - 1; }
    else { return arr[mid]; }
  }
  return null;
};

// Список передач канала
EPG.list = function (tvgId) { return EPG.data[tvgId] || []; };

// Следующая передача после той, что идёт в момент t
EPG.next = function (tvgId, t) {
  var arr = EPG.data[tvgId], cur = EPG.at(tvgId, t), from = cur ? cur.e : t, lo = 0, hi, mid;
  if (!arr || !arr.length) { return null; }
  hi = arr.length;
  while (lo < hi) { mid = (lo + hi) >> 1; if (arr[mid].s < from) { lo = mid + 1; } else { hi = mid; } }
  return arr[lo] || null;
};
