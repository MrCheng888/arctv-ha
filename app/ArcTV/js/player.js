// Плеер: Samsung AVPlay на телевизоре, <video> в браузере (ES5)
var Player = {
  mode: 'stop',      // stop | live | archive
  channel: null,
  archStart: 0,      // начало текущего воспроизведения архива, секунды Unix (broadcast time)
  playedAt: 0,       // Date.now() в момент старта
  curMs: 0,          // позиция от AVPlay (мс), если есть
  onError: null,
  onState: null,
  useAvplay: false,
  video: null,
  sid: 0,            // номер текущего подключения: ответы от старых подключений игнорируются
  pending: null,     // таймер отложенного подключения (быстрое листание каналов)
  t0: 0,             // момент начала подключения
  startMs: 0,        // сколько заняло подключение до первой картинки (мс), 0 — ещё подключается
  startedAt: 0,      // Date.now() в момент первой картинки
  res: '',           // разрешение потока, например 1920x1080
  retries: 0,        // повторные попытки после ошибки (обрыв, сеть ещё не поднялась после включения)
  retryTimer: null,
  retrying: false,
  buffering: false,  // поток подгружается во время просмотра
  bufAt: 0,
  audioN: -1,        // сколько звуковых дорожек (-1 — ещё не узнавали)
  paused: false,     // пауза кнопкой (сторож не считает это зависанием)
  progAt: 0,         // когда позиция потока последний раз сдвинулась (сторож, 0.8.12)
  progMs: -1,
  // 1.1.5: Tizen (AVPlay) начинает архив ровно с запрошенного места, но его позиция сразу показывает ~+35 с
  // (три сегмента HLS; бывает 31–36). В 1.1.4 я принял это за сдвиг картинки и просил архив раньше — Спальня
  // начинала на ~35 с раньше Кухни (проверено по картинке 24.12, ICTV HD). Теперь: просим ровно, а первое показание
  // плеера после старта считаем нулём (offMs, заново на каждом открытии).
  offMs: 0,
  offSid: -1
};

// Нулевая точка позиции AVPlay в архиве: первое показание минус прошедшее с первой картинки (меньше 3 с — не сдвиг)
Player._setOff = function (sid, ms) {
  if (!Player.useAvplay || Player.mode !== 'archive' || Player.offSid === sid || !(ms > 0)) { return; }
  Player.offSid = sid;
  var since = Player.startMs && Player.startedAt ? Math.max(0, Date.now() - Player.startedAt) : 0, o = ms - since;
  Player.offMs = o >= 3000 && o <= 120000 ? o : 0;
};

// Сторож потока (0.8.12). Картинка зависала при долгом просмотре одного канала: поток у провайдера
// вставал без ошибки (позиция не двигается, событий нет) или «заканчивался» (эфир HLS отдал конец),
// а приложение ничего не делало. Нажатия потом упирались в остановку зависшего плеера. Теперь сторож
// раз в 2 с проверяет поток и, пока плеер ещё отвечает, сам переподключает (как после ошибки).
Player.CONNECT_TIMEOUT_MS = 25000;   // нет первой картинки столько — переподключить
Player.STALL_MS = 12000;             // картинка идёт, но позиция не двигается столько — переподключить
Player.BUFFER_STUCK_MS = 30000;      // подгрузка во время просмотра дольше — переподключить

// Паузы перед повторными попытками, мс. Все не удались — показываем ошибку.
Player.RETRY_MS = [2000, 4000, 7000, 10000];

Player.init = function () {
  Player.useAvplay = !!(window.webapis && window.webapis.avplay);
  Player.video = document.getElementById('html5-video');
  setInterval(Player.watch, 2000);
};

Player.watch = function () {
  var now = Date.now(), sid = Player.sid;
  if (Player.useSef) { return; }   // Orsay: свой плеер (SEF), там зависаний не было — не трогаем
  if (Player.mode === 'stop' || Player.pending || Player.retryTimer || Player.paused || Player.failedSid === sid) { return; }
  if (!Player.startMs) {
    if (Player.t0 && now - Player.t0 > Player.CONNECT_TIMEOUT_MS) { Player._err(sid, 'канал не отвечает'); }
    return;
  }
  if (Player.buffering) {
    if (now - Player.bufAt > Player.BUFFER_STUCK_MS) { Player._err(sid, 'поток не подгружается'); }
    return;
  }
  // позиция есть только у AVPlay (и у <video> в браузере — по currentTime)
  if (!Player.useAvplay && Player.video) { Player._progress(sid, Math.round((Player.video.currentTime || 0) * 1000)); }
  if (Player.progAt && now - Player.progAt > Player.STALL_MS) { Player._err(sid, 'картинка остановилась'); }
};

// Позиция потока сдвинулась — поток живой
Player._progress = function (sid, ms) {
  if (sid !== Player.sid) { return; }
  if (ms !== Player.progMs) { Player.progMs = ms; Player.progAt = Date.now(); }
};

Player._cancelPending = function () {
  if (Player.pending) { clearTimeout(Player.pending); Player.pending = null; }
  if (Player.retryTimer) { clearTimeout(Player.retryTimer); Player.retryTimer = null; }
};

Player._stopEngine = function () {
  Player.sid++;
  if (Player.useAvplay) {
    // лишних вызовов не делаем: остановка и закрытие у AVPlay синхронные, у зависшего плеера могут
    // ждать долго — вызываем только то, что нужно в его состоянии (0.8.12)
    var st = '';
    try { st = webapis.avplay.getState(); } catch (e0) { st = ''; }
    if (st !== 'NONE') {
      if (st === 'PLAYING' || st === 'PAUSED' || st === 'READY' || !st) { try { webapis.avplay.stop(); } catch (e1) {} }
      try { webapis.avplay.close(); } catch (e2) {}
    }
  } else if (Player.video) {
    try { Player.video.pause(); Player.video.removeAttribute('src'); Player.video.load(); } catch (e3) {}
    Player.video.style.display = 'none';
  }
};

// Первая картинка пошла: запоминаем время подключения
Player._started = function (sid) {
  if (sid !== Player.sid || Player.startMs) { return; }
  Player.startMs = Date.now() - Player.t0;
  Player.startedAt = Date.now();
  Player.progAt = Date.now();
  Player.retries = 0;
  Player.buffering = false;
  Player.audioN = -1;
  Player.audioAt = 0;
  Player.audioCount();
  if (Player.onState) { Player.onState('playing'); }
};

// Ошибка потока: сначала несколько повторных попыток (тот же канал, в архиве — с того же места),
// и только потом ошибка на экране
Player._err = function (sid, msg) {
  if (sid !== Player.sid || Player.mode === 'stop') { return; }
  if (Player.retryTimer) { return; }                     // повтор уже запланирован
  if (Player.retries < Player.RETRY_MS.length) {
    var ch = Player.channel, mode = Player.mode, pos = Player.archivePosition();
    Player._stopEngine();                                // освобождаем подключение у провайдера
    Player.startMs = 0;
    Player.t0 = Date.now();
    Player.retryTimer = setTimeout(function () {
      Player.retryTimer = null;
      Player.retries++;
      Player.retrying = true;
      if (mode === 'archive') { Player.playArchive(ch, pos); } else { Player.playLive(ch, 0); }
      Player.retrying = false;
    }, Player.RETRY_MS[Player.retries]);
    if (Player.onState) { Player.onState('retry'); }
    return;
  }
  Player.retries = 0;
  Player.failedSid = sid;                              // сторож этот поток больше не трогает (ошибка на экране)
  if (Player.onError) { Player.onError(msg); }
};

// Настройки AVPlay до prepare: маленький стартовый буфер и (по желанию) старт с низкого качества
Player._tune = function () {
  var buf = CONFIG.START_BUFFER_SEC || 2;
  try { webapis.avplay.setBufferingParam('PLAYER_BUFFER_FOR_PLAY', 'PLAYER_BUFFER_SIZE_IN_SECOND', buf); } catch (e1) {}
  try { webapis.avplay.setBufferingParam('PLAYER_BUFFER_FOR_RESUME', 'PLAYER_BUFFER_SIZE_IN_SECOND', buf + 2); } catch (e2) {}
  if (CONFIG.START_LOW_BITRATE) {
    try { webapis.avplay.setStreamingProperty('ADAPTIVE_INFO', 'STARTBITRATE=LOWEST'); } catch (e3) {}
  }
};

Player._open = function (url) {
  Player._cancelPending();
  Player._stopEngine();
  var sid = Player.sid;
  Player.curMs = 0;
  Player.offMs = 0;
  Player.startMs = 0;
  Player.res = '';
  Player.buffering = false;
  Player.audioN = -1;
  Player.audioAt = 0;
  Player.t0 = Date.now();
  Player.playedAt = Date.now();
  Player.paused = false;
  Player.progAt = 0;
  Player.progMs = -1;
  if (Player.useAvplay) {
    try {
      webapis.avplay.open(url);
      webapis.avplay.setDisplayRect(0, 0, 1920, 1080);
      Player._tune();
      webapis.avplay.setListener({
        onbufferingstart: function () {
          if (sid !== Player.sid || !Player.startMs) { return; }
          Player.buffering = true;
          Player.bufAt = Date.now();
          if (Player.onState) { Player.onState('buffering'); }
        },
        onbufferingprogress: function () {},
        onbufferingcomplete: function () {
          if (sid !== Player.sid) { return; }
          Player.buffering = false;
          if (Player.progAt) { Player.progAt = Date.now(); }
          Player._started(sid);
        },
        oncurrentplaytime: function (ms) {
          if (sid !== Player.sid) { return; }
          Player.curMs = ms;
          Player._progress(sid, ms);
          if (!Player.startMs) { Player._started(sid); }
          Player._setOff(sid, ms);
        },
        onevent: function () {},
        // эфир «закончился» — сбой у провайдера: переподключаем; архив дошёл до конца — в эфир (0.8.12)
        onstreamcompleted: function () {
          if (sid !== Player.sid) { return; }
          if (Player.mode === 'archive' && Player.channel) { var ch = Player.channel; setTimeout(function () { if (sid === Player.sid) { Player.playLive(ch); } }, 0); return; }
          Player._err(sid, 'поток закончился');
        },
        onerror: function (type) { Player._err(sid, 'AVPlay: ' + type); }
      });
      webapis.avplay.prepareAsync(function () {
        if (sid !== Player.sid) { return; }   // пока готовились, уже переключили канал
        Player.playedAt = Date.now();
        try { webapis.avplay.play(); } catch (e) { Player._err(sid, String(e)); }
      }, function (err) {
        Player._err(sid, 'prepare: ' + (err && err.message ? err.message : err));
      });
    } catch (ex) {
      Player._err(sid, String(ex && ex.message ? ex.message : ex));
    }
  } else {
    var v = Player.video;
    v.style.display = 'block';
    v.src = url;
    v.onerror = function () { Player._err(sid, 'video error'); };
    v.onplaying = function () { if (sid === Player.sid) { Player.buffering = false; } Player._started(sid); };
    v.onwaiting = function () { if (sid === Player.sid && Player.startMs) { Player.buffering = true; Player.bufAt = Date.now(); } };
    try { v.play(); } catch (e4) {}
  }
};

// Открыть сразу или через delayMs (при быстром листании открывается только последний канал)
Player._openLater = function (url, delayMs) {
  if (!delayMs) { Player._open(url); return; }
  Player._cancelPending();
  Player._stopEngine();          // старый поток освобождаем сразу (лимит подключений)
  Player.startMs = 0;
  Player.res = '';
  Player.audioN = -1;            // значок динамика — только для того канала, что реально играет
  Player.audioAt = 0;
  Player.t0 = Date.now();
  Player.pending = setTimeout(function () { Player.pending = null; Player._open(url); }, delayMs);
};

Player.playLive = function (channel, delayMs) {
  if (!Player.retrying) { Player.retries = 0; }
  Player.channel = channel;
  Player.mode = 'live';
  Player._openLater(channel.url, delayMs);
};

// Архив: начало передачи startSec (секунды Unix)
Player.playArchive = function (channel, startSec) {
  var now = U.nowSec();
  if (!Player.retrying) { Player.retries = 0; }
  if (now - startSec < CONFIG.LIVE_EDGE_SEC) { Player.playLive(channel); return; }
  Player.channel = channel;
  Player.mode = 'archive';
  var from = startSec, limit = now - channel.rec * 86400;
  if (from < limit) { from = limit; }
  Player.archStart = from;
  Player._open(Playlist.archiveUrl(channel, from, now));
};

// Текущее «эфирное» время при просмотре архива
Player.archivePosition = function () {
  if (Player.mode !== 'archive') { return U.nowSec(); }
  var elapsed = Player.curMs > 0 ? Math.max(0, Player.curMs - Player.offMs) / 1000 : (Date.now() - Player.playedAt) / 1000;
  return Player.archStart + elapsed;
};

// Сдвиг на delta секунд (минус назад). Перезапускает поток с новым utc.
Player.seek = function (delta) {
  if (!Player.channel) { return; }
  var base = Player.mode === 'archive' ? Player.archivePosition() : U.nowSec();
  Player.seekTo(base + delta);
};

// Ограничение момента перемотки глубиной архива и текущим временем
Player.clampTarget = function (target) {
  var now = U.nowSec(), limit = now - Player.channel.rec * 86400;
  if (target < limit) { target = limit; }
  if (target > now) { target = now; }
  return target;
};

// Перейти к моменту target (секунды Unix): архив или эфир, если это «сейчас»
Player.seekTo = function (target) {
  if (!Player.channel || Player.channel.rec <= 0) { return; }
  target = Player.clampTarget(target);
  if (U.nowSec() - target < CONFIG.LIVE_EDGE_SEC) { Player.playLive(Player.channel); return; }
  Player.playArchive(Player.channel, target);
};

// Разрешение текущего потока (после старта), например '1920x1080', или ''
Player.resolution = function () {
  if (Player.res || !Player.startMs) { return Player.res; }
  var i, info, ex;
  try {
    if (Player.useAvplay) {
      info = webapis.avplay.getCurrentStreamInfo() || [];
      for (i = 0; i < info.length; i++) {
        if (info[i].type === 'VIDEO') {
          ex = info[i].extra_info;
          if (typeof ex === 'string') { ex = JSON.parse(ex); }
          if (ex && ex.Width && ex.Height) { Player.res = ex.Width + 'x' + ex.Height; }
          break;
        }
      }
    } else if (Player.video && Player.video.videoWidth) {
      Player.res = Player.video.videoWidth + 'x' + Player.video.videoHeight;
    }
  } catch (e) {}
  return Player.res;
};

// Подгрузка во время просмотра дольше 2 секунд (короткие не показываем)
Player.bufferingLong = function () { return Player.buffering && Player.mode !== 'stop' && Date.now() - Player.bufAt > 2000; };

// ----- звуковые дорожки -----
// Язык дорожки (rus, eng, ukr…) — из extra_info плеера. Строка бывает не строгим JSON (одинарные кавычки и т. п.),
// поэтому язык ищем и в разобранном объекте, и в самой строке.
Player.langOf = function (ex) {
  var s = '', m;
  if (ex && typeof ex === 'object') {
    s = ex.language || ex.track_lang || ex.lang || '';
    if (s) { return /^[A-Za-z]{2,3}$/.test(String(s)) ? String(s).toLowerCase() : ''; }
    try { s = JSON.stringify(ex); } catch (e) { s = ''; }
  } else { s = String(ex || ''); }
  m = /(?:language|track_lang|lang)["']?\s*[:=]\s*["']?([A-Za-z]{2,3})(?![A-Za-z])/.exec(s);
  return m ? m[1].toLowerCase() : '';
};

Player._audioTracks = function () {
  var out = [], info, i, ex, raw;
  if (!Player.useAvplay || !Player.startMs) { return out; }
  try {
    info = webapis.avplay.getTotalTrackInfo() || [];
    for (i = 0; i < info.length; i++) {
      if (info[i].type !== 'AUDIO') { continue; }
      raw = info[i].extra_info;
      ex = raw;
      try { if (typeof ex === 'string') { ex = JSON.parse(ex); } } catch (e1) { ex = raw; }
      out.push({ index: info[i].index, lang: Player.langOf(ex) || Player.langOf(raw) });
    }
  } catch (e) { out = []; }
  return out;
};

// Сколько дорожек. Сразу после старта AVPlay может знать не все дорожки (у HLS они дочитываются позже),
// поэтому, пока найдено меньше двух, переспрашиваем: первые 15 секунд после старта — каждые 0,25 с,
// дальше — раз в 2 секунды. Вызов дешёвый.
Player.audioAt = 0;
Player.audioCount = function () {
  var now = Date.now(), gap = now - Player.startedAt < 15000 ? 250 : 2000;
  if (Player.startMs && Player.audioN < 2 && now - Player.audioAt >= gap) {
    Player.audioAt = now;
    Player.audioN = Player._audioTracks().length;
  }
  return Math.max(0, Player.audioN);
};

// Следующая дорожка по кругу: {i (номер с 1), n, lang} или null
Player.nextAudio = function () {
  var t = Player._audioTracks(), cur = -1, info, i, k;
  Player.audioN = t.length;
  if (t.length < 2) { return null; }
  try {
    info = webapis.avplay.getCurrentStreamInfo() || [];
    for (i = 0; i < info.length; i++) { if (info[i].type === 'AUDIO') { cur = info[i].index; } }
  } catch (e) {}
  k = 0;
  for (i = 0; i < t.length; i++) { if (t[i].index === cur) { k = i; } }
  k = (k + 1) % t.length;
  try { webapis.avplay.setSelectTrack('AUDIO', t[k].index); } catch (e2) { return null; }
  return { i: k + 1, n: t.length, lang: t[k].lang };
};

// Идёт подключение (ещё нет картинки)
Player.connecting = function () { return Player.mode !== 'stop' && !Player.startMs; };

Player.pause = function () {
  Player.paused = true;
  if (Player.useAvplay) { try { webapis.avplay.pause(); } catch (e) {} }
  else if (Player.video) { Player.video.pause(); }
};

Player.resume = function () {
  Player.paused = false;
  Player.progAt = Date.now();
  if (Player.useAvplay) { try { webapis.avplay.play(); } catch (e) {} }
  else if (Player.video) { Player.video.play(); }
};

Player.stop = function () {
  Player.retries = 0;
  Player.buffering = false;
  Player._cancelPending();
  Player._stopEngine();
  Player.mode = 'stop';
};
