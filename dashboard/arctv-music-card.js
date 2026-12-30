// Пульт для музыкальных устройств — карточка панели Home Assistant (1.15.0, 30.12.2026). Пара к arctv-remote-card.
// Питание, громкость, источник, ⏮ ⏯ ⏹ ⏭ — службы media_player; остальное — свои команды
// аппарата: адрес с «/» и короткие команды — denonavr.get_command, XML («<…») — служба из настройки app (rest_command),
// «>…» — telnet, служба из настройки telnet (shell_command).
// Команды кнопок меняются в настройке (commands) без правки кода. Описание — README.md рядом.
const VERSION = '1.15.0';
const HOLD_MS = 500;    // питание (и включить, и выключить) «Стоп» и «Инфо» — удержанием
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
  'Media Server': 'Music Server', USB: 'Front USB', FRONTUSB: 'Front USB', USB2: 'Rear USB', REARUSB: 'Rear USB', 'USB/iPod': 'Front USB', TUNER: 'Tuner', ANALOGIN: 'Analog In',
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
// «Случайно» и «Повтор» на сервере и USB: выключить, песня, всё (проверено на сервере 26.12)
const REPS = { OFF: ['>NS9J', 'Повтор выключен'], ONE: ['>NS9H', 'Повтор песни'], ALL: ['>NS9I', 'Повтор всего'] };
const NETS = ['Internet Radio', 'Music Server', 'Front USB', 'Rear USB', 'Favorites'];
for (let i = 0; i < 10; i++) COMMANDS['n' + i] = cd('tenkey', i);
const SPK = { 1: 'A', 2: 'B', 3: 'A + B' };
const PLAY = { prev: 'media_previous_track', play: 'media_play_pause', stop: 'media_stop', next: 'media_next_track' };
// Серые, если в настройке карточки нет ни radio, ни своей команды (commands)
const OFF = ['favadd', 'fav'];

// ----- музыка с NAS -----
// Старые теги в cp1251 сервер показывает как «Àãàòà Êðèñòè» — вернуть русские буквы. Björk и Motörhead не трогать: там таких букв мало
const fix = (t) => {
  t = String(t || '');
  const hi = (t.match(/[À-ÿ¨¸]/g) || []).length, all = (t.match(/[A-Za-zÀ-ÿ¨¸]/g) || []).length;
  if (hi < 3 || hi / all < 0.5 || /[А-яЁё]/.test(t)) return t;
  return t.replace(/[À-ÿ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x350)).replace(/¨/g, 'Ё').replace(/¸/g, 'ё').replace(/¹/g, '№');
};
// Поиск на сервере различает большие и малые русские буквы и не знает старых тегов — спросить все написания
const words = (q) => {
  q = q.replace(/["\\]/g, ' ').trim();
  if (!/[А-яЁё]/.test(q)) return [q];
  const v = [q, q.toLowerCase(), q[0].toUpperCase() + q.slice(1).toLowerCase(), q.toUpperCase()];
  return [...new Set([...v, ...v.map((x) => [...x].map((c) => (c >= 'А' && c <= 'я' ? String.fromCharCode(c.charCodeAt(0) - 0x350) : c === 'ё' ? '¸' : c === 'Ё' ? '¨' : c)).join(''))])];
};
const FOUND = [['Исполнители', 'object.container.person'], ['Альбомы', 'object.container.album'], ['Песни', 'object.item.audioItem']];
const plain = (t) => String(t || '').replace(/^[#\s]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
const PAGE = 100, SONGS = 1000;
const songs = (n) => { const d = n % 10, h = n % 100; return n + (d === 1 && h !== 11 ? ' песня' : d > 1 && d < 5 && (h < 12 || h > 14) ? ' песни' : ' песен'); };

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
.scr p{min-height:1.25em;line-height:1.25}
.scr>*{transition:opacity .4s}
.scr[hidden]{display:none}
.scr.off>*{opacity:0}   /* погас, но место держит — кнопки не прыгают */
.cv{width:56px;height:56px;border-radius:7px;background:#23262a center/cover no-repeat;display:flex;align-items:center;justify-content:center}
.cv ha-icon{--mdc-icon-size:28px;color:#ffc772}
.scr p{margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:#b08c55}
.scr p+p{font-size:15px;font-weight:500;color:#ffc772}
.scr p+p+p{font-size:13px;font-weight:400;color:#d9a65a}
.power{background:linear-gradient(#ee5a4e,#b9291f)}
.power ha-icon{--mdc-icon-size:24px;color:#fff}
.power::after,.spk::after,.stp::after,.inf::after{content:"";position:absolute;inset:0;background:#fff;opacity:.45;transform:scaleY(0);transform-origin:bottom}
.hold::after{transform:scaleY(1);transition:transform ${HOLD_MS}ms linear}
.spk.hold::after{transition-duration:${SPK_MS}ms}
.src button,.vv>button{height:52px}
.act{color:#ffc772;box-shadow:inset 0 0 0 1px #ffb648,0 0 9px rgba(255,170,50,.28)}
.act ha-icon,.tr .act ha-icon{color:#ffc772}
.tr button{font-size:10px}
.tr ha-icon{--mdc-icon-size:24px;color:#fff}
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
button:disabled{opacity:.34;cursor:default;filter:none;transform:none}
dialog{box-sizing:border-box;width:100vw;max-width:100vw;height:100vh;height:100dvh;max-height:none;margin:0;padding:0;border:0;color:#f2f2f2;background:#17181b}
dialog[open]{display:flex;flex-direction:column}
@media (min-width:700px){dialog{width:480px;height:86vh;margin:auto;border-radius:18px;border:1px solid #3b3e42}}
dialog::backdrop{background:rgba(0,0,0,.65)}
dialog button{background:none;border:0;box-shadow:none;height:auto;border-radius:10px}
.hd{display:flex;align-items:center;gap:4px;padding:calc(8px + env(safe-area-inset-top)) 8px 8px}
.hd button{width:46px;height:46px;flex:none}
.hd ha-icon{--mdc-icon-size:26px;color:#fff}
.hd b{flex:1;min-width:0;font-size:19px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fd{display:flex;align-items:center;gap:8px;margin:0 14px 10px;padding:0 12px;height:46px;border-radius:12px;background:#2a2d31;flex:none}
.fd input{flex:1;min-width:0;font:inherit;font-size:16px;color:#fff;background:none;border:0;outline:0;user-select:text;-webkit-user-select:text}
.fd input::placeholder{color:#a9adb2}
.fd:focus-within{box-shadow:0 0 0 2px #ffb648}
.ls{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:0 8px calc(16px + env(safe-area-inset-bottom))}
.ls h3{margin:14px 8px 6px;font-size:14px;font-weight:500;color:#ffc772}
.it{display:flex;align-items:center;gap:2px}
dialog .it>button{flex-direction:row;justify-content:flex-start;gap:13px;flex:1;min-width:0;min-height:64px;padding:6px 8px;text-align:left;font-weight:400}
dialog .it .pl{flex:none;width:52px;justify-content:center;padding:0}
.it .pl ha-icon{--mdc-icon-size:28px;color:#ffc772}
.it .im{width:50px;height:50px;flex:none;border-radius:7px;background:#2a2d31 center/cover no-repeat;display:flex;align-items:center;justify-content:center;font-size:15px;color:#a9adb2}
.it .im ha-icon{--mdc-icon-size:25px}
.it .tx{min-width:0;font-size:16px;line-height:1.25;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;overflow-wrap:anywhere}
.now .tx,.now .im{color:#ffc772}
.big{display:flex;gap:14px;align-items:center;padding:4px 8px 14px}
.big .im{width:124px;height:124px;flex:none;border-radius:12px;background:#2a2d31 center/cover no-repeat;display:flex;align-items:center;justify-content:center}
.big .im ha-icon{--mdc-icon-size:52px}
.big div+div{flex:1;min-width:0;display:flex;flex-direction:column;gap:9px}
.big p{margin:0;font-size:13px;color:#a9adb2}
dialog .big button{flex-direction:row;gap:8px;height:46px;font-size:15px;background:#3a3d42}
dialog .big .go{background:#ffb648;color:#1a1206}
.big ha-icon{color:inherit}
dialog .big .on{color:#ffc772;box-shadow:inset 0 0 0 2px #ffb648}
.nt{padding:26px 16px;text-align:center;font-size:15px;color:#a9adb2}
.im.lg{background-size:contain;background-color:#fff}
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

  set hass(hass) { this._hass = hass; this._follow(); this._update(); }
  getCardSize() { return 18; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  // Открыта старая страница, а в HA уже новая версия карточки — перезагрузить (один раз на версию)
  async _fresh() {
    try {
      const r = (await this._hass.callWS({ type: 'lovelace/resources' })).find((x) => x.url.includes('arctv-music-card.js')), v = r && (/[?&]v=([\d.]+)/.exec(r.url) || [])[1];
      if (!v || v === VERSION || sessionStorage.getItem('arctv-music-v') === v) return;
      sessionStorage.setItem('arctv-music-v', v);
      this._reload();
    } catch (e) { /* в другой раз */ }
  }
  _reload() { location.reload(); }

  connectedCallback() {
    if (!this._vis) this._vis = () => { if (!document.hidden && this._hass) { this._fresh(); this._read(); } };
    document.addEventListener('visibilitychange', this._vis);
    this._follow(); clearInterval(this._tick); this._tick = setInterval(() => this._read(), 30000); }
  disconnectedCallback() { document.removeEventListener('visibilitychange', this._vis); this._holdEnd(true); this._volEnd(); clearInterval(this._tick); this._unfollow(); if (this._dlg) this._dlg.close(); }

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
      const q = p && await ask(['GetSourceStatus', 'GetCDStatus', 'GetNetAudioStatus', 'GetTunerStatus']);
      if (q) {
        const one = (x, re) => { const m = re.exec(x); if (!m) return ''; const t = document.createElement('textarea'); t.innerHTML = m[1].replace(/&amp;/g, '&'); return t.value.trim(); };
        const name = one(q[0], /<source>([^<]*)/), net = (id) => one(q[2], new RegExp('id="' + id + '"[^>]*>([^<]*)'));
        Object.assign(this._real, { src: NAMES[name] || name, disc: one(q[1], /<playstatus>\s*(\w+)/), track: num(q[1], 'trackno'),
          cdRep: one(q[1], /<repeat>([^<]*)/), cdShf: one(q[1], /<shuffle>([^<]*)/), netRep: one(q[2], /<repeat>([^<]*)/), netShf: one(q[2], /<shuffle>([^<]*)/),
          net: one(q[2], /<playstatus>([^<]*)/).toLowerCase(), title: net('track'), artist: net('artist'), album: net('album'),
          band: one(q[3], /<band>([^<]*)/), freq: parseFloat(one(q[3], /<frequency>([^<]*)/)) || 0, stn: one(q[3], /<name>([^<]*)/), dab: one(q[3], /<freqblock>([^<]*)/) });
        this._update();
      }
    } catch (e) { /* не ответил — оставить как было */ }
    this._reading = false;
  }
  _changed(x, ms = 800) { this._n = (this._n || 0) + 1; Object.assign(this._real, x); this._update(); clearTimeout(this._readT); this._readT = setTimeout(() => this._read(), ms); }

  get _dev() { return this._config.devices[this._cur]; }
  _state(id) { return id && this._hass ? this._hass.states[id] : undefined; }
  _busy(id) { const s = this._state(id); return !!s && ['playing', 'paused', 'buffering'].includes(s.state); }
  _isOn() { const s = this._state(this._dev.media_player); return (!!s && !DEAD.includes(s.state)) || (this._list() && !this._q.paused); }   // музыку с NAS аппарат начинает раньше, чем HA заметит включение
  // Играет список с NAS или он на паузе. Пауза — только у включённого аппарата на «Музыкальном сервере», когда на нём не играет другое (решено 26.12)
  _list() {
    const q = this._q, s = this._state(this._dev.media_player);
    if (!q || !q.on) return false;
    const z = this._state(this._dev.dlna), busy = this._busy(this._dev.dlna);
    return q.paused ? !(z && ['playing', 'buffering'].includes(z.state)) && !!s && !DEAD.includes(s.state) && this._source(s.attributes) === 'Music Server' && this._real.net !== 'play' : busy;
  }

  // Список песен держит интеграция ArcTV — следить за ним
  _follow() {
    const id = this._dev && this._dev.dlna, c = this._hass && this._hass.connection;
    if (c && c !== this._conn && c.addEventListener) {   // связь прервалась и вернулась (HA перезапущен, телефон спал) — следить заново
      this._conn = c;
      c.addEventListener('ready', () => { if (c !== this._conn) return; this._fun = null; this._fid = ''; this._follow(); this._fresh(); });
    }
    if (!c || !this.isConnected || (this._fid || '') === (id || '')) return;
    this._unfollow();
    if (!id) return;
    this._fid = id;
    const sub = c.subscribeMessage((q) => { if (this._fid === id) { this._q = q; this._update(); this._mark(); } }, { type: 'arctv/music/subscribe', media_player: id }, { resubscribe: false });
    this._fun = sub;
    sub.catch(() => { if (this._fun === sub) { this._fun = null; clearTimeout(this._fw); this._fw = setTimeout(() => { if (this._fid === id && !this._fun) { this._fid = ''; this._follow(); } }, 15000); } });   // интеграция ещё не готова
  }
  _unfollow() { const f = this._fun; this._fun = null; this._fid = ''; this._q = null; if (f) f.then((off) => off()).catch(() => {}); }
  async _ws(cmd, v) {
    this._haptic('light');
    try { const r = await this._hass.callWS(Object.assign({ type: 'arctv/music/cmd', media_player: this._dev.dlna, cmd }, v === undefined ? {} : { v })); if (!r.ok && cmd === 'next') this._say('Это последняя песня'); }
    catch (e) { this._say('Не получилось: ' + ((e && e.message) || 'ошибка')); }
  }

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

    const scr = this._scr = document.createElement('div'); scr.className = 'scr off'; scr.hidden = true;   // откроет _update: аппарат включён и экранчик не закрыт кнопкой «Инфо»
    this._cover = document.createElement('div'); this._cover.className = 'cv';
    const tx = document.createElement('div');
    this._lines = [0, 1, 2].map(() => { const p = document.createElement('p'); tx.append(p); return p; });
    scr.append(this._cover, tx);
    card.append(scr);

    const pw = this._power = this._btn({ icon: 'mdi:power', label: 'Питание', cls: 'power' }, null);
    this._holdable(pw, () => this._holdStart());
    card.append(this._row('c4', [k('eject', 'mdi:eject', 'Лоток'), k('clock', 'mdi:clock-outline', 'Часы'), k('dimmer', 'mdi:brightness-6', 'Яркость'), pw]));

    card.append(this._row('c3 src g', [k('radio', 'mdi:web', 'Интернет-\nрадио'), k('usb', 'mdi:usb', 'USB'), k('server', 'mdi:server-network', 'Музыкальные\nсерверы'),
      k('tuner', 'mdi:radio-tower', 'Тюнер'), k('analog', 'mdi:audio-input-rca', 'Аналоговый\nвход'), this._btn(k('music', 'mdi:playlist-music', 'Музыка'), () => this._open())]));
    card.append(this._row('c3 src', [k('cd', 'mdi:disc', 'CD'), k('bluetooth', 'mdi:bluetooth', 'Bluetooth'), k('optical', 'mdi:toslink', 'Оптический\nвход')]));
    const spk = this._btn(k('speaker', null, 'Колонки\nA / B', 'Колонки: удерживать секунду', 'spk'), null);
    this._holdable(spk, () => this._hold(spk, SPK_MS, 'секунду', () => this._key('speaker')));
    const stp = this._btn(k('stop', 'mdi:stop', null, 'Стоп: удерживать полсекунды', 'stp'), null);
    this._holdable(stp, () => this._hold(stp, HOLD_MS, 'полсекунды', () => this._key('stop')));
    const inf = this._btn(k('info', 'mdi:information-outline', 'Инфо', 'Экранчик: удерживать полсекунды', 'inf'), null);
    this._holdable(inf, () => this._hold(inf, HOLD_MS, 'полсекунды', () => this._key('info')));
    card.append(this._row('c3 tr g', [k('prev', 'mdi:skip-previous', 'Канал −', 'Предыдущая запись или канал'), k('play', 'mdi:play-pause', null, 'Воспроизведение или пауза'), k('next', 'mdi:skip-next', 'Канал +', 'Следующая запись или канал'),
      spk, stp, k('sleep', 'mdi:sleep', 'Сон')]));
    const rock = document.createElement('div'), cap = document.createElement('span');
    rock.className = 'rock'; cap.textContent = 'Громк.';
    rock.append(this._vol('volup', 'mdi:plus', 'Громче'), cap, this._vol('voldown', 'mdi:minus', 'Тише'));
    card.append(this._row('c3 vv g', [k('favadd', 'mdi:star-plus-outline', 'Добавить в\nизбранное'), k('tone', null, 'Бас /\nтембр'), rock, k('fav', 'mdi:star', 'Избранное'), k('mute', 'mdi:volume-mute', 'Без звука')]));
    card.append(this._row('c3 g', [
      k('shuffle', 'mdi:shuffle-variant', 'Случайно'), k('up', 'mdi:menu-up', 'Частота +', 'Вверх, частота выше', 'ar'), k('repeat', 'mdi:repeat', 'Повтор'),
      k('left', 'mdi:menu-left', null, 'Влево', 'ar'), k('enter', null, 'ENTER', null, 'ok'), k('right', 'mdi:menu-right', null, 'Вправо', 'ar'),
      k('back', 'mdi:undo-variant', 'Назад'), k('down', 'mdi:menu-down', 'Частота −', 'Вниз, частота ниже', 'ar'), inf]));
    card.append(this._row('c3 dg g', [n('1', '. @ /'), n('2', 'ABC'), n('3', 'DEF'), n('4', 'GHI'), n('5', 'JKL'), n('6', 'MNO'), n('7', 'PQRS'), n('8', 'TUV'), n('9', 'WXYZ'),
      n('+10', 'a / A'), n('0', 'пробел'), k('clear', null, 'Стереть', null, 'txt')]));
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
    this._cur = i; this._msg = null; this._real = {}; this._was = false; this._follow();
    try { localStorage.setItem('arctv-music-device', this._dev.media_player); } catch (e) { /* хранилище недоступно */ }
    this._update();
  }

  // Что показывать и чем управлять: музыка из HA (player), если она идёт, иначе сам аппарат
  _active() { return this._list() ? this._dev.dlna : this._busy(this._dev.player) ? this._dev.player : this._dev.media_player; }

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
    const tun = src === 'Tuner' && R.band ? R.band + (R.band !== 'DAB' && R.freq ? ' ' + R.freq.toFixed(2).replace('.', ',') : '') : '';
    const vol = on && lv != null ? muted ? 'без звука' : 'громкость ' + lv : '';
    this.shadowRoot.querySelector('[data-key=mute]').classList.toggle('act', muted);
    this.shadowRoot.querySelector('[data-key=tone]').classList.toggle('act', on && !!R.bass);   // усиление баса включено
    [1, 2].forEach((x) => this._spkAB[x - 1].classList.toggle('lit', spk === x || spk === 3));   // рабочие колонки светятся
    this._spkBtn.setAttribute('aria-label', 'Колонки' + (SPK[spk] ? ', включены ' + SPK[spk] : ' A / B'));
    this._info.className = this._msg ? 'err' : '';
    this._info.textContent = this._msg || (!s || s.state === 'unavailable' ? 'нет связи' : on ? [TITLES[src] || src, disc || tun, vol].filter(Boolean).join(' · ') || 'включён' : 'выключен');

    const act = this._active(), p = this._state(act), pa = (p && p.attributes) || {}, nas = this._list(), Q = this._q || {}, mine = !nas && act !== d.player && NETS.includes(src) && ['play', 'pause'].includes(R.net) && !!R.title, radio = !nas && act !== d.player && !!tun, show = mine || radio || nas || (this._busy(act) && !!pa.media_title && (act === d.player || !d.app));
    this._scr.classList.toggle('off', !show); this._scr.setAttribute('aria-hidden', String(!show));
    if (show) {
      let m = mine ? { t: R.title, a: R.artist, who: R.album || TITLES[src] || src, paused: R.net === 'pause' } : null;
      if (radio) m = { t: R.band === 'DAB' ? R.stn || 'Станций не найдено' : R.freq ? R.freq.toFixed(2).replace('.', ',') + ' МГц' : 'Настройка…', a: R.band === 'DAB' ? R.dab : R.stn, who: 'Тюнер · ' + (R.band === 'DAB' ? 'цифровой, DAB' : 'FM') };
      const who = nas ? 'Песня ' + Q.n + ' из ' + Q.count + (Q.repeat === 'one' ? ' · повтор песни' : Q.repeat === 'all' ? ' · повтор списка' : '') + (Q.paused ? ' · пауза' : '') : act === d.player && this._station() ? this._name1(this._station()) : act === d.player ? (pa.media_album_name || '').trim() || 'Музыка из HA' : TITLES[src] || src;
      (m ? [m.who + (m.paused ? ' · пауза' : ''), m.t, m.a] : [who + (p && p.state === 'paused' && !Q.paused ? ' · пауза' : ''), fix(nas ? Q.title || pa.media_title : pa.media_title), fix((nas && Q.artist) || pa.media_artist)]).forEach((t, i) => { this._lines[i].textContent = t; });
      let pic = pa.entity_picture_local || pa.entity_picture || '';
      if (!pic && act === d.player && this._station()) {   // у станции нет картинки — логотип
        const t = this._tuned(), nm = this._name1(this._station());
        pic = (t && t.image) || (this._lgn === nm && this._lgu) || '';
        if (!pic && nm !== 'Радио' && this._lgn !== nm) { this._lgn = nm; this._lgu = ''; this._logo(nm).then((v) => { if (this._lgn === nm && v) { this._lgu = v; this._update(); } }); }
      }
      if (pic !== this._pic && !(nas && Q.paused)) {   // на паузе обложка остаётся
        this._pic = pic;
        this._cover.textContent = '';
        this._cover.style.backgroundImage = '';
        const i = document.createElement('ha-icon'); i.setAttribute('icon', 'mdi:music-note'); this._cover.append(i);
        if (pic) this._photo(pic, String(this._hass.hassUrl ? this._hass.hassUrl(pic) : pic).replace(/["\\\n]/g, encodeURIComponent), 0);
      }
    }
    OFF.forEach((x) => { this.shadowRoot.querySelector('[data-key=' + x + ']').disabled = !(d.commands && d.commands[x]) && !(d.radio && (x === 'fav' || x === 'favadd')); });
    this.shadowRoot.querySelector('[data-key=music]').disabled = !(d.dlna && d.library);
    const idle = !on && !nas && act !== d.player;   // выключен — работают питание, «Музыка» и «Избранное» (решено 26.12)
    this.shadowRoot.querySelectorAll('ha-card button[data-key]').forEach((b) => { const x = b.dataset.key; if (x !== 'music' && x !== 'fav' && (x !== 'favadd' || idle)) b.disabled = idle; });
    this._scr.hidden = idle || this._noScr();   // выключен — экранчика нет; включили — как оставили кнопкой «Инфо» (решено 30.12)
    this.shadowRoot.querySelector('[data-key=info]').classList.toggle('act', !this._scr.hidden);
    ['shuffle', 'repeat'].forEach((x) => this.shadowRoot.querySelector('[data-key=' + x + ']').classList.toggle('act', nas ? !!Q[x] && Q[x] !== 'off' : act !== d.player && (src === 'CD' ? /ON|ONE|ALL/.test(x === 'shuffle' ? R.cdShf : R.cdRep) : NETS.includes(src) && /ON|ONE|ALL/.test(x === 'shuffle' ? R.netShf : R.netRep))));
    Object.keys(SOURCES).forEach((x) => this.shadowRoot.querySelector('[data-key=' + x + ']').classList.toggle('act', !!src && this._sources(x).includes(src)));
    this._power.classList.toggle('on', on);
    if (this._dlg && this._dlg.open && this._path[0].radio) this._mark();
    this._power.setAttribute('aria-label', (on ? 'Выключить' : 'Включить') + ': удерживать полсекунды');
  }

  // Обложка не загрузилась (связь моргнула) — ещё три попытки
  _photo(pic, url, n) {
    const g = new Image();
    g.onload = () => { if (pic === this._pic) { this._cover.textContent = ''; this._cover.style.backgroundImage = 'url("' + url + '")'; } };
    g.onerror = () => { if (n < 3) setTimeout(() => { if (pic === this._pic) this._photo(pic, url, n + 1); }, 2000 * (n + 1)); };
    g.src = url;
  }

  _name1(u) {   // имя станции; список ещё не читали — прочитать
    if (!this._radios && !this._radioAsk) { this._radioAsk = true; this._stations().then(() => this._update()).catch(() => {}); }
    const x = this._tuned(), s = this._state(this._dev.player);
    return String((x && x.name) || (s && s.attributes.media_album_name) || 'Радио').replace(/^[#\s]+/, '');
  }

  _noScr() { try { return localStorage.getItem('arctv-music-screen') === '0'; } catch (e) { return !!this._scrNo; } }

  _source(a) { const x = this._real.src || a.source || ''; return NAMES[x] || x; }
  _muted() { const s = this._state(this._dev.media_player); return this._real.mute !== undefined ? this._real.mute : !!(s && s.attributes.is_volume_muted); }
  _sources(key) { const x = (this._dev.sources || {})[key]; return x ? [].concat(x) : SOURCES[key]; }

  _key(key) {
    if (key === 'info' && !(this._dev.commands || {}).info) {   // открыть или закрыть экранчик; телефон помнит (решено 26.12)
      this._scrNo = !this._noScr();
      try { localStorage.setItem('arctv-music-screen', this._scrNo ? '0' : '1'); } catch (e) { /* хранилище недоступно */ }
      this._update();
      return;
    }
    if (this._dev.radio && !(this._dev.commands || {})[key]) {   // станции можно смотреть и при выключенном аппарате
      if (key === 'fav') { this._open('fav'); return; }
      if (key === 'favadd') { this._star(); return; }
    }
    const d = this._dev, id = d.media_player, s = this._state(id), a = (s && s.attributes) || {}, own = this._busy(d.player) && !this._list();
    const cmd = d.commands && key in d.commands ? d.commands[key] : undefined;   // настройка важнее встроенного
    if (!this._isOn() && !(own && PLAY[key]) && !(this._list() && (PLAY[key] || key === 'shuffle' || key === 'repeat'))) { this._say((d.label || d.name) + ' выключен'); return; }
    if (cmd) { this._send(cmd, key); return; }
    if (own && (key === 'prev' || key === 'next') && d.radio && this._station()) { this._channel(key === 'next' ? 1 : -1); return; }
    if (this._list()) {   // музыка с NAS: листать — по списку
      if (['next', 'prev', 'play', 'stop', 'shuffle', 'repeat'].includes(key)) { this._ws(key); this._changed({ net: '' }, 3000); return; }
    }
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
      const z = this._state(d.dlna), zs = z && z.state;
      if (['playing', 'paused', 'buffering'].includes(zs) && (key === 'play' || key === 'stop')) {   // файл прислали по DLNA: от NS9x у аппарата падает сеть
        this._call('media_player', key === 'stop' ? 'media_stop' : zs === 'paused' ? 'media_play' : 'media_pause', { entity_id: d.dlna }); return;
      }
      if (key === 'play') { const go = R.net !== 'play'; this._send(go ? '>NS9A' : '>NS9B', key); this._changed({ net: go ? 'play' : 'pause' }, 3000); }
      else { this._send(NETP[key], key); this._changed({}, 3000); }
      return;
    }
    if (NETS.includes(src) && src !== 'Internet Radio' && d.telnet && !own && (key === 'shuffle' || key === 'repeat')) {
      const z = this._state(d.dlna);
      if (z && ['playing', 'paused', 'buffering'].includes(z.state)) { this._say('Для этой музыки кнопка не действует'); return; }   // прислали по DLNA: NS9x роняет сеть
      if (key === 'shuffle') { const v = R.netShf !== 'ON'; this._send(v ? '>NS9K' : '>NS9M', key); this._changed({ netShf: v ? 'ON' : 'OFF' }, 2500); this._say(v ? 'Случайный порядок включён' : 'Случайный порядок выключен', 2500); return; }
      const v = { OFF: 'ONE', ONE: 'ALL' }[R.netRep || 'OFF'] || 'OFF';
      this._send(REPS[v][0], key); this._changed({ netRep: v }, 2500); this._say(REPS[v][1], 2500);
      return;
    }
    if (src === 'Tuner' && d.telnet && !own) {   // проверено на аппарате 26.12
      const fm = R.band !== 'DAB', up = key === 'up' || key === 'next', dn = key === 'down' || key === 'prev';
      if (key === 'tuner') { this._send(fm ? '>TMDA' : '>TMANFM', key); this._changed({ band: fm ? 'DAB' : 'FM', freq: 0, stn: '' }, 2500); return; }
      if (up || dn) {   // следующая станция: поиск идёт сам, до нескольких секунд
        this._send('>' + (fm ? 'TFAN' : 'TFDA') + (up ? 'UP' : 'DOWN'), key);
        this._changed({ stn: '' }, 2000); clearTimeout(this._tuneT); this._tuneT = setTimeout(() => this._read(), 5500);
        return;
      }
      if ((key === 'left' || key === 'right') && fm && R.freq) {   // точно, по 0,05 МГц
        const f = Math.min(108, Math.max(87.5, Math.round((R.freq + (key === 'left' ? -0.05 : 0.05)) * 100) / 100));
        this._send('>TFAN' + String(Math.round(f * 100)).padStart(6, '0'), key); this._changed({ freq: f, stn: '' }, 1200);
        return;
      }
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
    else this._say(key === 'shuffle' || key === 'repeat' ? 'Для этого источника кнопка не действует' : 'Команда для этой кнопки ещё не подобрана');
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
    if (!this._hass || this._holdT || b.disabled) return;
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

  // ----- экран «Музыка» -----
  _open(radio) {
    if (!this._dlg) {
      const D = this._dlg = document.createElement('dialog'), hd = document.createElement('div'), fd = document.createElement('label');
      hd.className = 'hd'; fd.className = 'fd';
      this._bk = this._btn({ icon: 'mdi:arrow-left', label: 'Назад' }, () => this._back());
      this._hdT = document.createElement('b');
      hd.append(this._bk, this._hdT, this._btn({ icon: 'mdi:close', label: 'Закрыть' }, () => D.close()));
      const i = document.createElement('ha-icon'); i.setAttribute('icon', 'mdi:magnify');
      const f = this._fi = document.createElement('input'); f.type = 'search'; f.enterKeyHint = 'search'; f.autocomplete = 'off';
      f.addEventListener('input', () => { clearTimeout(this._fT); this._fT = setTimeout(() => this._typed(), 500); });
      f.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { clearTimeout(this._fT); this._typed(); f.blur(); } });
      fd.append(i, f);
      this._ls = document.createElement('div'); this._ls.className = 'ls';
      D.append(hd, fd, this._ls);
      D.addEventListener('cancel', (e) => { if (this._path.length > 1) { e.preventDefault(); this._back(); } });   // «назад» телефона — на уровень выше
      D.addEventListener('click', (e) => { if (e.target === D) D.close(); });
      this.shadowRoot.append(D);
    }
    if (!this._mpath || this._pdev !== this._dev) { this._pdev = this._dev; this._mpath = [{ title: 'Музыка' }]; }
    this._path = radio ? [{ title: 'Избранное', radio: 'fav' }].concat(radio === 'add' ? [{ title: 'Добавить станцию', radio: 'add' }] : []) : this._mpath;
    this._dlg.showModal();
    if (this._path !== this._last || !this._ls.childElementCount || this._path.length === 1) this._show();
  }
  _back() { if (this._path.length < 2) { this._dlg.close(); return; } this._path.pop(); this._show(); }
  _into(x) { this._path[this._path.length - 1].top = this._ls.scrollTop; this._path.push({ title: fix(x.title), id: x.media_content_id, img: x.thumbnail }); this._show(); }

  async _dir(id) {   // содержимое папки; что уже смотрели — помним до закрытия страницы
    const m = this._seen || (this._seen = new Map());
    if (!m.has(id)) {
      const r = await this._hass.callWS({ type: 'media_source/browse_media', media_content_id: id });
      m.set(id, (r.children || []).filter((x) => !/^[#@.](?:recycle|eadir|$)/i.test(x.title)));
      if (m.size > 500) m.delete(m.keys().next().value);
    }
    return m.get(id);
  }

  _note(t) { const p = document.createElement('div'); p.className = 'nt'; p.setAttribute('role', 'status'); p.textContent = t; this._ls.replaceChildren(p); }
  _typed() {
    const p = this._path[this._path.length - 1], q = this._fi.value.trim();
    if (q === (p.q || '')) return;
    p.q = q; p.top = 0; this._show(true);
  }

  async _show(typed) {
    const p = this._path[this._path.length - 1], root = this._path.length === 1, run = this._run = (this._run || 0) + 1, lib = this._dev.library;
    this._hdT.textContent = p.title;
    this._bk.style.visibility = root ? 'hidden' : '';
    if (!typed) this._fi.value = p.q || '';
    this._fi.placeholder = root ? 'Исполнитель, альбом или песня' : 'Найти в списке';
    this._ls.scrollTop = 0;
    this._last = this._path;
    if (p.radio) { this._showRadio(p, run); return; }
    try {
      if (root && !p.q) {
        this._ls.replaceChildren(...lib.sections.map((x) => this._item({ title: x.name, media_content_id: x.id, can_expand: true, icon: x.icon })));
        return;
      }
      const wait = setTimeout(() => { if (run === this._run) this._note(root ? 'Ищу…' : 'Открываю…'); }, 250);
      if (root) {
        const w = words(p.q).map((x) => 'dc:title contains "' + x + '"').join(' or ');
        let got;
        try { got = await Promise.all(FOUND.map(([, c]) => this._dir(lib.search + '?upnp:class derivedfrom "' + c + '" and (' + w + ')'))); } finally { clearTimeout(wait); }
        if (run !== this._run) return;
        this._ls.replaceChildren();
        got.forEach((l, i) => { if (l.length) { const h = document.createElement('h3'); h.textContent = FOUND[i][0]; this._ls.append(h); this._fill(l.slice(0, i === 2 ? 300 : 40)); } });
        if (!this._ls.childElementCount) this._note('Ничего не нашлось');
      } else {
        let l;
        try { l = await this._dir(p.id); } finally { clearTimeout(wait); }
        if (run !== this._run) return;
        this._ls.replaceChildren();
        const q = (p.q || '').toLowerCase(), v = q ? l.filter((x) => fix(x.title).toLowerCase().includes(q)) : l;
        if (!q && p.play !== false && l.length && (l.some((x) => x.can_play) || (this._path.length > 2 && l.length <= 60))) this._ls.append(this._big(p, l));
        if (v.length) this._fill(v); else this._note(q ? 'Ничего не нашлось' : 'Здесь пусто');
      }
      this._mark();
      if (p.top) this._ls.scrollTop = p.top;
    } catch (e) { if (run === this._run) this._note('Сервер музыки не отвечает: ' + ((e && e.message) || 'ошибка')); }
  }

  // Длинный список — частями, пока листают
  _fill(l) {
    let at = 0;
    const p = this._path[this._path.length - 1], end = document.createElement('div'), tracks = l.filter((x) => x.can_play && !x.can_expand);
    this._ls.append(end);
    const more = () => { const f = document.createDocumentFragment(); l.slice(at, at + PAGE).forEach((x, i) => f.append(this._item(x, tracks, at + i))); at += PAGE; end.before(f); if (at >= l.length) { end.remove(); io.disconnect(); } this._mark(); };
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) more(); }, { root: this._ls, rootMargin: '900px' });
    io.observe(end);
    more();
    while (at < l.length && p.top && this._ls.scrollHeight < p.top + this._ls.clientHeight) more();
  }

  // ----- избранное: радиостанции из Music Assistant -----
  async _stations(fresh) {
    if (!this._radios || fresh) this._radios = await this._hass.callWS({ type: 'arctv/radio/list' });
    return this._radios;
  }
  _station() {   // играет станция из HA — её адрес
    const s = this._state(this._dev.player), u = s && s.state === 'playing' ? String(s.attributes.media_content_id || '') : '';
    return !this._list() && /:\/\/radio\//.test(u) ? u : '';
  }
  // Она же в списке: адрес у играющей бывает другой (прямая ссылка), тогда — по названию, оно в поле альбома
  _tuned() {
    const u = this._station(), l = this._radios || [], s = this._state(this._dev.player);
    const n = u ? plain(s.attributes.media_album_name) : '';
    return u ? l.find((x) => x.uri === u) || (n && l.find((x) => plain(x.name) === n)) || null : null;
  }
  // Станция добавлена ссылкой — логотипа нет: взять у станции с тем же названием из каталога. Найденное телефон помнит
  _logo(name) {
    const n = plain(name);
    if (!this._logos) { this._logos = new Map(); try { Object.entries(JSON.parse(localStorage.getItem('arctv-music-logos') || '{}')).forEach(([k1, v]) => this._logos.set(k1, Promise.resolve(v))); } catch (e) { /* хранилище недоступно */ } }
    if (n && !this._logos.has(n)) {
      this._logos.set(n, (this._lgq || Promise.resolve()).then(() => this._hass.callWS({ type: 'arctv/radio/search', query: name.replace(/^[#\s]+/, '').slice(0, 100) })).then((r) => {
        const x = r.find((y) => y.image && plain(y.name) === n);
        if (x) try { const m = JSON.parse(localStorage.getItem('arctv-music-logos') || '{}'); m[n] = x.image; localStorage.setItem('arctv-music-logos', JSON.stringify(m)); } catch (e) { /* хранилище недоступно */ }
        return x ? x.image : '';
      }).catch(() => { this._logos.delete(n); return ''; }));
      this._lgq = this._logos.get(n);   // по одной, чтобы не засыпать поиск
    }
    return this._logos.get(n) || Promise.resolve('');
  }

  async _showRadio(p, run) {
    const add = p.radio === 'add', q = (p.q || '').toLowerCase();
    this._fi.placeholder = add ? 'Название станции' : 'Найти в списке';
    if (add && !q) { this._note('Напишите название станции'); return; }
    const wait = setTimeout(() => { if (run === this._run) this._note(add ? 'Ищу…' : 'Открываю…'); }, 250);
    try {
      let l;
      try { l = add ? await this._hass.callWS({ type: 'arctv/radio/search', query: p.q }) : await this._stations(!p.q); } finally { clearTimeout(wait); }
      if (add) await this._stations();
      if (run !== this._run) return;
      const v = add || !q ? l : l.filter((x) => x.name.toLowerCase().includes(q));
      this._ls.replaceChildren(...v.map((x) => this._row1(x, add)));
      if (!add && !q) this._ls.append(this._more());
      if (!v.length && (add || q)) this._note('Ничего не нашлось');
      this._mark();
    } catch (e) { if (run === this._run) this._note('Не получилось: ' + ((e && e.message) || 'ошибка')); }
  }
  _more() {
    const d = document.createElement('div'); d.className = 'it';
    const im = document.createElement('span'), tx = document.createElement('span'), i = document.createElement('ha-icon');
    im.className = 'im'; tx.className = 'tx'; tx.textContent = 'Добавить станцию'; i.setAttribute('icon', 'mdi:plus'); im.append(i);
    const b = this._btn({}, () => { this._path.push({ title: 'Добавить станцию', radio: 'add' }); this._show(); this._fi.focus(); });
    b.append(im, tx); d.append(b);
    return d;
  }
  _row1(x, add) {
    const d = document.createElement('div'), im = document.createElement('span'), tx = document.createElement('span'), i = document.createElement('ha-icon');
    d.className = 'it'; im.className = 'im'; tx.className = 'tx'; d.dataset.uri = x.uri;
    tx.textContent = x.name.replace(/^[#\s]+/, '');
    i.setAttribute('icon', 'mdi:radio'); im.append(i);
    const put = (url) => { if (url) { const g = new Image(); g.onload = () => { im.textContent = ''; im.classList.add('lg'); im.style.backgroundImage = 'url("' + g.src + '")'; }; g.src = url; } };
    if (x.image || add) put(x.image); else this._logo(x.name).then(put);
    const b = this._btn({}, () => this._tune(x));
    b.append(im, tx);
    d.append(b);
    if (add) {
      const have = () => /^library:/.test(x.uri) || (this._added && this._added.has(x.uri));
      const s = this._btn({ icon: have() ? 'mdi:check' : 'mdi:star-plus-outline', label: 'Добавить в избранное', cls: 'pl' }, async () => {
        if (have() || !(await this._keep(x.uri))) return;
        const c = document.createElement('ha-icon'); c.setAttribute('icon', 'mdi:check'); s.replaceChildren(c);
      });
      d.append(s);
    }
    return d;
  }
  async _tune(x) {
    this._haptic('success');
    const o = this._dlg && this._dlg.open;
    if (o) this._hdT.textContent = 'Включаю…'; else this._say(x.name.replace(/^[#\s]+/, ''), 4000);
    await this._call('music_assistant', 'play_media', { entity_id: this._dev.player, media_id: x.uri, media_type: 'radio', enqueue: 'replace' });
    this._changed({ title: '' }, 4000);
    if (o) setTimeout(() => { this._hdT.textContent = this._path[this._path.length - 1].title; }, 900);
  }
  async _keep(uri) {
    try { this._radios = await this._hass.callWS({ type: 'arctv/radio/add', uri }); (this._added || (this._added = new Set())).add(uri); this._haptic('success'); return true; }
    catch (e) { const t = 'Не добавилась: ' + ((e && e.message) || 'ошибка'); this._say(t); if (this._dlg && this._dlg.open) { this._hdT.textContent = t; setTimeout(() => { this._hdT.textContent = this._path[this._path.length - 1].title; }, 4000); } return false; }
  }
  async _star() {   // «Добавить в избранное»: играет станция — её, нет — поиск
    const u = this._station();
    if (!u) { this._open('add'); this._fi.focus(); return; }
    try { await this._stations(); } catch (e) { /* нет списка — добавить всё равно */ }
    if (/^library:/.test(u) || this._tuned() || (this._added && this._added.has(u))) { this._say('Эта станция уже в избранном'); return; }
    if (await this._keep(u)) this._say('Станция добавлена в избранное');
  }
  async _channel(step) {   // ⏮ ⏭ во время радио — соседняя станция избранного
    try {
      const l = await this._stations(), i = l.indexOf(this._tuned());
      if (l.length) this._tune(l[i < 0 ? 0 : (i + step + l.length) % l.length]);
    } catch (e) { this._say('Не получилось: ' + ((e && e.message) || 'ошибка')); }
  }

  _item(x, tracks, i) {
    const d = document.createElement('div'), im = document.createElement('span'), tx = document.createElement('span'), dir = !!x.can_expand;
    d.className = 'it'; im.className = 'im'; tx.className = 'tx';
    d.dataset.id = x.media_content_id;
    tx.textContent = fix(x.title);
    this._art(im, x.thumbnail || (dir && !x.icon ? x.media_content_id : ''), x.icon || (dir ? 'mdi:folder-music' : 'mdi:music-note'));
    const b = this._btn({}, () => { if (dir) this._into(x); else { this._from = this._path[this._path.length - 1].id; this._play(tracks, tracks.indexOf(x), false, true); } });
    b.append(im, tx);
    d.append(b);
    return d;
  }

  _big(p, l) {
    const d = document.createElement('div'), im = document.createElement('div'), r = document.createElement('div'), t = l.filter((x) => x.can_play && !x.can_expand);
    d.className = 'big'; im.className = 'im';
    this._art(im, p.img || (t[0] && t[0].thumbnail) || p.id, 'mdi:album');
    const go = this._btn({ icon: 'mdi:play', text: 'Включить всё', cls: 'go' }, () => this._all(p, false));
    const sh = this._btn({ icon: 'mdi:shuffle-variant', text: 'Вперемешку', cls: 'sh' }, () => { if (sh.classList.contains('on')) this._ws('shuffle', false); else this._all(p, true); });   // горит — выключить, дальше по порядку
    if (t.length) { const n = document.createElement('p'); n.textContent = songs(t.length); r.append(n); }
    r.append(go, sh);
    d.append(im, r);
    return d;
  }

  // У папки своей обложки часто нет — взять у первой песни внутри. Не больше четырёх вопросов серверу сразу
  async _inside(id, deep = 2) {
    const l = await this._dir(id), x = l.find((y) => y.thumbnail) || null, d = l.find((y) => y.can_expand);
    return x ? x.thumbnail : d && deep ? this._inside(d.media_content_id, deep - 1) : '';
  }
  async _picture(id) {
    while ((this._asks || 0) >= 4) await new Promise((ok) => (this._line || (this._line = [])).push(ok));
    this._asks = (this._asks || 0) + 1;
    try { return await this._inside(id); } finally { this._asks -= 1; const n = this._line && this._line.shift(); if (n) n(); }
  }

  // Обложки отдаёт HA (снаружи дома NAS не видно), грузим только видимые
  _art(el, url, icon) {
    const i = document.createElement('ha-icon'); i.setAttribute('icon', icon); el.append(i);
    if (!url) return;
    const m = this._arts || (this._arts = new Map());
    const put = (b) => { if (b) { el.textContent = ''; el.style.backgroundImage = 'url("' + b + '")'; } };
    const from = () => (/^media-source:/.test(url) ? this._picture(url) : Promise.resolve(url));
    const load = () => {
      if (!m.has(url)) m.set(url, from().then((u) => (u ? this._hass.fetchWithAuth('/api/arctv/art?u=' + encodeURIComponent(u)) : { ok: false })).then((r) => (r.ok ? r.blob() : null)).then((b) => b && URL.createObjectURL(b)).catch(() => { m.delete(url); return null; }));
      m.get(url).then(put);
    };
    if (!this._io) this._io = new IntersectionObserver((e) => e.forEach((x) => { if (x.isIntersecting) { this._io.unobserve(x.target); x.target._load(); } }), { root: this._ls, rootMargin: '300px' });
    el._load = load;
    this._io.observe(el);
  }

  // Все песни папки, вместе с вложенными (исполнитель → альбомы), не больше 1000
  async _all(p, shuffle) {
    const out = [], run = this._run;
    const walk = async (id, deep) => {
      const l = await this._dir(id);
      for (const x of l) {
        if (out.length >= SONGS) return;
        if (x.can_expand) { if (deep) await walk(x.media_content_id, deep - 1); } else if (x.can_play) out.push(x);
      }
    };
    this._hdT.textContent = 'Собираю песни…';
    try { await walk(p.id, 3); } catch (e) { this._say('Не получилось: ' + ((e && e.message) || 'ошибка')); }
    if (run === this._run) this._hdT.textContent = p.title;
    this._from = p.id;
    if (out.length) this._play(out, shuffle ? Math.floor(Math.random() * out.length) : 0, shuffle);
  }

  async _play(l, i, shuffle = false, single = false) {   // single — выбрана одна песня: «Повтор» повторит её, а не всю папку
    const from = Math.max(0, Math.min(i - SONGS / 2, l.length - SONGS)), part = l.slice(from, from + SONGS);
    this._haptic('success');
    this._hdT.textContent = 'Включаю…';
    try {
      await this._hass.callWS({ type: 'arctv/music/play', media_player: this._dev.dlna, index: i - from, shuffle, single,
        items: part.map((x) => ({ id: x.media_content_id, type: x.media_content_type, title: x.title })) });
      this._changed({ src: 'Music Server', title: '' }, 4000);
    } catch (e) { this._note('Не получилось: ' + ((e && e.message) || 'ошибка')); }
    setTimeout(() => { this._hdT.textContent = this._path[this._path.length - 1].title; }, 900);
  }
  _mark() { if (this._ls) this._ls.querySelectorAll('.it').forEach((x) => x.classList.toggle('now', !!this._q && this._q.on && x.dataset.id === this._q.id));
    if (this._ls && this._path[0].radio) { const u = this._station(), t = this._tuned(); this._ls.querySelectorAll('.it').forEach((x) => x.classList.toggle('now', !!u && (x.dataset.uri === u || (!!t && x.dataset.uri === t.uri)))); }
    const sh = this._ls && this._ls.querySelector('.sh');
    if (sh) {
      const on = !!this._q && this._q.on && this._q.shuffle && (this._from === this._path[this._path.length - 1].id || !!this._ls.querySelector('.now'));
      sh.classList.toggle('on', on); sh.setAttribute('aria-pressed', String(on));
    }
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
