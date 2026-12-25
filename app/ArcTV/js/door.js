// Домофон (0.7.9, ES5): окно звонка в дверь поверх эфира. Сервер сообщает о звонке на ожидающий запрос
// /api/door/wait (ответ при изменении или через 25 с), кадр с камеры — /api/door/frame.jpg раз в секунду,
// кнопки — /api/door/cmd. Окно показывается только на телевизорах с флажком «Домофон» на странице сервера.
// Пульт, пока окно открыто: зелёная — открыть дверь (второе нажатие подтверждает; OK окно не трогает, 0.8.1), красная — сбросить
// вызов, Return / Exit — скрыть окно на этом телевизоре (до следующего звонка). Остальные кнопки — как обычно.
var Door = {
  started: false, seq: 0, state: null, isOpen: false, hiddenRing: 0, confirm: false, local: '',
  fail: 0, CONFIRM_MS: 5000, SAFETY_MS: 160000, imgBusy: false
};

Door.start = function () {
  if (Door.started || !Srv.enabled()) { return; }
  Door.started = true;
  Door.poll();
};

Door.poll = function () {
  var url = Srv.url + '/api/door/wait' + Srv.q(0) + '&seq=' + Door.seq;
  U.get(url, { timeout: 40000 }, function (err, txt) {
    var v = null;
    if (!err) { try { v = JSON.parse(txt); } catch (e) { err = 'JSON'; } }
    if (err || !v) {
      // сервер недоступен или телевизор не разрешён — пробуем реже (10 с … 1 мин)
      Door.fail++;
      if (Door.isOpen && Date.now() - Door.shownAt > Door.SAFETY_MS) { Door.hide(); }
      setTimeout(Door.poll, Math.min(60000, 10000 * Door.fail));
      return;
    }
    Door.fail = 0;
    Door.seq = v.seq;
    Door.apply(v);
    if (typeof Notify !== 'undefined') { Notify.feed(v); }   // уведомления (1.0.9) — по тому же каналу
    if (typeof Hol !== 'undefined' && v.holAt) { Hol.sync(v.holAt); }   // календарь праздников изменён — забрать (1.0.18)
    if (typeof Remote !== 'undefined') { Remote.feed(v); }   // команды из Home Assistant (1.1.1) — по тому же каналу
    if (v.plv) { Main.plvFeed(v.plv); }   // плейлист на сервере изменился — тихо обновить (1.1.5)
    setTimeout(Door.poll, 100);
  });
};

Door.apply = function (v) {
  var prev = Door.state;
  Door.state = v;
  // новый звонок (время звонка изменилось): прежние «Вызов сброшен» и подтверждение убираем,
  // чтобы кнопки «открыть / сбросить» снова работали (0.8.0)
  if (v.active && prev && v.ringAt !== prev.ringAt) {
    Door.local = ''; Door.confirm = false;
    if (Door.confirmTimer) { clearTimeout(Door.confirmTimer); Door.confirmTimer = null; }
  }
  if (v.active && v.ringAt !== Door.hiddenRing) {
    if (!Door.isOpen) { Door.show(); } else { Door.render(); }
  } else if (Door.isOpen) {
    Door.hide();
  }
};

Door.el = function (id) { return document.getElementById(id); };

// Кадров в секунду — настройка сервера (0.8.0): 0 — окно без картинки
Door.fps = function () {
  var f = Door.state ? +Door.state.fps : 1;
  return isNaN(f) ? 1 : f;
};
Door.frameDelay = function () { return Math.max(100, Math.round(1000 / (Door.fps() || 1))); };

Door.show = function () {
  Door.isOpen = true; Door.confirm = false; Door.local = ''; Door.shownAt = Date.now();
  if (UI.exitOpen) { UI.closeExit(); }   // окно выхода под окном домофона — закрываем
  Door.el('door').style.display = 'block';
  Door.el('door-cam').style.display = Door.fps() === 0 ? 'none' : 'block';
  Door.render();
  Door.frame();
  if (Door.tick) { clearInterval(Door.tick); }
  Door.tick = setInterval(function () {
    var d = Door.el('door-dot');
    if (d) { d.style.visibility = d.style.visibility === 'hidden' ? 'visible' : 'hidden'; }
  }, 700);
};

Door.hide = function () {
  Door.isOpen = false; Door.confirm = false; Door.local = '';
  Door.el('door').style.display = 'none';
  if (Door.tick) { clearInterval(Door.tick); Door.tick = null; }
  if (Door.confirmTimer) { clearTimeout(Door.confirmTimer); Door.confirmTimer = null; }
};

// Кадр с камеры: грузится в скрытую картинку, показывается после загрузки (без мигания), следующий — через 1 с
Door.frame = function () {
  if (!Door.isOpen || Door.imgBusy || Door.fps() === 0) { return; }
  var imgs = [Door.el('door-img0'), Door.el('door-img1')], cur = Door.imgCur || 0, next = imgs[1 - cur];
  Door.imgBusy = true;
  next.onload = function () {
    next.style.visibility = 'visible'; imgs[cur].style.visibility = 'hidden'; Door.imgCur = 1 - cur;
    Door.el('door-cam').className = 'ok';
    Door.imgBusy = false; setTimeout(Door.frame, Door.frameDelay());
  };
  next.onerror = function () { Door.imgBusy = false; setTimeout(Door.frame, Door.frameDelay()); };
  next.src = Srv.url + '/api/door/frame.jpg' + Srv.q(0) + '&t=' + Date.now();
};

Door.STATUS = { opening: 'Открываю дверь…', hangup: 'Вызов сброшен', error: 'Не получилось: нет связи с Home Assistant' };

// 0.8.8: после сброса вызова (с этого ТВ, другого, телефона или панели) зелёная «открыть дверь»
// остаётся — пока окно открыто, дверь можно открыть; красной нет. После «Открываю дверь…» кнопок нет.
Door.canOpen = function () {
  var v = Door.state || {};
  return !Door.local && (!v.status || v.status === 'hangup' || v.status === 'error');
};
Door.canHangup = function () {
  var v = Door.state || {};
  return !Door.local && (!v.status || v.status === 'error');
};

Door.render = function () {
  var v = Door.state || {}, st = Door.local || Door.STATUS[v.status] || '', t = new Date(v.ringAt || Date.now()), html,
    ret = '<div class="door-row"><span class="door-kc"><span class="door-k">Return</span></span>скрыть окно</div>';
  Door.el('door-time').innerHTML = U.pad2(t.getHours()) + ':' + U.pad2(t.getMinutes());
  Door.el('door-dot').style.display = st ? 'none' : '';
  if (Door.confirm && Door.canOpen()) {
    html = '<div class="door-bar door-st">Нажмите <span class="door-dotk" style="background:#43a047"></span> ещё раз, чтобы открыть</div>' +
      '<div class="door-keys"><div class="door-row">' + (Door.canHangup() ? '<span class="door-dotk" style="background:#e53935"></span>сбросить вызов &nbsp;&nbsp; ' : '') +
      '<span class="door-k">Return</span>скрыть</div></div>';
  } else if (st && !Door.canOpen()) {
    html = '<div class="door-bar door-st">' + st + '</div><div class="door-keys">' + ret + '</div>';
  } else {
    html = (st ? '<div class="door-bar door-st">' + st + '</div>' : '') + '<div class="door-keys">' +
      '<div class="door-row"><span class="door-kc"><span class="door-dotk" style="background:#43a047"></span></span>открыть дверь</div>' +
      (Door.canHangup() ? '<div class="door-row"><span class="door-kc"><span class="door-dotk" style="background:#e53935"></span></span>сбросить вызов</div>' : '') +
      ret + '</div>';
  }
  Door.el('door-foot').innerHTML = html;
};

// Кнопка пульта; true — окно её забрало
Door.key = function (action) {
  if (!Door.isOpen) { return false; }
  if (action === 'back' || action === 'exit') {
    Door.hiddenRing = Door.state ? Door.state.ringAt : 0;   // до следующего звонка
    Door.hide();
    return true;
  }
  // Открыть дверь — только зелёная (0.8.1): OK окно не трогает и работает как обычно;
  // после сброса вызова зелёная работает, красная — нет (0.8.8)
  if (action === 'green' && !Door.canOpen()) { return true; }
  if (action === 'red' && !Door.canHangup()) { return true; }
  if (action === 'green') {
    if (!Door.confirm) {
      Door.confirm = true; Door.render();
      if (Door.confirmTimer) { clearTimeout(Door.confirmTimer); }
      Door.confirmTimer = setTimeout(function () { Door.confirm = false; if (Door.isOpen) { Door.render(); } }, Door.CONFIRM_MS);
      return true;
    }
    Door.cmd('open');
    return true;
  }
  if (action === 'red') { Door.cmd('hangup'); return true; }
  // 1.1.4: «Нажмите зелёную ещё раз» — любая другая кнопка убирает просьбу (просьба пользователя 24.12)
  if (Door.confirm) {
    Door.confirm = false;
    if (Door.confirmTimer) { clearTimeout(Door.confirmTimer); Door.confirmTimer = null; }
    Door.render();
    return true;
  }
  return false;
};

Door.cmd = function (kind) {
  Door.confirm = false;
  if (Door.confirmTimer) { clearTimeout(Door.confirmTimer); Door.confirmTimer = null; }
  Door.local = kind === 'open' ? 'Открываю дверь…' : 'Сбрасываю вызов…';
  Door.render();
  U.post(Srv.url + '/api/door/cmd' + Srv.q(0), JSON.stringify({ cmd: kind }), { timeout: 10000 }, function (err) {
    // дальше статус придёт с сервера (opening / hangup) — окно закроется, когда HA сообщит о конце вызова
    Door.local = err ? 'Не получилось: ' + err : '';
    if (Door.isOpen) { Door.render(); }
    if (err) { setTimeout(function () { Door.local = ''; if (Door.isOpen) { Door.render(); } }, 4000); }
  });
};
