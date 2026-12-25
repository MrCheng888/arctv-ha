// Общие утилиты (ES5)
var U = {};

U.pad2 = function (n) { return (n < 10 ? '0' : '') + n; };

U.hhmm = function (sec) {
  var d = new Date(sec * 1000);
  return U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes());
};

U.dayhhmm = function (sec) {
  var d = new Date(sec * 1000);
  return U.pad2(d.getDate()) + '.' + U.pad2(d.getMonth() + 1) + ' ' + U.pad2(d.getHours()) + ':' + U.pad2(d.getMinutes());
};

// Точное время: часы телевизора плюс поправка по серверу (U.offset, мс).
// Сервер недоступен — поправка 0, то есть время телевизора.
U.offset = 0;
U.nowMs = function () { return Date.now() + U.offset; };
U.nowSec = function () { return Math.floor(U.nowMs() / 1000); };

U.decodeEntities = function (s) {
  return s.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, function (m, e) {
    switch (e) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
    }
    var code = e.charAt(1) === 'x' ? parseInt(e.substring(2), 16) : parseInt(e.substring(1), 10);
    return isNaN(code) ? m : String.fromCharCode(code);
  });
};

// GET-запрос. opts: {binary:bool, timeout:ms}. cb(err, data)
// Отпечаток текста (1.1.5): тот же расчёт на сервере (server.js plHash) — плейлист изменился или нет
U.hash = function (s) {
  var h = 5381, i, n = s.length;
  for (i = 0; i < n; i++) { h = (h * 33 + s.charCodeAt(i)) % 4294967296; }
  return h.toString(16);
};

U.get = function (url, opts, cb) {
  opts = opts || {};
  var done = false;
  var xhr = new XMLHttpRequest();
  function finish(err, data) { if (!done) { done = true; cb(err, data); } }
  try {
    xhr.open('GET', url, true);
    if (opts.binary) { xhr.responseType = 'arraybuffer'; }
    xhr.timeout = opts.timeout || 20000;
    xhr.onload = function () {
      if (xhr.status >= 200 && xhr.status < 300) {
        finish(null, opts.binary ? xhr.response : xhr.responseText);
      } else {
        finish('HTTP ' + xhr.status);
      }
    };
    xhr.onerror = function () { finish('Сеть недоступна'); };
    xhr.ontimeout = function () { finish('Таймаут'); };
    xhr.send();
  } catch (e) {
    finish(String(e));
  }
};

// POST текстом (text/plain — без лишнего предварительного запроса). cb(err, text)
U.post = function (url, body, opts, cb) {
  opts = opts || {};
  var done = false, xhr = new XMLHttpRequest();
  function finish(err, data) { if (!done) { done = true; cb(err, data); } }
  try {
    xhr.open('POST', url, true);
    xhr.setRequestHeader('Content-Type', 'text/plain;charset=UTF-8');
    xhr.timeout = opts.timeout || 10000;
    xhr.onload = function () {
      if (xhr.status >= 200 && xhr.status < 300) { finish(null, xhr.responseText); } else { finish('HTTP ' + xhr.status); }
    };
    xhr.onerror = function () { finish('Сеть недоступна'); };
    xhr.ontimeout = function () { finish('Таймаут'); };
    xhr.send(body || '');
  } catch (e) {
    finish(String(e));
  }
};

// Потоковый декодер UTF-8 (если нет TextDecoder). Хранит неполный хвост между кусками.
U.Utf8Stream = function () {
  this.td = null;
  if (typeof TextDecoder !== 'undefined') {
    try { this.td = new TextDecoder('utf-8'); } catch (e) { this.td = null; }
  }
  this.tail = [];
};
U.Utf8Stream.prototype.decode = function (bytes) {
  if (this.td) { return this.td.decode(bytes, { stream: true }); }
  var i, n, c, out = '', arr = bytes;
  if (this.tail.length) {
    var merged = new Uint8Array(this.tail.length + bytes.length);
    merged.set(this.tail, 0);
    merged.set(bytes, this.tail.length);
    arr = merged;
    this.tail = [];
  }
  n = arr.length;
  // отрезаем неполную последовательность в конце
  var cut = n, k = 0;
  while (k < 4 && cut - 1 - k >= 0) {
    c = arr[cut - 1 - k];
    if ((c & 0xC0) === 0x80) { k++; continue; }
    var need = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : c >= 0xC0 ? 2 : 1;
    if (need > k + 1) { cut = cut - 1 - k; }
    break;
  }
  for (i = cut; i < n; i++) { this.tail.push(arr[i]); }
  i = 0;
  while (i < cut) {
    c = arr[i++];
    if (c < 0x80) { out += String.fromCharCode(c); }
    else if (c < 0xE0) { out += String.fromCharCode(((c & 0x1F) << 6) | (arr[i++] & 0x3F)); }
    else if (c < 0xF0) { out += String.fromCharCode(((c & 0x0F) << 12) | ((arr[i++] & 0x3F) << 6) | (arr[i++] & 0x3F)); }
    else {
      var cp = ((c & 0x07) << 18) | ((arr[i++] & 0x3F) << 12) | ((arr[i++] & 0x3F) << 6) | (arr[i++] & 0x3F);
      cp -= 0x10000;
      out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
    }
  }
  return out;
};

U.store = {
  get: function (k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } },
  set: function (k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del: function (k) { try { window.localStorage.removeItem(k); } catch (e) {} },
  // для экрана «нужен сервер»: есть ли значение (file — только на Orsay, там своя память в файлах)
  has: function (k) { var v = null; try { v = window.localStorage.getItem(k); } catch (e) {} return { ls: !!v, file: null }; }
};
