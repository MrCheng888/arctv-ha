// Камеры (0.8.1, ES5): плитка «Камеры» — последняя на экране групп, если сервер на связи (Srv.on),
// у сервера есть доступ к HA и этому телевизору разрешены камеры (CONFIG.CAMS — число камер из /api/config;
// без сервера плитки нет). OK на плитке — экран с плитками камер (имя и онлайн/офлайн, без кадра),
// OK на камере — она на весь экран: сервер раздаёт кадры с частотой «Кадров в секунду» раздела «Камеры».
// В просмотре: ◀ ▶ (и P±) — другая камера, OK — скрыть/показать подписи, Return — назад к плиткам.
// Звука нет: это картинка, плеер телевизора в просмотре камер не используется.
var Cams = {
  list: [], fps: 2, loading: false,
  viewOpen: false, viewIdx: 0, imgCur: 0, imgBusy: false, capHidden: false
};

Cams.count = function () { var n = +CONFIG.CAMS; return isNaN(n) ? 0 : n; };
Cams.avail = function () { return !!(Srv.enabled() && Srv.on && Cams.count() > 0); };
Cams.el = function (id) { return document.getElementById(id); };

// OK на плитке «Камеры»: свежий список с сервера, затем экран камер
Cams.open = function () {
  if (Cams.loading) { return; }
  Cams.loading = true;
  U.get(Srv.url + '/api/cams' + Srv.q(0), { timeout: 8000 }, function (err, txt) {
    var v = null;
    Cams.loading = false;
    if (!err) { try { v = JSON.parse(txt); } catch (e) { err = 'JSON'; } }
    if (err || !v || v.error || !v.cams) { UI.toast('Камеры: сервер не ответил'); return; }
    Cams.list = v.cams;
    Cams.fps = +v.fps || 2;
    if (!Cams.list.length) { UI.toast('Камеры не настроены на странице сервера'); return; }
    UI.screen = 'cams';
    UI.idx = 0;
    UI.curPage = -1;
    UI.refresh(true);
  });
};

Cams.back = function () {
  UI.screen = 'groups';
  UI.idx = UI.groupIdx || 0;
  UI.curPage = -1;
  UI.refresh(true);
};

// ----- просмотр на весь экран -----

Cams.view = function (i) {
  Cams.viewIdx = i;
  Cams.viewOpen = true;
  Cams.capHidden = false;
  Cams.el('camv').style.display = 'block';
  Cams.el('camv-img0').style.visibility = 'hidden';
  Cams.el('camv-img1').style.visibility = 'hidden';
  Cams.render();
  Cams.frame();
};

Cams.closeView = function () {
  Cams.viewOpen = false;
  Cams.el('camv').style.display = 'none';
  UI.idx = Cams.viewIdx;
  UI.refresh(true);
};

// Ушли с экрана камер не кнопкой Return (окно поверх просмотра: сохранение запустило канал, Tools —
// закрытые группы или расширенный режим): просмотр закрывается сам, без перерисовки экрана (0.8.7)
Cams.dropView = function () {
  if (!Cams.viewOpen) { return; }
  Cams.viewOpen = false;
  Cams.el('camv').style.display = 'none';
};

Cams.render = function () {
  var c = Cams.list[Cams.viewIdx] || {};
  Cams.el('camv-name').innerHTML = UI.esc(c.name || '');
  Cams.el('camv-st').innerHTML = c.online === false ? ' · офлайн' : '';
  Cams.el('camv-cap').style.display = Cams.capHidden ? 'none' : 'block';
  Cams.el('camv-wait').style.display = 'block';
  Cams.el('camv-wait').innerHTML = c.online === false ? 'Камера офлайн' : 'Картинка с камеры…';
};

Cams.switchCam = function (d) {
  var n = Cams.list.length;
  if (n < 2) { return; }
  Cams.viewIdx = (Cams.viewIdx + d + n) % n;
  Cams.el('camv-img0').style.visibility = 'hidden';
  Cams.el('camv-img1').style.visibility = 'hidden';
  Cams.render();
  Cams.frame();
};

// Кадры как в домофоне: грузятся в скрытую картинку, показываются после загрузки, без мигания.
// 0.8.6: картинка «не стартовала» — если камеру переключили (◀ ▶) или вышли и открыли другую, пока
// грузился кадр прежней (сад отдаёт кадр 3–5 с), новый кадр не заказывался (Cams.frame занят), а
// пришедший кадр прежней камеры выбрасывался без продолжения — цикл кадров останавливался совсем.
// Теперь пришедший «чужой» кадр сразу заказывает кадр нужной камеры, а зависшая загрузка
// (нет ни onload, ни onerror FRAME_STUCK_MS) бросается и заказывается заново.
Cams.FRAME_STUCK_MS = 15000;
Cams.frameSeq = 0;
Cams.frame = function () {
  if (!Cams.viewOpen || Cams.imgBusy) { return; }
  var idx = Cams.viewIdx, seq = ++Cams.frameSeq,
    imgs = [Cams.el('camv-img0'), Cams.el('camv-img1')], cur = Cams.imgCur, next = imgs[1 - cur],
    delay = Math.max(100, Math.round(1000 / (Cams.fps || 1)));
  Cams.imgBusy = true;
  if (Cams.stuckTimer) { clearTimeout(Cams.stuckTimer); }
  Cams.stuckTimer = setTimeout(function () {
    if (seq !== Cams.frameSeq || !Cams.imgBusy) { return; }
    next.onload = next.onerror = null;
    Cams.imgBusy = false;
    Cams.frame();
  }, Cams.FRAME_STUCK_MS);
  function done() {
    if (seq !== Cams.frameSeq) { return false; }   // эту загрузку уже бросили
    clearTimeout(Cams.stuckTimer); Cams.stuckTimer = null;
    Cams.imgBusy = false;
    if (!Cams.viewOpen) { return false; }
    if (idx !== Cams.viewIdx) { Cams.frame(); return false; }   // пока грузился — переключили камеру
    return true;
  }
  next.onload = function () {
    if (!done()) { return; }
    next.style.visibility = 'visible';
    imgs[cur].style.visibility = 'hidden';
    Cams.imgCur = 1 - cur;
    Cams.el('camv-wait').style.display = 'none';
    setTimeout(Cams.frame, delay);
  };
  next.onerror = function () {
    if (!done()) { return; }
    Cams.el('camv-wait').style.display = 'block';
    Cams.el('camv-wait').innerHTML = 'Нет картинки с камеры';
    setTimeout(Cams.frame, 2000);
  };
  next.src = Srv.url + '/api/cams/frame.jpg' + Srv.q(0) + '&i=' + idx + '&t=' + Date.now();
};

// Кнопки в просмотре; true — забрали (Exit до сюда не доходит: окно выхода обычное)
Cams.key = function (a) {
  if (!Cams.viewOpen) { return false; }
  if (a === 'back') { Cams.closeView(); return true; }
  if (a === 'left' || a === 'chdown') { Cams.switchCam(-1); return true; }
  if (a === 'right' || a === 'chup') { Cams.switchCam(1); return true; }
  if (a === 'ok') { Cams.capHidden = !Cams.capHidden; Cams.render(); return true; }
  if (a === 'yellow' || a === 'tools' || a === 'info') { return false; }   // обычные окна — поверх
  return true;   // остальные кнопки в просмотре ничего не делают
};
