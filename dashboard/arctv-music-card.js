// Пульт для музыкальных устройств — карточка панели Home Assistant (1.7.0, 26.12.2026). Пара к arctv-remote-card.
// Питание, громкость, источник, ⏮ ⏯ ⏹ ⏭ — службы media_player; остальное — свои команды
// аппарата: адрес с «/» и короткие команды — denonavr.get_command, XML («<…») — служба из настройки app (rest_command),
// «>…» — telnet, служба из настройки telnet (shell_command).
// Команды кнопок меняются в настройке (commands) без правки кода. Описание — README.md рядом.
const VERSION = '1.7.0';
const HOLD_MS = 500;    // питание — удержанием: и включить, и выключить
const SPK_MS = 1000;    // колонки A / B — удержанием
const DEAD = ['off', 'unavailable', 'unknown', 'standby'];
const DIRECT = '/goform/formiPhoneAppDirect.xml?';
// Источники: несколько имён — каждое нажатие выбирает следующий, как на обычном пульте
const SOURCES = {
  radio: ['Internet Radio'], usb: ['Front USB', 'Rear USB'], server: ['Music Server'], tuner: ['Tuner'], analog: ['Analog In'],
  optical: ['Optical In 1', 'Optical In 2'], cd: ['CD'], bluetooth: ['Bluetooth'],
};
// Источник называет сам аппарат (GetSourceStatus) или HA — по-разному; слева их имена, справа наше
const NAMES = {
  'Media Server': 'Music Server', USB: 'Front USB', FRONTUSB: 'Front USB', USB2: 'Rear USB', REARUSB: 'Rear USB', TUNER: 'Tuner', ANALOGIN: 'Analog In',
  DIGITALIN1: 'Optical In 1', DIGITALIN2: 'Optical In 2', BLUETOOTH: 'Bluetooth', SpotifyConnect: 'Spotify',
};
const TITLES = {
  'Internet Radio': 'Интернет-радио', 'Front USB': 'USB спереди', 'Rear USB': 'USB сзади', 'Music Server': 'Сервер', Tuner: 'Тюнер', 'Analog In': 'Аналоговый вход',
  'Optical In 1': 'Оптика 1', 'Optical In 2': 'Оптика 2', Favorites: 'Избранное',
};
// Команды M-CR611, проверены на аппарате 26.12.2026. Список — каждое нажатие шлёт следующую. Нет команды — кнопка скажет об этом
const cd = (p, v) => '<cmd id="3"><name>SetBuildInCDControl</name><list><param name="' + p + '">' + v + '</param></list></cmd>';
const set = (name, v) => '<cmd id="1">' + name + '</cmd><value>' + v + '</value>';
const COMMANDS = {
  up: '>NS90', down: '>NS91', left: '>NS92', right: '>NS93', enter: '>NS94', back: '>NS92',
  eject: cd('other', 1), plus10: cd('tenkey', 10), clear: cd('tenkey', 11),
  dimmer: [3, 2, 1, 0, 4].map((v) => set('SetDimmer', v)), speaker: [1, 2, 3].map((v) => set('SetSpAB', v)),
};
COMMANDS.clock = '>CLK';
COMMANDS.sleep = ['>SLP030', '>SLP060', '>SLP090', '>SLPOFF'];
const SLEEP = ['Сон через 30 минут', 'Сон через час', 'Сон через полтора часа', 'Сон отключён'];
// CD — свой набор команд: общие ⏮ ⏯ ⏹ ⏭ Home Assistant диск не слышит
const DISC = { prev: '>BDSKIP -', next: '>BDSKIP +', stop: '>BDSTOP', shuffle: '>BDRANDOM', repeat: '>BDREPEAT' };
// Музыка по сети и USB: ⏮ ⏭ через HA аппарат пропускает
const NETP = { prev: '>NS9E', next: '>NS9D', stop: '>NS9C' };
const NETS = ['Internet Radio', 'Music Server', 'Front USB', 'Rear USB', 'Favorites'];
for (let i = 0; i < 10; i++) COMMANDS['n' + i] = cd('tenkey', i);
const SPK = { 1: 'A', 2: 'B', 3: 'A + B' };
const PLAY = { prev: 'media_previous_track', play: 'media_play_pause', stop: 'media_stop', next: 'media_next_track' };
const k = (key, icon, text, label, cls) => ({ key, icon, text, label, cls });
const n = (d, sub) => ({ key: d === '+10' ? 'plus10' : 'n' + d, text: d, sub, label: 'Цифра ' + d });

const CSS = `
:host{display:block}
@media (max-width:700px){:host{padding-top:28px}}
ha-card{max-width:300px;margin:0 auto;padding:18px 18px 24px;border:1px solid #0a0a0b;border-radius:26px 26px 40px 40px;box-sizing:border-box;color:#f2f2f2;display:flex;flex-direction:column;gap:9px;user-select:none;-webkit-user-select:none;
background:linear-gradient(90deg,rgba(0,0,0,.75),rgba(255,255,255,.07) 5%,rgba(255,255,255,0) 14%,rgba(255,255,255,0) 86%,rgba(255,255,255,.05) 95%,rgba(0,0,0,.8)),repeating-linear-gradient(0deg,rgba(255,255,255,.012) 0 1px,rgba(0,0,0,.02) 1px 2px),linear-gradient(#2b2d31,#1d1f22 40%,#17181b);
box-shadow:inset 0 1px 0 #6a6e74,inset 0 -2px 3px #000,0 6px 14px rgba(0,0,0,.6)}
button{font:inherit;font-size:11px;font-weight:500;line-height:1.15;margin:0;padding:0 2px;min-width:0;height:46px;color:#eceef0;border:1px solid #08090a;border-radius:9px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;text-align:center;white-space:pre-line;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;overflow:hidden;position:relative;
background:linear-gradient(#45494e,#2e3135 55%,#26292c);box-shadow:inset 0 1px 0 rgba(255,255,255,.28),inset 0 -2px 2px rgba(0,0,0,.35),0 2px 3px #000}
button:active{filter:brightness(1.35);transform:scale(.96)}
button:focus-visible{outline:2px solid #ffb648;outline-offset:2px}
ha-icon{--mdc-icon-size:18px;color:#c9cdd2;pointer-events:none}
.row{display:grid;gap:9px}
.c2{grid-template-columns:repeat(2,minmax(0,1fr))}.c3{grid-template-columns:repeat(3,minmax(0,1fr))}.c4{grid-template-columns:repeat(4,minmax(0,1fr))}
.g{margin-top:18px}
.devs{grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:6px;margin-bottom:6px}
.devs button{height:36px;font-size:13px;background:none;box-shadow:none;border-color:#3b3e42}
.devs .sel{background:#8a5a12;border-color:#8a5a12;color:#fff}
.nm{text-align:center;line-height:1.3}
.nm b{display:block;font-size:19px;font-weight:500}
.nm span{display:block;font-size:12px;color:#a9adb2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nm .err{color:#ff9a94;white-space:normal}
.scr{display:grid;grid-template-columns:auto minmax(0,1fr);gap:11px;align-items:center;padding:10px;border-radius:12px;background:linear-gradient(#050607,#0c0e10);border:1px solid #000;box-shadow:inset 0 2px 8px #000,0 1px 0 #4a4e53;color:#ffc772}
.scr[hidden]{display:none}
.cv{width:56px;height:56px;border-radius:7px;background:#23262a center/cover no-repeat;display:flex;align-items:center;justify-content:center}
.cv ha-icon{--mdc-icon-size:28px;color:#ffc772}
.scr p{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#b08c55}
.scr p+p{font-size:15px;font-weight:500;color:#ffc772}
.scr p+p+p{font-size:13px;font-weight:400;color:#d9a65a}
.power{background:linear-gradient(#ee5a4e,#b9291f)}
.power ha-icon{--mdc-icon-size:24px;color:#fff}
.power::after,.spk::after{content:"";position:absolute;inset:0;background:#fff;opacity:.45;transform:scaleY(0);transform-origin:bottom}
.hold::after{transform:scaleY(1);transition:transform ${HOLD_MS}ms linear}
.spk.hold::after{transition-duration:${SPK_MS}ms}
.src button,.vv>button{height:52px}
.src .act,.vv .act{color:#ffc772;box-shadow:inset 0 0 0 1px #ffb648,0 0 9px rgba(255,170,50,.28)}
.src .act ha-icon,.vv .act ha-icon{color:#ffc772}
.tr button{font-size:10px}
.tr ha-icon{--mdc-icon-size:24px;color:#ffc772}
.ab{display:flex;gap:6px;margin-top:1px}
.ab i{font-style:normal;font-size:14px;line-height:19px;width:24px;border-radius:5px;color:#8b9096;background:rgba(0,0,0,.28)}
.ab .lit{color:#1a1206;background:#ffb648;box-shadow:0 0 8px rgba(255,170,50,.6)}
.rock{grid-row:1/span 2;grid-column:3;display:flex;flex-direction:column;justify-content:space-between;border:1px solid #08090a;border-radius:9px;background:linear-gradient(#4b4f54,#2e3135 50%,#26292c);box-shadow:inset 0 1px 0 rgba(255,255,255,.28),0 2px 3px #000;overflow:hidden}
.rock button{border:0;border-radius:0;background:none;box-shadow:none;height:46px}
.rock ha-icon{--mdc-icon-size:28px;color:#fff}
.rock span{font-size:12px;text-align:center;color:#c9cdd2}
.ar{background:linear-gradient(#575c62,#3b3f44)}
.ar ha-icon{--mdc-icon-size:26px}
.ok{font-size:16px;box-shadow:inset 0 0 0 1px #9aa0a6,0 2px 3px #000}
.dg button{height:42px;font-size:19px;gap:0}
.dg small{font-size:9px;font-weight:400;color:#a9adb2;letter-spacing:.6px}
.dg .txt{font-size:13px}
.sm button{height:36px;font-size:10px}
.sm ha-icon{--mdc-icon-size:15px}
.foot{text-align:center;font-size:22px;font-weight:500;letter-spacing:.4px;margin-top:14px}
@media (prefers-reduced-motion:reduce){button:active{transform:none}}
`;

class ArcTVMusicCard extends HTMLElement {
  setConfig(config) {
    if (!config || !Array.isArray(config.devices) || !config.devices.length) throw new Error('arctv-music-card: нужен список devices');
    config.devices.forEach((d) => { if (!d.name || !d.media_player) throw new Error('arctv-music-card: у устройства нужны name и media_player'); });
    this._config = config;
    let saved = -1;
    try { saved = config.devices.findIndex((d) => d.media_player === localStorage.getItem('arctv-music-device')); } catch (e) { /* хранилище недоступно */ }
    this._cur = Math.max(0, saved);
    this._real = {};
    this._build();
  }

  set hass(hass) { this._hass = hass; this._update(); }
  getCardSize() { return 18; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  connectedCallback() { clearInterval(this._tick); this._tick = setInterval(() => this._read(), 30000); }
  disconnectedCallback() { this._holdEnd(true); this._volEnd(); clearInterval(this._tick); }

  // Громкость, «без звука», колонки, яркость — у самого аппарата: HA у этой модели их не обновляет.
  // При открытии, включении, через 0,8 с после нажатия и раз в 30 с
  async _read() {
    const d = this._dev;
    if (!this._hass || !d.app || this._reading || document.hidden || !this._isOn()) return;
    this._reading = true;
    try {
      const [domain, service] = d.app.split('.'), n = this._n;
      const ask = async (list) => {   // не больше пяти вопросов сразу — иначе аппарат отвечает ошибкой
        const r = await this._hass.callWS({ type: 'call_service', domain, service, return_response: true, service_data: { page: 'AppCommand.xml', body: list.map((x) => '<cmd id="1">' + x + '</cmd>').join('') } });
        const p = String((r && r.response && r.response.content) || '').split('</cmd>');
        return p.length === list.length + 1 && d === this._dev && n === this._n ? p : null;   // n — пока читали, ничего не нажимали
      };
      const num = (x, t) => { const m = new RegExp('<' + t + '>\\s*(\\d+)').exec(x || ''); return m ? +m[1] : undefined; };
      const p = await ask(['GetVolumeLevel', 'GetMuteStatus', 'GetSpABStatus', 'GetDimmer', 'GetToneControl']);
      if (p) {
        Object.assign(this._real, { vol: num(p[0], 'dispvalue'), mute: /<mute>\s*on/i.test(p[1]), spk: num(p[2], 'value'), dim: num(p[3], 'value'), bass: num(p[4], 'bassboost') });
        this._update();
      }
      const q = p && await ask(['GetSourceStatus', 'GetCDStatus', 'GetNetAudioStatus']);
      if (q) {
        const one = (x, re) => { const m = re.exec(x); if (!m) return ''; const t = document.createElement('textarea'); t.innerHTML = m[1].replace(/&amp;/g, '&'); return t.value.trim(); };
        const name = one(q[0], /<source>([^<]*)/), net = (id) => one(q[2], new RegExp('id="' + id + '"[^>]*>([^<]*)'));
        Object.assign(this._real, { src: NAMES[name] || name, disc: one(q[1], /<playstatus>\s*(\w+)/), track: num(q[1], 'trackno'),
          net: one(q[2], /<playstatus>([^<]*)/).toLowerCase(), title: net('track'), artist: net('artist'), album: net('album') });
        this._update();
      }
    } catch (e) { /* не ответил — оставить как было */ }
    this._reading = false;
  }
  _changed(x, ms = 800) { this._n = (this._n || 0) + 1; Object.assign(this._real, x); this._update(); clearTimeout(this._readT); this._readT = setTimeout(() => this._read(), ms); }

  get _dev() { return this._config.devices[this._cur]; }
  _state(id) { return id && this._hass ? this._hass.states[id] : undefined; }
  _busy(id) { const s = this._state(id); return !!s && ['playing', 'paused', 'buffering'].includes(s.state); }
  _isOn() { const s = this._state(this._dev.media_player); return !!s && !DEAD.includes(s.state); }

  _btn({ key, icon, text, sub, label, cls }, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    if (cls) b.className = cls;
    if (sub) { const s = document.createElement('small'); s.textContent = sub; b.append(s); }
    if (icon) { const i = document.createElement('ha-icon'); i.setAttribute('icon', icon); b.append(i); }
    if (text) b.append(text);
    if (label) b.setAttribute('aria-label', label);
    if (key) b.dataset.key = key;
    if (onClick !== null) b.addEventListener('click', onClick || (() => this._key(key)));
    return b;
  }

  _row(cls, items) {
    const d = document.createElement('div');
    d.className = 'row ' + cls;
    items.forEach((x) => d.append(x instanceof Node ? x : this._btn(x)));
    return d;
  }

  // Удержание «+» / «−» — громкость меняется дальше, пока держат (не дольше 6 с)
  _vol(key, icon, label) {
    const b = this._btn(k(key, icon, null, label), null);
    b.addEventListener('pointerdown', (e) => { if (e.button === 0 || e.pointerType !== 'mouse') this._volStart(key); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, () => this._volEnd()));
    b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this._key(key); } });
    b.addEventListener('contextmenu', (e) => e.preventDefault());
    return b;
  }
  _volStart(key) {
    this._volEnd();
    this._key(key);
    if (!this._isOn()) return;
    let left = 24;
    this._volW = setTimeout(() => { this._volT = setInterval(() => { if (left-- > 0) this._key(key); else this._volEnd(); }, 250); }, 500);
  }
  _volEnd() { clearTimeout(this._volW); clearInterval(this._volT); }

  _build() {
    const root = this.shadowRoot || this.attachShadow({ mode: 'open' });
    root.textContent = '';
    const st = document.createElement('style'); st.textContent = CSS;
    const card = document.createElement('ha-card');
    this._devs = null;
    if (this._config.devices.length > 1) {
      this._devs = this._row('devs', this._config.devices.map((d, i) => this._btn({ text: d.label || d.name }, () => this._select(i))));
      card.append(this._devs);
    }
    const nm = document.createElement('div'); nm.className = 'nm';
    this._name = document.createElement('b'); this._info = document.createElement('span'); this._info.setAttribute('aria-live', 'polite');
    nm.append(this._name, this._info);
    card.append(nm);

    const scr = this._scr = document.createElement('div'); scr.className = 'scr'; scr.hidden = true;
    this._cover = document.createElement('div'); this._cover.className = 'cv';
    const tx = document.createElement('div');
    this._lines = [0, 1, 2].map(() => { const p = document.createElement('p'); tx.append(p); return p; });
    scr.append(this._cover, tx);
    card.append(scr);

    const pw = this._power = this._btn({ icon: 'mdi:power', label: 'Питание', cls: 'power' }, null);
    this._holdable(pw, () => this._holdStart());
    card.append(this._row('c4', [k('eject', 'mdi:eject', 'Лоток'), k('sleep', 'mdi:sleep', 'Сон'), k('clock', 'mdi:clock-outline', 'Часы'), pw]));

    card.append(this._row('c3 src g', [k('radio', 'mdi:web', 'Интернет-\nрадио'), k('usb', 'mdi:usb', 'USB'), k('server', 'mdi:server-network', 'Музыкальные\nсерверы'),
      k('tuner', 'mdi:radio-tower', 'Тюнер'), k('analog', 'mdi:audio-input-rca', 'Аналоговый\nвход'), k('optical', 'mdi:toslink', 'Оптический\nвход')]));
    card.append(this._row('c2 src', [k('cd', 'mdi:disc', 'CD'), k('bluetooth', 'mdi:bluetooth', 'Bluetooth')]));
    const spk = this._btn(k('speaker', null, 'Колонки\nA / B', 'Колонки: удерживать секунду', 'spk'), null);
    this._holdable(spk, () => this._hold(spk, SPK_MS, 'секунду', () => this._key('speaker')));
    card.append(this._row('c3 tr g', [k('prev', 'mdi:skip-previous', 'Канал −', 'Предыдущая запись или канал'), k('play', 'mdi:play-pause', null, 'Воспроизведение или пауза'), k('next', 'mdi:skip-next', 'Канал +', 'Следующая запись или канал'),
      spk, k('stop', 'mdi:stop', null, 'Стоп'), k('volab', null, 'Громкость\nA / B')]));
    const rock = document.createElement('div'), cap = document.createElement('span');
    rock.className = 'rock'; cap.textContent = 'Громк.';
    rock.append(this._vol('volup', 'mdi:plus', 'Громче'), cap, this._vol('voldown', 'mdi:minus', 'Тише'));
    card.append(this._row('c3 vv g', [k('favadd', 'mdi:star-plus-outline', 'Добавить в\nизбранное'), k('tone', null, 'Бас /\nтембр'), rock, k('fav', 'mdi:star', 'Избранное'), k('mute', 'mdi:volume-mute', 'Без звука')]));
    card.append(this._row('c3 g', [
      k('queue', 'mdi:playlist-music', 'Очередь'), k('up', 'mdi:menu-up', 'Частота +', 'Вверх, частота выше', 'ar'), k('option', null, 'Опции /\nпрограмма'),
      k('left', 'mdi:menu-left', null, 'Влево', 'ar'), k('enter', null, 'ENTER', null, 'ok'), k('right', 'mdi:menu-right', null, 'Вправо', 'ar'),
      k('back', 'mdi:undo-variant', 'Назад'), k('down', 'mdi:menu-down', 'Частота −', 'Вниз, частота ниже', 'ar'), k('setup', 'mdi:cog', 'Настройки')]));
    card.append(this._row('c3 dg g', [n('1', '. @ /'), n('2', 'ABC'), n('3', 'DEF'), n('4', 'GHI'), n('5', 'JKL'), n('6', 'MNO'), n('7', 'PQRS'), n('8', 'TUV'), n('9', 'WXYZ'),
      n('+10', 'a / A'), n('0', 'пробел'), k('clear', null, 'Стереть', null, 'txt')]));
    card.append(this._row('c4 sm g', [k('shuffle', 'mdi:shuffle-variant', 'Случайно'), k('repeat', 'mdi:repeat', 'Повтор'), k('dimmer', 'mdi:brightness-6', 'Яркость'), k('info', 'mdi:information-outline', 'Инфо')]));
    this._foot = document.createElement('div'); this._foot.className = 'foot';
    card.append(this._foot);
    root.append(st, card);
    this._spkBtn = root.querySelector('[data-key=speaker]');
    const ab = document.createElement('span'); ab.className = 'ab';
    this._spkAB = ['A', 'B'].map((x) => { const i = document.createElement('i'); i.textContent = x; ab.append(i); return i; });
    this._spkBtn.textContent = 'Колонки'; this._spkBtn.append(ab);
    this._update();
  }

  _select(i) {
    this._holdEnd(true); this._volEnd();
    this._cur = i; this._msg = null; this._real = {}; this._was = false;
    try { localStorage.setItem('arctv-music-device', this._dev.media_player); } catch (e) { /* хранилище недоступно */ }
    this._update();
  }

  // Что показывать и чем управлять: музыка из HA (player), если она идёт, иначе сам аппарат
  _active() { return this._busy(this._dev.player) ? this._dev.player : this._dev.media_player; }

  _update() {
    if (!this._config || !this._name) return;
    const d = this._dev, on = this._isOn(), s = this._state(d.media_player), a = (s && s.attributes) || {};
    if (this._devs) [...this._devs.children].forEach((b, i) => { b.className = i === this._cur ? 'sel' : ''; b.setAttribute('aria-pressed', String(i === this._cur)); });
    this._name.textContent = d.name;
    this._foot.textContent = d.label || ''; this._foot.style.display = d.label ? '' : 'none';
    if (on && (!this._was || this._src !== a.source)) { this._was = true; this._src = a.source; clearTimeout(this._readS); this._readS = setTimeout(() => this._read(), 300); } else if (!on) { this._was = false; this._real = {}; }
    const src = on ? this._source(a) : '';
    const lv = this._real.vol !== undefined ? this._real.vol : a.volume_level != null ? Math.round(a.volume_level * 100) : null, muted = on && this._muted(), spk = this._real.spk;
    const R = this._real, disc = src === 'CD' && R.disc ? { PLAY: R.track ? 'трек ' + R.track : 'играет', PAUSE: 'пауза', STOP: 'стоп' }[R.disc] || '' : '';
    const vol = on && lv != null ? muted ? 'без звука' : 'громкость ' + lv : '';
    this.shadowRoot.querySelector('[data-key=mute]').classList.toggle('act', muted);
    this.shadowRoot.querySelector('[data-key=tone]').classList.toggle('act', on && !!R.bass);   // усиление баса включено
    [1, 2].forEach((x) => this._spkAB[x - 1].classList.toggle('lit', spk === x || spk === 3));   // рабочие колонки светятся
    this._spkBtn.setAttribute('aria-label', 'Колонки' + (SPK[spk] ? ', включены ' + SPK[spk] : ' A / B'));
    this._info.className = this._msg ? 'err' : '';
    this._info.textContent = this._msg || (!s || s.state === 'unavailable' ? 'нет связи' : on ? [TITLES[src] || src, disc, vol].filter(Boolean).join(' · ') || 'включён' : 'выключен');

    const act = this._active(), p = this._state(act), pa = (p && p.attributes) || {}, mine = act !== d.player && NETS.includes(src) && ['play', 'pause'].includes(R.net) && !!R.title, show = mine || (this._busy(act) && !!pa.media_title && (act === d.player || !d.app));
    this._scr.hidden = !show;
    if (show) {
      const m = mine ? { t: R.title, a: R.artist, who: R.album || TITLES[src] || src, paused: R.net === 'pause' } : null;
      const who = act === d.player ? (pa.media_album_name || '').trim() || 'Музыка из HA' : TITLES[src] || src;
      (m ? [m.who + (m.paused ? ' · пауза' : ''), m.t, m.a] : [who + (p.state === 'paused' ? ' · пауза' : ''), pa.media_title, pa.media_artist || '']).forEach((t, i) => { this._lines[i].textContent = t; });
      const pic = m ? '' : pa.entity_picture_local || pa.entity_picture || '';
      if (pic !== this._pic) {
        this._pic = pic;
        this._cover.textContent = '';
        this._cover.style.backgroundImage = pic ? 'url("' + String(this._hass.hassUrl ? this._hass.hassUrl(pic) : pic).replace(/["\\\n]/g, encodeURIComponent) + '")' : '';
        if (!pic) { const i = document.createElement('ha-icon'); i.setAttribute('icon', 'mdi:music-note'); this._cover.append(i); }
      }
    }
    Object.keys(SOURCES).forEach((x) => this.shadowRoot.querySelector('[data-key=' + x + ']').classList.toggle('act', !!src && this._sources(x).includes(src)));
    this._power.classList.toggle('on', on);
    this._power.setAttribute('aria-label', (on ? 'Выключить' : 'Включить') + ': удерживать полсекунды');
  }

  _source(a) { const x = this._real.src || a.source || ''; return NAMES[x] || x; }
  _muted() { const s = this._state(this._dev.media_player); return this._real.mute !== undefined ? this._real.mute : !!(s && s.attributes.is_volume_muted); }
  _sources(key) { const x = (this._dev.sources || {})[key]; return x ? [].concat(x) : SOURCES[key]; }

  _key(key) {
    const d = this._dev, id = d.media_player, s = this._state(id), a = (s && s.attributes) || {}, own = this._busy(d.player);
    const cmd = d.commands && key in d.commands ? d.commands[key] : undefined;   // настройка важнее встроенного
    if (!this._isOn() && !(own && PLAY[key])) { this._say((d.label || d.name) + ' выключен'); return; }
    if (cmd) { this._send(cmd, key); return; }
    const R = this._real;
    if (key === 'speaker' && d.app) {   // A → B → A + B
      const v = SPK[R.spk] ? R.spk % 3 + 1 : 1;
      this._send(set('SetSpAB', v), key); this._changed({ spk: v });
      return;
    }
    const src = this._source(a);
    if (src === 'CD' && d.telnet && !own && (DISC[key] || key === 'play')) {
      if (key === 'play') { const go = R.disc !== 'PLAY'; this._send(go ? '>BDPLAY' : '>BDPAUSE', key); this._changed({ disc: go ? 'PLAY' : 'PAUSE' }, 2500); }
      else { this._send(DISC[key], key); this._changed({}, 2500); }
      return;
    }
    if (NETS.includes(src) && d.telnet && !own && (NETP[key] || key === 'play')) {
      if (key === 'play') { const go = R.net !== 'play'; this._send(go ? '>NS9A' : '>NS9B', key); this._changed({ net: go ? 'play' : 'pause' }, 3000); }
      else { this._send(NETP[key], key); this._changed({}, 3000); }
      return;
    }
    if (key === 'server' && d.telnet) {   // источник «Music Server» через HA не включается
      this._send('>SISERVER', key); this._changed({ src: 'Music Server', title: '' }, 4000);
      return;
    }
    if (key === 'tone' && d.telnet) {
      const v = R.bass ? 0 : 1;
      this._send('>PSSDB ' + (v ? 'ON' : 'OFF'), key); this._changed({ bass: v }, 2500);
      this._say(v ? 'Усиление баса включено' : 'Усиление баса выключено', 2500);
      return;
    }
    if (key === 'dimmer' && d.app && R.dim !== undefined) {
      const v = (R.dim + 4) % 5;
      this._send(set('SetDimmer', v), key); this._changed({ dim: v });
      return;
    }
    if (SOURCES[key]) {
      const list = this._sources(key), to = list[(list.indexOf(src) + 1) % list.length];   // тот же ещё раз — второй вход
      this._call('media_player', 'select_source', { entity_id: id, source: to }); this._changed({ src: to, title: '' }, 4000);
    } else if (PLAY[key]) this._call('media_player', PLAY[key], { entity_id: this._active() });
    else if (key === 'volup' || key === 'voldown') this._call('media_player', key === 'volup' ? 'volume_up' : 'volume_down', { entity_id: id }),
      this._changed(R.vol === undefined ? {} : { vol: Math.max(0, R.vol + (key === 'volup' ? 1 : -1)) });
    else if (key === 'mute') { const m = !this._muted(); this._call('media_player', 'volume_mute', { entity_id: id, is_volume_muted: m }); this._changed({ mute: m }); }
    else if (own && key === 'shuffle') this._call('media_player', 'shuffle_set', { entity_id: d.player, shuffle: !this._state(d.player).attributes.shuffle });
    else if (own && key === 'repeat') {
      const r = ['off', 'all', 'one'];
      this._call('media_player', 'repeat_set', { entity_id: d.player, repeat: r[(r.indexOf(this._state(d.player).attributes.repeat) + 1) % 3] });
    } else if (COMMANDS[key] && cmd === undefined) this._send(COMMANDS[key], key);
    else this._say('Команда для этой кнопки ещё не подобрана');
  }

  _send(cmd, key) {
    const d = this._dev;
    if (Array.isArray(cmd)) { const at = this._at || (this._at = {}), i = d.media_player + key; at[i] = ((at[i] === undefined ? -1 : at[i]) + 1) % cmd.length; cmd = cmd[at[i]]; if (key === 'sleep' && cmd[0] === '>') this._say(SLEEP[at[i]] || cmd.slice(1), 3000); }
    const x = String(cmd);
    if (x[0] === '>') {
      if (!d.telnet) { this._say('Для этой кнопки нужна служба telnet в настройке карточки'); return; }
      const [dom, srv] = d.telnet.split('.');
      this._call(dom, srv, { cmd: x.slice(1) });
    } else if (x[0] === '<') {
      if (!d.app) { this._say('Для этой кнопки нужна служба app в настройке карточки'); return; }
      const [dom, srv] = d.app.split('.');
      this._call(dom, srv, { page: x.includes('<name>') ? 'AppCommand0300.xml' : 'AppCommand.xml', body: x });
    } else this._call('denonavr', 'get_command', { entity_id: d.media_player, command: x[0] === '/' ? x : DIRECT + encodeURIComponent(x) });
  }

  // Кнопка срабатывает только удержанием: start — начать, отпустили раньше — отмена
  _holdable(b, start) {
    b.addEventListener('pointerdown', (e) => { if (e.button === 0 || e.pointerType !== 'mouse') start(); });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((ev) => b.addEventListener(ev, () => this._holdEnd()));
    b.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) start(); });
    b.addEventListener('keyup', () => this._holdEnd());
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  _hold(b, ms, how, run) {
    if (!this._hass || this._holdT) return;
    this._holdB = b; this._holdHow = how;
    b.classList.add('hold');
    this._holdT = setTimeout(() => { this._holdEnd(true); this._haptic('success'); run(); }, ms);
  }
  _holdStart() {
    const id = this._dev.media_player, on = this._isOn();   // что делать — решает состояние в начале нажатия
    this._hold(this._power, HOLD_MS, 'полсекунды', () => {
      if (!on) this._say('включаю…', 6000);
      this._call('media_player', on ? 'turn_off' : 'turn_on', { entity_id: id });
    });
  }

  _holdEnd(done) {
    if (!this._holdT) return;
    clearTimeout(this._holdT);
    this._holdT = null;
    this._holdB.classList.remove('hold');
    if (done !== true) this._say('Держите кнопку ' + this._holdHow, 2500);
  }

  async _call(domain, service, data) {
    if (!this._hass) return;
    this._haptic('light');
    try { await this._hass.callService(domain, service, data); } catch (e) { this._say('Не получилось: ' + ((e && e.message) || 'ошибка')); }
  }

  _haptic(type) { this.dispatchEvent(new CustomEvent('haptic', { detail: type, bubbles: true, composed: true })); }

  _say(text, ms = 4000) {
    this._msg = text;
    clearTimeout(this._msgT);
    this._msgT = setTimeout(() => { this._msg = null; this._update(); }, ms);
    this._update();
  }
}

if (!customElements.get('arctv-music-card')) {
  customElements.define('arctv-music-card', ArcTVMusicCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: 'arctv-music-card', name: 'Пульт музыки', description: 'Пульт для музыкальных устройств, ' + VERSION });
}
