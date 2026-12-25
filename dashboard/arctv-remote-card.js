// Пульт для телевизоров Samsung с переключателем комнат — карточка панели Home Assistant (1.0.0, 25.12.2026).
// Кнопки идут в remote.send_command интеграции Samsung. Описание и пример настройки — README.md рядом.
const VERSION = '1.0.0';
const HOLD_MS = 1000;
const KEYS = {
  source: 'KEY_SOURCE', ttx: 'KEY_TTX_MIX', prech: 'KEY_PRECH', volup: 'KEY_VOLUP', voldown: 'KEY_VOLDOWN', mute: 'KEY_MUTE',
  list: 'KEY_CH_LIST', chup: 'KEY_CHUP', chdown: 'KEY_CHDOWN', menu: 'KEY_MENU', home: 'KEY_HOME', guide: 'KEY_GUIDE',
  tools: 'KEY_TOOLS', info: 'KEY_INFO', up: 'KEY_UP', down: 'KEY_DOWN', left: 'KEY_LEFT', right: 'KEY_RIGHT', ok: 'KEY_ENTER',
  back: 'KEY_RETURN', exit: 'KEY_EXIT', red: 'KEY_RED', green: 'KEY_GREEN', yellow: 'KEY_YELLOW', blue: 'KEY_CYAN',
  rew: 'KEY_REWIND', play: 'KEY_PLAY', pause: 'KEY_PAUSE', ff: 'KEY_FF',
};
for (let i = 0; i < 10; i++) KEYS['n' + i] = 'KEY_' + i;
const k = (key, icon, label, text, cls) => ({ key, icon, label, text, cls });
const n = (d) => k('n' + d, null, 'Цифра ' + d, String(d), 'num');
const DEAD = ['off', 'unavailable', 'unknown', 'standby'];

const CSS = `
:host{display:block}
ha-card{max-width:320px;margin:0 auto;padding:16px 18px 22px;border-radius:26px;box-sizing:border-box;display:flex;flex-direction:column;gap:12px;user-select:none;-webkit-user-select:none}
button{font:inherit;font-size:14px;margin:0;padding:0;min-width:0;height:42px;border-radius:10px;border:1px solid var(--divider-color);background:var(--secondary-background-color);color:var(--primary-text-color);display:flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;overflow:hidden;position:relative}
button:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px}
button:active{filter:brightness(.82);transform:scale(.97)}
button[disabled]{opacity:.45;cursor:default}
ha-icon{--mdc-icon-size:20px;pointer-events:none}
.row{display:grid;gap:8px;align-items:center}
.c2{grid-template-columns:repeat(2,minmax(0,1fr))}.c3{grid-template-columns:repeat(3,minmax(0,1fr))}.c4{grid-template-columns:repeat(4,minmax(0,1fr))}
.rooms{gap:6px;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr)}
.rooms button{font-size:13px}
.rooms button.sel{background:#185FA5;border-color:#185FA5;color:#fff;font-weight:500}
.rooms ha-icon{--mdc-icon-size:16px}
.head{grid-template-columns:52px minmax(0,1fr) 52px}
.head button{height:46px}
.name{color:var(--primary-text-color);text-align:center;line-height:1.3;min-width:0}
.name b{display:block;font-size:20px;font-weight:500}
.name span{display:block;font-size:12px;color:var(--secondary-text-color);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.name span.err{color:var(--error-color);white-space:normal}
.power{color:var(--error-color)}
.power.on::after{content:"";position:absolute;inset:0;background:var(--error-color);opacity:.35;transform:scaleX(0);transform-origin:left}
.power.hold::after{transform:scaleX(1);transition:transform ${HOLD_MS}ms linear}
.top{border-bottom:1px solid var(--divider-color);padding-bottom:12px}
.top button.act{border-color:var(--primary-color);box-shadow:inset 0 0 0 1px var(--primary-color)}
.num{font-size:19px;font-weight:500}
.rock{display:flex;flex-direction:column;align-items:stretch;border-radius:12px;border:1px solid var(--divider-color);background:var(--secondary-background-color);overflow:hidden}
.rock button{border:0;border-radius:0;height:44px}
.rock span{text-align:center;font-size:12px;color:var(--secondary-text-color)}
.mid{display:flex;flex-direction:column;gap:8px}
.ar,.ok{height:48px}
.ok{font-size:17px;font-weight:500;background:var(--card-background-color);border-color:var(--primary-text-color)}
.clr{height:22px;border-radius:7px;border:0}
.red{background:#E24B4A}.green{background:#639922}.yellow{background:#EF9F27}.blue{background:#378ADD}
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
  disconnectedCallback() { this._holdEnd(); }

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
    pw.addEventListener('pointerdown', (e) => { if (e.button === 0 || e.pointerType !== 'mouse') this._holdStart(); });
    ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((ev) => pw.addEventListener(ev, () => this._holdEnd()));
    pw.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) this._holdStart(); });
    pw.addEventListener('keyup', () => this._holdEnd());
    pw.addEventListener('contextmenu', (e) => e.preventDefault());
    const nm = document.createElement('div'); nm.className = 'name';
    this._name = document.createElement('b'); this._info = document.createElement('span');
    this._info.setAttribute('aria-live', 'polite');
    nm.append(this._name, this._info);
    card.append(this._row('head', [pw, nm, k('source', 'mdi:import', 'Источник')]));

    this._top = this._row('c2 top', []);
    card.append(this._top);
    card.append(this._row('c3', [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n).concat([k('ttx', null, 'Телетекст', 'TTX'), n(0), k('prech', null, 'Предыдущий канал', 'Пред.')])));
    const mid = document.createElement('div'); mid.className = 'mid';
    mid.append(this._btn(k('mute', 'mdi:volume-mute', 'Без звука')), this._btn(k('list', 'mdi:format-list-bulleted', 'Список каналов')));
    card.append(this._row('c3', [
      this._rock(k('volup', 'mdi:plus', 'Громче'), 'Звук', k('voldown', 'mdi:minus', 'Тише')), mid,
      this._rock(k('chup', 'mdi:chevron-up', 'Следующий канал'), 'Канал', k('chdown', 'mdi:chevron-down', 'Канал вниз'))]));
    card.append(this._row('c3', [k('menu', null, 'Меню телевизора', 'Меню'), k('home', 'mdi:home', 'Главный экран'), k('guide', null, 'Программа передач', 'Гид')]));
    card.append(this._row('c3', [
      k('tools', 'mdi:wrench', 'Инструменты'), k('up', 'mdi:chevron-up', 'Вверх', null, 'ar'), k('info', 'mdi:information-outline', 'Информация'),
      k('left', 'mdi:chevron-left', 'Влево', null, 'ar'), k('ok', null, null, 'ОК', 'ok'), k('right', 'mdi:chevron-right', 'Вправо', null, 'ar'),
      k('back', null, null, 'Назад'), k('down', 'mdi:chevron-down', 'Вниз', null, 'ar'), k('exit', null, null, 'Выход')]));
    card.append(this._row('c4', [['red', 'Красная'], ['green', 'Зелёная'], ['yellow', 'Жёлтая'], ['blue', 'Синяя']].map(([c, l]) => k(c, null, l, null, 'clr ' + c))));
    card.append(this._row('c4', [k('rew', 'mdi:rewind', 'Перемотка назад'), k('play', 'mdi:play', 'Воспроизвести'), k('pause', 'mdi:pause', 'Пауза'), k('ff', 'mdi:fast-forward', 'Перемотка вперёд')]));
    root.append(st, card);
    this._buildTop();
    this._update();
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
    const extra = on && inf && !DEAD.includes(inf.state) ? inf.state : '';
    this._info.className = this._msg ? 'err' : '';
    this._info.textContent = this._msg || (on ? extra || 'телевизор включён' : 'телевизор выключен');
    this._power.classList.toggle('on', on);
    this._power.setAttribute('aria-label', on ? 'Выключить: удерживать секунду' : 'Включить');
    [...this._top.children].forEach((b) => {
      const s = this._state(b._t.entity);
      b.disabled = !!this._hass && (!s || s.state === 'unavailable');
      b.classList.toggle('act', !!(b._t.option && s && s.state === b._t.option));
    });
  }

  _holdStart() {
    if (!this._hass || this._holdT) return;
    if (!this._isOn()) {
      if (this._room.can_turn_on) { this._say('включаю…', 6000); this._call('media_player', 'turn_on', { entity_id: this._room.media_player }); }
      else this._say('Включается только своим пультом');
      return;
    }
    const target = this._room.media_player;   // комнату не сменить посреди удержания
    this._power.classList.add('hold');
    this._holdT = setTimeout(() => {
      this._holdEnd(true);
      this._haptic('success');
      this._call('media_player', 'turn_off', { entity_id: target });
    }, HOLD_MS);
  }

  _holdEnd(done) {
    if (!this._holdT) return;
    clearTimeout(this._holdT);
    this._holdT = null;
    this._power.classList.remove('hold');
    if (done !== true) this._say('Чтобы выключить, держите секунду', 2500);
  }

  _key(name) {
    const r = this._room;
    if (!this._isOn(r)) { this._say('Телевизор выключен'); return; }
    this._call('remote', 'send_command', { entity_id: r.remote, command: [(r.keys && r.keys[name]) || KEYS[name]] });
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

if (!customElements.get('arctv-remote-card')) {
  customElements.define('arctv-remote-card', ArcTVRemoteCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: 'arctv-remote-card', name: 'Пульт Samsung (комнаты)', description: 'Пульт для нескольких телевизоров Samsung, ' + VERSION });
}
