// Пульт для телевизоров Samsung с переключателем комнат — карточка панели Home Assistant (1.9.0, 30.12.2026).
// Кнопки идут в remote.send_command интеграции Samsung. Описание и пример настройки — README.md рядом.
const VERSION = '1.9.0';
const WAIT_MS = { on: 35000, off: 15000 };   // сколько ждать ответа телевизора: просыпается 11–14 с, сразу после выключения — дольше (1.8.1)
const HOLD_MS = 500;   // питание — удержанием: и включить, и выключить
const KEYS = {
  source: 'KEY_SOURCE', ttx: 'KEY_TTX_MIX', prech: 'KEY_PRECH', volup: 'KEY_VOLUP', voldown: 'KEY_VOLDOWN', mute: 'KEY_MUTE',
  list: 'KEY_CH_LIST', chup: 'KEY_CHUP', chdown: 'KEY_CHDOWN', menu: 'KEY_MENU', home: 'KEY_HOME', guide: 'KEY_GUIDE',
  tools: 'KEY_TOOLS', info: 'KEY_INFO', up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', ok: 'KEY_ENTER',
  back: 'KEY_RETURN', exit: 'KEY_EXIT', red: 'KEY_RED', green: 'KEY_GREEN', yellow: 'KEY_YELLOW', blue: 'KEY_CYAN',
  rew: 'KEY_REWIND', play: 'KEY_PLAY', pause: 'KEY_PAUSE', ff: 'KEY_FF', stop: 'KEY_STOP',
  size: 'KEY_PICTURE_SIZE',
};
for (let i = 0; i < 10; i++) KEYS['n' + i] = 'KEY_' + i;
const k = (key, icon, label, text, cls) => ({ key, icon, label, text, cls });
const n = (d) => k('n' + d, null, 'Цифра ' + d, String(d), 'num');
// Состояния поиска в Lampa (интеграция ArcTV 1.3.0, команда arctv/lampa_search)
const FIND = {
  turning_on: ['wait', 'Включаю телевизор…'], opening: ['wait', 'Открываю Lampa…'], opened: ['good', 'Открыто на телевизоре'],
  busy: ['ask', 'Идёт фильм. Остановить и искать?'], tv_off: ['bad', 'Телевизор не включился'],
  no_plugin: ['bad', 'Lampa не ответила. Проверьте плагин в её расширениях'], manual: ['bad', 'Откройте Lampa пультом и повторите'],
  cancelled: ['bad', 'Поиск отменён'], error: ['bad', 'Не получилось открыть поиск'],
};
// ⏮ ⏭ — серии в Lampa или передачи в Кинозале: что на экране. Можно ли — supported_features плеера
const SKIP = { prev: { bit: 16, service: 'media_previous_track' }, next: { bit: 32, service: 'media_next_track' } };
// Цвет рамки сообщения (1.9.0): пока открыто поле «Написать сообщение», цветные клавиши выбирают его
const TINT = { red: 'красная', green: 'зелёная', yellow: 'жёлтая', blue: 'синяя' };
const DEAD = ['off', 'unavailable', 'unknown', 'standby'];

const CSS = `
:host{display:block}
ha-card{--t:#f2f2f2;--m:#a9adb2;--ln:#3b3e42;max-width:300px;margin:0 auto;padding:18px 18px 24px;border:1px solid #34373a;border-radius:30px 30px 38px 38px;background:linear-gradient(90deg,#0b0c0d,#1d1f21 9%,#17181a 50%,#1d1f21 91%,#0b0c0d);color:var(--t);box-sizing:border-box;display:flex;flex-direction:column;gap:9px;user-select:none;-webkit-user-select:none}
button{font:inherit;font-size:13px;margin:0;padding:0;min-width:0;height:42px;border-radius:8px;border:1px solid #0a0a0b;box-shadow:inset 0 1px 0 #5a5e63,0 1px 2px #000;background:linear-gradient(#3f4347,#2a2d30);color:var(--t);display:flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;overflow:hidden;position:relative}
button:focus-visible{outline:2px solid #6db3f2;outline-offset:2px}
button:active{filter:brightness(1.35);transform:scale(.96)}
button[disabled]{opacity:.4;cursor:default}
ha-icon{--mdc-icon-size:22px;pointer-events:none}
.two{flex-direction:column;gap:1px;font-size:11px;line-height:1.1}
.two ha-icon{--mdc-icon-size:16px;color:var(--m)}
.row{display:grid;gap:9px 11px;align-items:center}
.c2{grid-template-columns:repeat(2,minmax(0,1fr))}.c3{grid-template-columns:repeat(3,minmax(0,1fr))}.c4{grid-template-columns:repeat(4,minmax(0,1fr))}
.rooms{margin-bottom:9px;gap:6px;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}
.rooms button{height:36px;gap:3px;background:transparent;border-color:var(--ln);box-shadow:none}
.rooms button.sel{background:#185FA5;border-color:#185FA5;color:#fff;font-weight:500}
.rooms ha-icon{--mdc-icon-size:15px}
.head{grid-template-columns:52px minmax(0,1fr) 52px;gap:6px}
.head button{height:46px}
.name{text-align:center;line-height:1.3;min-width:0}
.name b{display:block;font-size:19px;font-weight:500}
.name span{display:block;font-size:12px;color:var(--m);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.name span.film{white-space:pre}
.name span.err{color:#ff9a94;white-space:normal}
.head .power{width:48px;height:48px;border-radius:50%;background:linear-gradient(#ee4b40,#c22a21);box-shadow:inset 0 1px 0 #ff9a94,0 1px 2px #000;color:#fff}
.head .power{touch-action:none}
.power.wait{opacity:.55}
.power::after{content:"";position:absolute;inset:0;background:#fff;opacity:.45;transform:scaleY(0);transform-origin:bottom}
.power.hold::after{transform:scaleY(1);transition:transform ${HOLD_MS}ms linear}
.top{gap:9px;margin-top:7px}
.top button{height:38px}
.top ha-icon{--mdc-icon-size:18px}
.top button.act{border-color:#6db3f2;box-shadow:inset 0 0 0 1px #6db3f2}
.find{display:flex;flex-direction:column;gap:9px}
.find>button{height:38px}
.find>button ha-icon{--mdc-icon-size:18px}
.box{display:flex;flex-direction:column;gap:9px;padding:11px;border-radius:12px;background:#101112;border:1px solid var(--ln)}
.box[hidden],.find>button[hidden]{display:none}
.ln{position:relative}
.ln input{width:100%;height:42px;box-sizing:border-box;border-radius:8px;border:1px solid #8b9096;background:#fff;color:#111;font:inherit;font-size:16px;padding:0 44px 0 12px;margin:0;user-select:text;-webkit-user-select:text}
.ln input:focus{outline:2px solid #6db3f2;outline-offset:0}
.ln .x{position:absolute;right:0;top:0;width:42px;height:42px;background:none;border:0;box-shadow:none;color:#555}
.ln .x ha-icon{--mdc-icon-size:20px}
.go{background:#185FA5;font-size:15px;font-weight:500}
.st{font-size:13px;line-height:1.35;color:var(--m)}
.st:empty{display:none}
.st.good{color:#8fd6a8}.st.bad{color:#ff9a94}.st.ask{color:#f2d06b}
.yn button{height:38px}
.ln input.c-red{border-color:#e5483c;box-shadow:0 0 0 2px #e5483c}.ln input.c-green{border-color:#35a56b;box-shadow:0 0 0 2px #35a56b}
.ln input.c-yellow{border-color:#f0cf2e;box-shadow:0 0 0 2px #f0cf2e}.ln input.c-blue{border-color:#5b9bea;box-shadow:0 0 0 2px #5b9bea}
.ln input[class^=c-]:focus{outline:0}
.clr.pick{box-shadow:0 0 0 2px #17181a,0 0 0 4px #fff}
.num{font-size:22px;font-weight:500}
.rock{display:flex;flex-direction:column;align-items:stretch;justify-content:space-between;height:112px;border-radius:9px;border:1px solid #0a0a0b;box-shadow:inset 0 1px 0 #5a5e63,0 1px 2px #000;background:linear-gradient(#3f4347,#2a2d30);overflow:hidden}
.rock button{border:0;border-radius:0;height:44px;background:none;box-shadow:none}
.rock ha-icon{--mdc-icon-size:28px}
.rock span{text-align:center;font-size:13px;font-weight:500}
.mid{display:flex;flex-direction:column;justify-content:space-between;height:112px}
.mid button{height:50px}
.mid .act{color:#fff;border-color:#6db3f2;box-shadow:inset 0 0 0 1px #6db3f2,0 0 9px rgba(109,179,242,.35)}
.mid .act ha-icon{color:#6db3f2}
.ar,.ok{height:46px}
.ar ha-icon{--mdc-icon-size:32px}
.ok{font-size:17px;font-weight:500;box-shadow:inset 0 0 0 1px #8b9096,0 1px 2px #000}
.clr{height:24px;border-radius:6px;font-weight:500;color:#111;box-shadow:0 1px 2px #000}
.red{background:#e5483c;}.green{background:#35a56b}.yellow{background:#f0cf2e}.blue{background:#5b9bea}
.g{margin-top:17px}
.nav,.sm{margin-top:10px}
.foot{text-align:center;font-size:22px;font-weight:500;letter-spacing:.4px;color:var(--t);margin-top:17px}
.sm button{height:36px;font-size:11px}
@media (prefers-reduced-motion:reduce){button:active{transform:none}}
`;

class ArcTVRemoteCard extends HTMLElement {
  setConfig(config) {
    if (!config || !Array.isArray(config.rooms) || !config.rooms.length) throw new Error('arctv-remote-card: нужен список rooms');
    config.rooms.forEach((r) => { if (!r.name || !r.remote || !r.media_player) throw new Error('arctv-remote-card: у комнаты нужны name, remote, media_player'); });
    this._config = config;
    this._fixed = config.room ? config.rooms.findIndex((r) => r.name === config.room) : -1;
    if (config.room && this._fixed < 0) throw new Error('arctv-remote-card: нет комнаты «' + config.room + '»');
    let saved = -1;
    try { saved = config.rooms.findIndex((r) => r.name === localStorage.getItem('arctv-remote-room')); } catch (e) { /* хранилище недоступно */ }
    this._cur = this._fixed >= 0 ? this._fixed : Math.max(0, saved);
    this._build();
  }

  set hass(hass) { this._hass = hass; this._update(); }
  getCardSize() { return 14; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  connectedCallback() {
    if (!this._onLoc) this._onLoc = () => this._fromLink();
    window.addEventListener('location-changed', this._onLoc);
    clearInterval(this._tick);
    this._tick = setInterval(() => { if (this._hass && this._config) this._update(); }, 15000);   // время фильма идёт
    this._fromLink();
  }

  disconnectedCallback() {
    this._holdEnd(); this._findStop(); this._noteStop();
    clearInterval(this._tick);
    window.removeEventListener('location-changed', this._onLoc);
  }

  // Значок на телефоне: /pult-tv/pult?poisk=1 — сразу поле «Поиск в Lampa»
  _fromLink() {
    if (!this._box || !this.isConnected) return;
    const u = new URL(location.href);
    if (!u.searchParams.has('poisk')) return;
    const i = this._config.rooms.findIndex((r) => r.lampa);
    if (i < 0 || (this._fixed >= 0 && this._fixed !== i)) return;
    u.searchParams.delete('poisk');
    history.replaceState(history.state, '', u.pathname + u.search + u.hash);   // обновили страницу — второй раз не открывать
    if (this._cur !== i) this._select(i);
    this._findOpen(true);
    setTimeout(() => this._inp.focus(), 50);
  }

  // Что идёт в Lampa: «Мумия» и строкой ниже «0:42 из 2:04»
  _film(id) {
    const p = this._state(id);
    if (!p || !['playing', 'paused'].includes(p.state)) return '';
    const a = p.attributes || {}, dur = +a.media_duration || 0;
    let pos = +a.media_position || 0;
    if (p.state === 'playing' && a.media_position_updated_at) pos += Math.max(0, (Date.now() - Date.parse(a.media_position_updated_at)) / 1000);
    const hm = (s) => { const m = Math.floor(s / 60); return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0'); };
    return (a.media_title || 'Видео') + (dur ? '\n' + hm(Math.min(pos, dur)) + ' из ' + hm(dur) : '\n') + (p.state === 'paused' ? ' · пауза' : '');
  }

  get _room() { return this._config.rooms[this._cur]; }
  _state(id) { return id && this._hass ? this._hass.states[id] : undefined; }
  _isOn(r = this._room) { const s = this._state(r.media_player); return !!s && !DEAD.includes(s.state); }

  _btn({ key, icon, label, text, cls }, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    if (cls) b.className = cls;
    if (icon) { const i = document.createElement('ha-icon'); i.setAttribute('icon', icon); b.append(i); }
    if (text) b.append(text);
    if (label) b.setAttribute('aria-label', label);
    if (key) b.dataset.key = key;
    b.addEventListener('click', onClick || (() => this._key(key)));
    return b;
  }

  _row(cls, items) {
    const d = document.createElement('div');
    d.className = 'row ' + cls;
    items.forEach((x) => d.append(x instanceof Node ? x : this._btn(x)));
    return d;
  }

  _rock(up, title, down) {
    const d = document.createElement('div'), s = document.createElement('span');
    d.className = 'rock'; s.textContent = title;
    d.append(this._btn(up), s, this._btn(down));
    return d;
  }

  _build() {
    const root = this.shadowRoot || this.attachShadow({ mode: 'open' });
    root.textContent = '';
    const st = document.createElement('style'); st.textContent = CSS;
    const card = document.createElement('ha-card');
    if (this._fixed < 0 && this._config.rooms.length > 1) {
      this._rooms = this._row('rooms', this._config.rooms.map((r, i) => this._btn({ text: r.name }, () => this._select(i))));
      card.append(this._rooms);
    } else this._rooms = null;

    const pw = this._power = this._btn({ icon: 'mdi:power', label: 'Питание', cls: 'power' }, () => {});
    pw.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      try { pw.setPointerCapture(e.pointerId); } catch (x) { /* старый браузер */ }   // палец чуть сдвинулся — удержание не сбрасывать
      this._holdStart();
    });
    pw.addEventListener('pointermove', (e) => {
      const r = pw.getBoundingClientRect(), d = 24;   // ушёл далеко — передумал
      if (e.clientX < r.left - d || e.clientX > r.right + d || e.clientY < r.top - d || e.clientY > r.bottom + d) this._holdEnd();
    });
    ['pointerup', 'pointercancel', 'blur'].forEach((ev) => pw.addEventListener(ev, () => this._holdEnd()));
    pw.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) this._holdStart(); });
    pw.addEventListener('keyup', () => this._holdEnd());
    pw.addEventListener('contextmenu', (e) => e.preventDefault());
    const nm = document.createElement('div'); nm.className = 'name';
    this._name = document.createElement('b'); this._info = document.createElement('span');
    this._info.setAttribute('aria-live', 'polite');
    nm.append(this._name, this._info);
    card.append(this._row('head', [pw, nm, k('source', 'mdi:import', null, 'Вход', 'two')]));

    this._top = this._row('c2 top', []);
    card.append(this._top);
    card.append(this._buildFind());
    card.append(this._buildNote());
    card.append(this._row('c3 g', [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n).concat([k('ttx', 'mdi:text-box-outline', 'Телетекст', 'TTX', 'two'), n(0), k('prech', 'mdi:swap-horizontal', 'Предыдущий канал', 'Пред.', 'two')])));
    const mid = document.createElement('div'); mid.className = 'mid';
    mid.append(this._btn(k('mute', 'mdi:volume-mute', 'Без звука', 'Без звука', 'two')), this._btn(k('list', 'mdi:format-list-bulleted', 'Список каналов', 'Список', 'two')));
    card.append(this._row('c3 g', [
      this._rock(k('volup', 'mdi:plus', 'Громче'), 'Звук', k('voldown', 'mdi:minus', 'Тише')), mid,
      this._rock(k('chup', 'mdi:chevron-up', 'Следующий канал'), 'Канал', k('chdown', 'mdi:chevron-down', 'Канал вниз'))]));
    card.append(this._row('c3 g', [k('menu', 'mdi:cog-outline', 'Меню телевизора', 'Меню', 'two'), k('home', 'mdi:home-outline', 'Главный экран'), k('guide', null, 'Программа передач', 'Гид')]));
    card.append(this._row('c3 nav', [
      k('tools', 'mdi:wrench-outline', 'Инструменты', 'Инстр.', 'two'), k('up', 'mdi:menu-up', 'Вверх', null, 'ar'), k('info', 'mdi:information-outline', 'Информация', 'Инфо', 'two'),
      k('left', 'mdi:menu-left', 'Влево', null, 'ar'), k('ok', null, null, 'ОК', 'ok'), k('right', 'mdi:menu-right', 'Вправо', null, 'ar'),
      k('back', 'mdi:undo-variant', null, 'Назад', 'two'), k('down', 'mdi:menu-down', 'Вниз', null, 'ar'), k('exit', 'mdi:exit-to-app', null, 'Выход', 'two')]));
    card.append(this._row('c4 g', [['red', 'Красная', 'A'], ['green', 'Зелёная', 'B'], ['yellow', 'Жёлтая', 'C'], ['blue', 'Синяя', 'D']].map(([c, l, t]) => k(c, null, l, t, 'clr ' + c))));
    card.append(this._row('c4 sm', [k('prev', 'mdi:skip-previous', 'Предыдущая серия или передача'), k('size', null, 'Размер картинки', 'Размер'), k('stop', 'mdi:stop', 'Стоп'), k('next', 'mdi:skip-next', 'Следующая серия или передача'),
      k('rew', 'mdi:rewind', 'Перемотка назад'), k('play', 'mdi:play', 'Воспроизвести'), k('pause', 'mdi:pause', 'Пауза'), k('ff', 'mdi:fast-forward', 'Перемотка вперёд')]));
    if (this._config.label) { const f = document.createElement('div'); f.className = 'foot'; f.textContent = this._config.label; card.append(f); }
    root.append(st, card);
    this._buildTop();
    this._update();
  }

  // ----- поиск в Lampa: у комнаты lampa: true -----
  // 1.8.0: телевизор сам не включается (нет can_turn_on, Orsay) — кнопка только пока Lampa открыта; начали набирать — не прячем
  _findShow() {
    const r = this._room, p = this._state(r.lampa_player);
    const can = !!r.lampa && (!!r.can_turn_on || !r.lampa_player || (!!p && !DEAD.includes(p.state)));
    this._find.style.display = can || (r.lampa && !this._box.hidden) ? '' : 'none';
  }

  _buildFind() {
    const d = this._find = document.createElement('div'); d.className = 'find';
    this._findBtn = this._btn({ icon: 'mdi:magnify', text: 'Поиск в Lampa' }, () => { this._findOpen(true); this._inp.focus(); });
    const box = this._box = document.createElement('div'); box.className = 'box';
    const ln = document.createElement('div'); ln.className = 'ln';
    const inp = this._inp = document.createElement('input');
    inp.type = 'text'; inp.maxLength = 120; inp.placeholder = 'Название'; inp.enterKeyHint = 'done'; inp.autocomplete = 'off';
    inp.setAttribute('aria-label', 'Что найти в Lampa');
    ['keydown', 'keyup', 'keypress'].forEach((ev) => inp.addEventListener(ev, (e) => e.stopPropagation()));   // буквы — не горячие клавиши HA
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });   // «Готово» только убирает клавиатуру
    inp.addEventListener('input', () => { this._findStop(); this._findSay('', ''); });   // печатают новое — не сворачиваем
    const go = this._go = this._btn({ text: 'Найти', cls: 'go' }, () => this._findGo(false));
    const x = this._btn({ icon: 'mdi:close', cls: 'x', label: 'Стереть или закрыть' }, () => {
      if (inp.value) { inp.value = ''; this._findStop(); this._findSay('', ''); inp.focus(); } else { inp.blur(); this._findOpen(false); }
    });
    ln.append(inp, x);
    this._st = document.createElement('div'); this._st.className = 'st'; this._st.setAttribute('aria-live', 'polite');
    this._yn = this._row('c2 yn', [
      { text: 'Да', cls: 'yes' }, { text: 'Нет', cls: 'no' }].map((x) => this._btn(x, () => (x.cls === 'yes' ? this._findGo(true) : this._findSay('', 'Фильм не трогаю')))));
    box.append(ln, go, this._st, this._yn);
    d.append(this._findBtn, box);
    this._findOpen(false);
    return d;
  }

  _findOpen(open) {
    this._findStop();
    if (open) this._noteOpen(false);   // открыто одно поле
    this._box.hidden = !open; this._findBtn.hidden = open;
    this._findShow();
    if (!open) this._inp.value = '';
    this._findSay('', '');
  }

  // ----- сообщение на экран (1.9.0): у комнаты message: notify.arctv_… -----
  // Кнопка — пока на экране Lampa (плагин на связи) или Кинозал (arctv_mode); начали писать — не прячем
  _noteCan(r = this._room) {
    if (!r.message || !this._isOn(r)) return false;
    const l = this._state(r.lampa_player), p = this._state(r.player), m = p && p.attributes && p.attributes.arctv_mode;
    return (!!l && !DEAD.includes(l.state)) || (!!m && !DEAD.includes(m));
  }

  _noteShow() { this._note.style.display = this._noteCan() || !this._nbox.hidden ? '' : 'none'; }

  _buildNote() {
    const d = this._note = document.createElement('div'); d.className = 'find';
    this._noteBtn = this._btn({ icon: 'mdi:message-text-outline', text: 'Написать сообщение' }, () => { this._findOpen(false); this._noteOpen(true); this._ninp.focus(); });
    const box = this._nbox = document.createElement('div'); box.className = 'box';
    const ln = document.createElement('div'); ln.className = 'ln';
    const inp = this._ninp = document.createElement('input');
    inp.type = 'text'; inp.maxLength = 200; inp.placeholder = 'Сообщение'; inp.enterKeyHint = 'done'; inp.autocomplete = 'off';
    inp.setAttribute('aria-label', 'Сообщение на телевизор');
    ['keydown', 'keyup', 'keypress'].forEach((ev) => inp.addEventListener(ev, (e) => e.stopPropagation()));
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
    inp.addEventListener('input', () => { this._noteStop(); this._noteSay('', ''); });
    const go = this._ngo = this._btn({ text: 'Отправить', cls: 'go' }, () => this._noteGo());
    const x = this._btn({ icon: 'mdi:close', cls: 'x', label: 'Стереть или закрыть' }, () => {
      if (inp.value) { inp.value = ''; this._noteStop(); this._noteSay('', ''); inp.focus(); } else { inp.blur(); this._noteOpen(false); }
    });
    ln.append(inp, x);
    this._nst = document.createElement('div'); this._nst.setAttribute('aria-live', 'polite');
    box.append(ln, go, this._nst);
    d.append(this._noteBtn, box);
    this._noteOpen(false);
    return d;
  }

  _noteOpen(open) {
    if (!this._nbox) return;
    this._noteStop();
    this._nbox.hidden = !open; this._noteBtn.hidden = open;
    if (!open) this._ninp.value = '';
    this._noteTint('');
    this._noteShow();
  }

  // Цвет: клавиша — выбрать, та же ещё раз — снова обычная рамка
  _noteTint(c) {
    this._tint = c && c !== this._tint ? c : '';
    this._ninp.className = this._tint ? 'c-' + this._tint : '';
    Object.keys(TINT).forEach((x) => {
      const b = this.shadowRoot.querySelector('[data-key=' + x + ']');
      if (b) b.classList.toggle('pick', x === this._tint);
    });
    this._noteSay('', '');
  }

  _noteSay(cls, text) {
    this._nst.className = 'st ' + cls;
    this._nst.textContent = text || (this._tint ? 'Рамка ' + TINT[this._tint] : 'Цвет рамки — цветными клавишами внизу');
    this._ngo.disabled = !this._ninp.value.trim() || cls === 'wait' || cls === 'good';   // двойное нажатие — одно сообщение
  }

  _noteStop() { clearTimeout(this._noteW); this._noteN = (this._noteN || 0) + 1; }

  async _noteGo() {
    const text = this._ninp.value.trim(), r = this._room;
    if (!text || !this._hass || this._ngo.disabled) return;
    this._noteStop();
    const n = this._noteN;
    this._ninp.blur();
    if (!this._noteCan(r)) { this._noteSay('bad', 'На телевизоре закрыты Lampa и Кинозал'); this._haptic('warning'); return; }
    this._noteSay('wait', 'Отправляю…');
    this._noteW = setTimeout(() => { if (n === this._noteN) { this._noteStop(); this._noteSay('bad', 'Нет ответа от Home Assistant'); } }, 15000);
    try {
      await this._hass.callService('arctv', 'send_message', this._tint ? { message: text, color: this._tint } : { message: text }, { entity_id: r.message });
      if (n !== this._noteN) return;
      this._noteStop();
      this._noteSay('good', 'Отправлено'); this._haptic('success');
      const m = this._noteN;
      this._noteW = setTimeout(() => { if (m === this._noteN) this._noteOpen(false); }, 2000);
    } catch (e) {
      if (n !== this._noteN) return;
      this._noteStop();
      this._noteSay('bad', 'Не получилось: ' + ((e && e.message) || 'ошибка'));
    }
  }

  _findSync() { this._go.disabled = !this._inp.value.trim() || this._st.classList.contains('wait'); }   // двойное нажатие — один поиск

  _findSay(cls, text) {
    this._st.className = 'st ' + cls; this._st.textContent = text;
    this._yn.style.display = cls === 'ask' ? '' : 'none';
    this._findSync();
  }

  _findStop() {
    clearTimeout(this._findW);
    this._findN = (this._findN || 0) + 1;   // ответы прежнего запроса больше не показываем
    if (this._findUnsub) { this._findUnsub(); this._findUnsub = null; }
  }

  async _findGo(force) {
    const q = this._inp.value.trim();
    if (!q || !this._hass) return;
    this._findStop();
    const n = this._findN;
    this._inp.blur();
    this._findSay('wait', 'Отправляю…');
    this._findW = setTimeout(() => { if (n === this._findN) { this._findStop(); this._findSay('bad', 'Нет ответа от Home Assistant'); } }, 135000);
    try {
      // resubscribe: false — после обрыва связи HA не должен запускать поиск ещё раз
      const off = await this._hass.connection.subscribeMessage((m) => {
        if (n !== this._findN) return;
        const f = FIND[m.status] || ['wait', m.status];
        this._findSay(f[0], f[1]);
        if (f[0] !== 'wait') { clearTimeout(this._findW); this._haptic(f[0] === 'good' ? 'success' : 'warning'); }
        if (f[0] === 'good') this._findW = setTimeout(() => { if (n === this._findN) this._findOpen(false); }, 3000);   // дальше — обычный пульт
      }, { type: 'arctv/lampa_search', media_player: this._room.media_player, query: q, force: !!force }, { resubscribe: false });
      const end = () => { try { const p = off(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* связь уже закрыта */ } };
      if (n === this._findN) this._findUnsub = end; else end();
    } catch (e) {
      if (n !== this._findN) return;
      this._findStop();
      this._findSay('bad', e && e.code === 'unknown_command' ? 'Нужна интеграция ArcTV 1.3.0' : 'Не получилось: ' + ((e && e.message) || 'ошибка'));
    }
  }

  _buildTop() {
    const list = this._room.top || [];
    this._top.textContent = '';
    this._top.style.display = list.length ? '' : 'none';
    list.forEach((t) => {
      const b = this._btn({ icon: t.icon, text: t.name }, () => {
        if (t.option) this._call('select', 'select_option', { entity_id: t.entity, option: t.option });
        else this._call('button', 'press', { entity_id: t.entity });
      });
      b._t = t;
      this._top.append(b);
    });
  }

  _select(i) {
    this._holdEnd();
    this._cur = i;
    this._msg = null;
    try { localStorage.setItem('arctv-remote-room', this._room.name); } catch (e) { /* хранилище недоступно */ }
    this._findOpen(false);
    this._noteOpen(false);
    this._buildTop();
    this._update();
  }

  _update() {
    if (!this._config || !this._name) return;
    const r = this._room, on = this._isOn();
    if (this._rooms) {
      [...this._rooms.children].forEach((b, i) => {
        const sel = i === this._cur;
        if (b._sel === sel) return;
        b._sel = sel;
        b.className = sel ? 'sel' : '';
        b.setAttribute('aria-pressed', String(sel));
        b.textContent = '';
        if (sel) { const ic = document.createElement('ha-icon'); ic.setAttribute('icon', 'mdi:check'); b.append(ic); }
        b.append(this._config.rooms[i].name);
      });
    }
    this._name.textContent = r.name;
    const inf = this._state(r.info);
    let extra = on && inf && !DEAD.includes(inf.state) ? inf.state : '';
    const ch = this._state(r.channel);   // канал — только пока открыт Кинозал (channel_app)
    if (extra && extra === r.channel_app && ch && !DEAD.includes(ch.state)) extra = ch.state;
    this._findShow(); this._noteShow();
    const film = on ? this._film(r.lampa_player) : '';
    const wait = this._waiting();
    this._power.classList.toggle('wait', !!wait);
    this._info.className = this._msg ? 'err' : film && !wait ? 'film' : '';
    this._info.textContent = this._msg || wait || film || (on ? extra || 'телевизор включён' : 'телевизор выключен');
    Object.keys(SKIP).forEach((x) => { this.shadowRoot.querySelector('[data-key=' + x + ']').disabled = !this._skip(x); });
    const mp = this._state(r.media_player), mute = this.shadowRoot.querySelector('[data-key=mute]'), muted = on && !!(mp && mp.attributes && mp.attributes.is_volume_muted);
    mute.classList.toggle('act', muted); mute.setAttribute('aria-pressed', String(muted));   // звук выключен — кнопка светится
    this._power.classList.toggle('on', on);
    this._power.setAttribute('aria-label', (on ? 'Выключить' : 'Включить') + ': удерживать полсекунды');
    [...this._top.children].forEach((b) => {
      const s = this._state(b._t.entity);
      b.disabled = !!this._hass && (!s || s.state === 'unavailable');
      b.classList.toggle('act', !!(b._t.option && s && s.state === b._t.option));
    });
  }

  _holdStart() {
    if (!this._hass || this._holdT || this._waiting()) return;   // ждём телевизор — второе нажатие не нужно
    const on = this._isOn();
    if (!on && !this._room.can_turn_on) { this._say('Включается только своим пультом'); return; }
    const target = this._room.media_player;   // комнату не сменить посреди удержания
    this._power.classList.add('hold');
    this._holdT = setTimeout(() => {
      this._holdEnd(true);
      this._haptic('success');
      this._waitFor(target, on ? 'off' : 'on');
      this._call('media_player', on ? 'turn_off' : 'turn_on', { entity_id: target });
    }, HOLD_MS);
  }

  // «включаю…» / «выключаю…» — пока телевизор не ответит (1.8.1)
  _waitFor(id, want) {
    this._waits = this._waits || {};
    clearTimeout((this._waits[id] || {}).t);
    this._waits[id] = { want, t: setTimeout(() => {
      delete this._waits[id];
      if (this._room.media_player === id) this._say('Телевизор не ответил, попробуйте ещё раз'); else this._update();
    }, WAIT_MS[want]) };
    this._msg = null;
    this._update();
  }

  _waiting() {
    const id = this._room.media_player, w = (this._waits || {})[id];
    if (!w) return '';
    if (this._isOn() === (w.want === 'on')) { clearTimeout(w.t); delete this._waits[id]; return ''; }
    return w.want === 'on' ? 'включаю…' : 'выключаю…';
  }

  _holdEnd(done) {
    if (!this._holdT) return;
    clearTimeout(this._holdT);
    this._holdT = null;
    this._power.classList.remove('hold');
    if (done !== true) this._say('Держите кнопку полсекунды', 2500);
  }

  // Чей плеер переключать: играющая Lampa, иначе играющий Кинозал; '' — переключать нечего
  _skip(name) {
    const r = this._room;
    if (!this._isOn(r)) return '';
    const id = [r.lampa_player, r.player].find((x) => { const p = this._state(x); return p && ['playing', 'paused'].includes(p.state); });
    const a = id ? this._state(id).attributes || {} : {};
    if (name === 'next' && a.arctv_mode === 'live') return '';   // прямой эфир — следующей передачи ещё нет
    return a.supported_features & SKIP[name].bit ? id : '';
  }

  _key(name) {
    const r = this._room;
    if (TINT[name] && this._nbox && !this._nbox.hidden) { this._haptic('light'); this._noteTint(name); return; }   // пишут сообщение — это цвет рамки
    if (!this._isOn(r)) { this._say('Телевизор выключен'); return; }
    if (SKIP[name]) {
      const id = this._skip(name);
      if (id) this._call('media_player', SKIP[name].service, { entity_id: id });
      return;
    }
    this._call('remote', 'send_command', { entity_id: r.remote, command: [(r.keys && r.keys[name]) || KEYS[name]] });
  }

  async _call(domain, service, data) {
    if (!this._hass) return;
    this._haptic('light');
    try { await this._hass.callService(domain, service, data); } catch (e) { const w = (this._waits || {})[data.entity_id]; if (w && /^turn_/.test(service)) { clearTimeout(w.t); delete this._waits[data.entity_id]; } this._say('Не получилось: ' + ((e && e.message) || 'ошибка')); }
  }

  _haptic(type) { this.dispatchEvent(new CustomEvent('haptic', { detail: type, bubbles: true, composed: true })); }

  _say(text, ms = 4000) {
    this._msg = text;
    clearTimeout(this._msgT);
    this._msgT = setTimeout(() => { this._msg = null; this._update(); }, ms);
    this._update();
  }
}

if (!customElements.get('arctv-remote-card')) {
  customElements.define('arctv-remote-card', ArcTVRemoteCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: 'arctv-remote-card', name: 'Пульт Samsung (комнаты)', description: 'Пульт для нескольких телевизоров Samsung, ' + VERSION });
}
