'use strict';
// Значки праздников (0.6.8): набор рисунков, правила дат, православная Пасха.
// Правило: {kind: 'year' | 'once' | 'easter', d: 'MM-DD' | 'YYYY-MM-DD' | '', off: дни от Пасхи, icon, name, on}
//   year   — каждый год в этот день (d = 'MM-DD');
//   once   — один раз (d = 'YYYY-MM-DD');
//   easter — православная Пасха + off дней (off = 0 — сама Пасха, 49 — Троица, −7 — Вербное воскресенье).
// Телевизор получает правила и рисунки и сам считает, какой сегодня день (тот же расчёт — в js/holidays.js приложения).

// Рисунки (1.0.10): объёмные PNG от пользователя (исходники — ArcTV-icon/holidays/src_*.png), обрезаны по краю,
// по центру квадрата, 112×112 (вдвое больше показа — чётче), 256 цветов, ~5 КБ. В поле svg — готовая разметка:
// <img> с размером 56×56 (старые приложения вставляют её как есть; страница сервера уменьшает своими стилями).
// anim — как значок «оживает» на телевизоре: spin, pulse, swing, float, twinkle.
const PNG = require('./holiday_png');
const img = (k) => '<img src="data:image/png;base64,' + PNG[k] + '" width="56" height="56" alt="" style="display:block">';
const ICONS = {
  tree: { title: 'Ёлка', anim: 'swing', svg: img('tree') },
  snowflake: { title: 'Снежинка', anim: 'spin', svg: img('snowflake') },
  star: { title: 'Звезда', anim: 'twinkle', svg: img('star') },
  heart: { title: 'Сердце', anim: 'pulse', svg: img('heart') },
  flower: { title: 'Цветы', anim: 'swing', svg: img('flower') },
  egg: { title: 'Пасхальное яйцо', anim: 'swing', svg: img('egg') },
  kulich: { title: 'Кулич', anim: 'swing', svg: img('kulich') },
  cake: { title: 'Торт', anim: 'pulse', svg: img('cake') },
  balloons: { title: 'Шарики', anim: 'float', svg: img('balloons') },
  gift: { title: 'Подарок', anim: 'swing', svg: img('gift') },
  candle: { title: 'Свеча', anim: 'pulse', svg: img('candle') },
  pumpkin: { title: 'Тыква', anim: 'swing', svg: img('pumpkin') },
  trident: { title: 'Тризуб', anim: 'pulse', svg: img('trident') },
  flag: { title: 'Флаг Украины', anim: 'swing', svg: img('flag') },
  palm: { title: 'Пальма', anim: 'swing', svg: img('palm') }
};

// Православная Пасха (дата по григорианскому календарю), годы 1900–2099: алгоритм Меёса для юлианского + 13 дней
function easter(y) {
  const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day + 13));
}

const pad = (n) => (n < 10 ? '0' : '') + n;
const ymd = (dt) => dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());

// Дата праздника в году y ('YYYY-MM-DD') или '' (once — не в этот год)
function dateIn(h, y) {
  if (h.kind === 'year') { return y + '-' + h.d; }
  if (h.kind === 'once') { return h.d.slice(0, 4) === String(y) ? h.d : ''; }
  const e = easter(y);
  e.setUTCDate(e.getUTCDate() + (h.off || 0));
  return ymd(e);
}

// Проверенный список правил (со страницы сервера)
function clean(list) {
  if (!Array.isArray(list)) { return undefined; }
  const out = [];
  for (const x of list.slice(0, 100)) {
    if (!x || typeof x !== 'object') { continue; }
    const kind = ['year', 'once', 'easter'].indexOf(x.kind) >= 0 ? x.kind : 'year';
    let d = String(x.d || '').trim();
    if (kind === 'year') {
      const m = /^(?:\d{4}-)?(\d{2})-(\d{2})$/.exec(d);
      if (!m || +m[1] < 1 || +m[1] > 12 || +m[2] < 1 || +m[2] > 31) { continue; }
      d = m[1] + '-' + m[2];
    } else if (kind === 'once') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) { continue; }
    } else { d = ''; }
    const off = kind === 'easter' ? Math.max(-100, Math.min(100, Math.round(+x.off || 0))) : 0;
    const icon = ICONS[x.icon] ? x.icon : 'star';
    out.push({ kind, d, off, icon, name: String(x.name || '').replace(/[\t\r\n]/g, ' ').trim().slice(0, 60), on: x.on !== false && x.on !== 'false' });
  }
  return out;
}

// Для телевизора: включённые правила и рисунки только тех значков, что в них есть
function forTv(list, at) {
  const rules = (list || []).filter((h) => h.on).map((h) => ({ kind: h.kind, d: h.d, off: h.off, icon: h.icon }));
  const icons = {};
  for (const h of rules) { icons[h.icon] = { svg: ICONS[h.icon].svg, anim: ICONS[h.icon].anim }; }
  return { at: at || 0, list: rules, icons };
}

// Для страницы: ближайшие даты (от сегодня на год вперёд), по порядку
function upcoming(list, now) {
  const today = ymd(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
  const out = [];
  (list || []).forEach((h, i) => {
    if (!h.on) { return; }
    for (const y of [now.getFullYear(), now.getFullYear() + 1]) {
      const d = dateIn(h, y);
      if (d && d >= today) { out.push({ i, d }); break; }
    }
  });
  return out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.i - b.i));
}

function iconList() {
  return Object.keys(ICONS).map((k) => ({ id: k, title: ICONS[k].title, anim: ICONS[k].anim, svg: ICONS[k].svg }));
}

// Номер набора рисунков: менять при изменении рисунков — телевизоры заберут новые (входит в holAt)
const REV = 4;   // 4 — восьмиконечная звезда вместо семиконечной (1.2.5, 24.12); 3 — объёмные PNG и флаг Украины (1.0.10)

module.exports = { REV, ICONS, easter, dateIn, clean, forTv, upcoming, iconList };
