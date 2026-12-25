// Значки праздников (0.6.8, ES5): слева от заголовка на экранах «Плейлисты», «Группы», «Каналы».
// Календарь (правила дат) и рисунки задаются на странице сервера. Телевизор забирает их, когда на сервере
// изменилось (holAt в /api/config), и хранит у себя до следующего изменения; без сервера — по сохранённому.
// Праздник показывается весь день, 0:00–24:00 по часам телевизора (сверены с сервером).
var Hol = {
  at: 0,          // время изменения календаря на сервере
  list: [],       // правила: {kind: year|once|easter, d, off, icon}
  icons: {},      // {имя: {svg, anim}}
  key: '',        // что сейчас нарисовано (дата + экран): перерисовка только при изменении
  animTimer: null,
  ANIM_MIN_MS: 60000, ANIM_MAX_MS: 60000, ANIM_LEN_MS: 3000   // оживают раз в минуту на 3 с
};

Hol.init = function () {
  var raw = U.store.get('arctv.hol'), o = null;
  try { o = raw ? JSON.parse(raw) : null; } catch (e) { o = null; }
  if (o) { Hol.at = o.at || 0; Hol.list = o.list || []; Hol.icons = o.icons || {}; }
  Hol.planAnim();
};

// Из /api/config: календарь на сервере изменился — забрать и сохранить
Hol.sync = function (at) {
  at = +at || 0;
  if (at === Hol.at || !Srv.enabled()) { return; }
  U.get(Srv.url + '/api/holidays' + Srv.q(), { timeout: 5000 }, function (err, text) {
    var o = null;
    if (!err) { try { o = JSON.parse(text); } catch (e) { o = null; } }
    if (!o || !o.list) { return; }
    Hol.at = o.at || at;
    Hol.list = o.list;
    Hol.icons = o.icons || {};
    U.store.set('arctv.hol', JSON.stringify({ at: Hol.at, list: Hol.list, icons: Hol.icons }));
    Hol.key = null;   // не '' — иначе переход «был значок → нет значков» не перерисовывался (1.0.19)
    Hol.render();
  });
};

// Православная Пасха в году y: [месяц 1–12, день] по григорианскому календарю (годы 1900–2099)
Hol.easter = function (y) {
  var a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7,
    m = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1,
    dt = new Date(Date.UTC(y, m - 1, day + 13));
  return dt;
};

Hol.pad = function (n) { return (n < 10 ? '0' : '') + n; };

// Значки на сегодня (по местному времени телевизора)
Hol.today = function () {
  var now = new Date(U.nowSec() * 1000), y = now.getFullYear(),
    md = Hol.pad(now.getMonth() + 1) + '-' + Hol.pad(now.getDate()), ymd = y + '-' + md,
    out = [], i, h, e, seen = {};
  for (i = 0; i < Hol.list.length; i++) {
    h = Hol.list[i];
    if (!Hol.icons[h.icon] || seen[h.icon]) { continue; }
    if (h.kind === 'year' && h.d === md) { out.push(h.icon); seen[h.icon] = true; }
    else if (h.kind === 'once' && h.d === ymd) { out.push(h.icon); seen[h.icon] = true; }
    else if (h.kind === 'easter') {
      e = Hol.easter(y);
      e.setUTCDate(e.getUTCDate() + (h.off || 0));
      if (e.getUTCFullYear() === y && Hol.pad(e.getUTCMonth() + 1) + '-' + Hol.pad(e.getUTCDate()) === md) { out.push(h.icon); seen[h.icon] = true; }
    }
  }
  return out;
};

// Нарисовать значки перед заголовком (вызывается при перерисовке экрана и раз в 5 с из UI.tick)
Hol.render = function () {
  var box = UI.el('holi'), title = UI.el('title'), icons, key, i, html = '', ic;
  if (!box || !title) { return; }
  icons = (UI.screen === 'pls' || UI.screen === 'groups' || UI.screen === 'channels') ? Hol.today() : [];
  key = icons.join(',');
  if (key === Hol.key) { return; }
  Hol.key = key;
  for (i = 0; i < icons.length; i++) {
    ic = Hol.icons[icons[i]];
    html += '<span class="hol-ic hol-' + (ic.anim || 'swing') + '">' + ic.svg + '</span>';
  }
  box.innerHTML = html;
  box.style.display = icons.length ? 'block' : 'none';
  title.style.left = icons.length ? (icons.length * 64 + 8) + 'px' : '0';
};

// Раз в минуту значки «оживают» на 3 секунды
Hol.planAnim = function () {
  if (Hol.animTimer) { clearTimeout(Hol.animTimer); }
  Hol.animTimer = setTimeout(function () {
    var box = UI.el('holi');
    if (box && box.innerHTML && UI.screen !== 'player') {
      box.className = 'go';
      setTimeout(function () { box.className = ''; }, Hol.ANIM_LEN_MS);
    }
    Hol.planAnim();
  }, Hol.ANIM_MIN_MS + Math.floor(Math.random() * (Hol.ANIM_MAX_MS - Hol.ANIM_MIN_MS)));
};
