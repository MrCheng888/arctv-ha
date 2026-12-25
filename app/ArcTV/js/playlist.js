// Разбор плейлиста M3U (ES5)
var Playlist = {};

// Разбирает строку #EXTINF: возвращает {attrs:{}, name:''}
Playlist.parseExtinf = function (line) {
  var i = line.indexOf(':');
  var s = i >= 0 ? line.substring(i + 1) : line;
  var inQ = false, cut = -1, k, ch;
  for (k = 0; k < s.length; k++) {
    ch = s.charAt(k);
    if (ch === '"') { inQ = !inQ; }
    else if (ch === ',' && !inQ) { cut = k; break; }
  }
  var head = cut >= 0 ? s.substring(0, cut) : s;
  var name = cut >= 0 ? s.substring(cut + 1) : '';
  var attrs = {};
  var re = /([A-Za-z0-9_\-]+)="([^"]*)"/g, m;
  while ((m = re.exec(head)) !== null) { attrs[m[1].toLowerCase()] = m[2]; }
  return { attrs: attrs, name: U.decodeEntities(name.replace(/^\s+|\s+$/g, '')) };
};

// Расширенная группа: отмечена на сервере (EXT_GROUPS); видна только в расширенном режиме
Playlist.isExt = function (groupName) { return (CONFIG.EXT_GROUPS || []).indexOf(groupName) >= 0; };

// Закрытая группа: слова в названии (ADULT_KEYWORDS) или отмечена вручную на сервере (CLOSED_GROUPS)
Playlist.isAdult = function (groupName) {
  var low = groupName.toLowerCase(), i, man = CONFIG.CLOSED_GROUPS || [];
  for (i = 0; i < man.length; i++) { if (man[i] === groupName) { return true; } }
  for (i = 0; i < CONFIG.ADULT_KEYWORDS.length; i++) {
    if (low.indexOf(CONFIG.ADULT_KEYWORDS[i]) >= 0) { return true; }
  }
  return false;
};

// Возвращает {epgUrl, catchupType, groups:[{name,adult,channels:[]}], channels:[]}
Playlist.parse = function (text) {
  if (text.charCodeAt(0) === 0xFEFF) { text = text.substring(1); }
  var lines = text.split(/\r?\n/);
  var result = { epgUrl: '', catchupType: '', catchupSource: '', catchupDays: 0, groups: [], channels: [] };
  var groupIndex = {};
  var pending = null, pendingGroup = '';
  var i, line;

  for (i = 0; i < lines.length; i++) {
    line = lines[i].replace(/^\s+|\s+$/g, '');
    if (!line) { continue; }

    if (line.indexOf('#EXTM3U') === 0) {
      var h = Playlist.parseExtinf('#EXTM3U:' + line.substring(7) + ',');
      result.epgUrl = h.attrs['url-tvg'] || h.attrs['x-tvg-url'] || '';
      result.catchupType = (h.attrs['catchup-type'] || h.attrs['catchup'] || '').toLowerCase();
      result.catchupSource = h.attrs['catchup-source'] || '';
      result.catchupDays = parseInt(h.attrs['catchup-days'] || h.attrs['tvg-rec'] || '0', 10) || 0;
      continue;
    }
    if (line.indexOf('#EXTINF') === 0) {
      pending = Playlist.parseExtinf(line);
      pendingGroup = '';
      continue;
    }
    if (line.indexOf('#EXTGRP:') === 0) {
      pendingGroup = line.substring(8).replace(/^\s+|\s+$/g, '');
      continue;
    }
    if (line.charAt(0) === '#') { continue; }

    // строка с адресом потока
    if (pending) {
      var gname = pending.attrs['group-title'] || pendingGroup || 'Без группы';
      var rec = parseInt(pending.attrs['tvg-rec'] || pending.attrs['catchup-days'] || pending.attrs['timeshift'] || '0', 10);
      if (isNaN(rec)) { rec = 0; }
      var cType = (pending.attrs['catchup'] || pending.attrs['catchup-type'] || '').toLowerCase();
      // своей глубины архива нет, а в заголовке плейлиста указана (catchup-days) — берём её
      if (!rec && result.catchupDays && (cType || result.catchupType) && cType !== 'disabled') { rec = result.catchupDays; }
      var ch = {
        name: pending.name || pending.attrs['tvg-name'] || 'Канал',
        url: line,
        group: gname,
        tvgId: pending.attrs['tvg-id'] || '',
        logo: pending.attrs['tvg-logo'] || '',
        rec: rec,
        catchup: cType || result.catchupType,
        catchupSource: pending.attrs['catchup-source'] || result.catchupSource,
        num: 0
      };
      var g = groupIndex[gname];
      if (!g) {
        g = { name: gname, adult: Playlist.isAdult(gname), ext: false, channels: [], index: result.groups.length };
        g.ext = !g.adult && Playlist.isExt(gname);
        groupIndex[gname] = g;
        result.groups.push(g);
      }
      ch.num = 0;                            // номер — в Playlist.renumber
      ch.gi = g.channels.length;             // позиция в своей группе
      ch.g = g;
      g.channels.push(ch);
      result.channels.push(ch);
      pending = null;
    }
  }
  Playlist.renumber(result);
  return result;
};

// Сквозные номера по группам: все каналы первой группы подряд, потом второй и т. д. (порядок групп —
// как в плейлисте), потом расширенные, закрытые группы — в конце. Провайдер дописывает новые каналы в конец плейлиста,
// а так в группе номера идут без пропусков. Список каналов переставляется в порядке номеров.
Playlist.renumber = function (result) {
  var order = [], all = [], i, j, g, pass;
  // сначала основные, потом расширенные, потом закрытые
  for (pass = 0; pass < 3; pass++) {
    for (i = 0; i < result.groups.length; i++) {
      g = result.groups[i];
      if ((g.adult ? 2 : (g.ext ? 1 : 0)) === pass) { order.push(g); }
    }
  }
  for (i = 0; i < order.length; i++) {
    g = order[i];
    for (j = 0; j < g.channels.length; j++) { g.channels[j].num = all.length + 1; all.push(g.channels[j]); }
  }
  result.channels = all;
};

// ----- ссылка на архив -----
// Режим берётся из плейлиста (catchup / catchup-type, catchup-source):
//   shift (по умолчанию)  ссылка?utc=<начало>&lutc=<сейчас>            (ваш провайдер, Flussonic timeshift_abs)
//   flussonic / fs         .../index-<начало>-<длительность>.m3u8
//   append                 ссылка + catchup-source с подстановками
//   default                catchup-source целиком с подстановками
// Подстановки: {utc} ${start} {start} {lutc} ${now} {now} {timestamp} ${timestamp} {utcend} ${end} {end}
//              {duration} ${duration} {offset} ${offset} {Y} {m} {d} {H} {M} {S} (время начала, UTC)

Playlist.fill = function (tpl, start, now) {
  var d = new Date(start * 1000), dur = Math.max(0, now - start), map = {
    'utc': start, 'start': start, 'lutc': now, 'now': now, 'timestamp': now,
    'utcend': now, 'end': now, 'duration': dur, 'offset': dur,
    'Y': d.getUTCFullYear(), 'm': U.pad2(d.getUTCMonth() + 1), 'd': U.pad2(d.getUTCDate()),
    'H': U.pad2(d.getUTCHours()), 'M': U.pad2(d.getUTCMinutes()), 'S': U.pad2(d.getUTCSeconds())
  };
  return tpl.replace(/\$?\{([A-Za-z]+)\}/g, function (m, k) { return map.hasOwnProperty(k) ? String(map[k]) : m; });
};

Playlist.archiveUrl = function (ch, startSec, nowSec) {
  var url = ch.url, start = Math.floor(startSec), now = Math.floor(nowSec), type = ch.catchup || 'shift', sep, m;
  if ((type === 'append') && ch.catchupSource) { return url + Playlist.fill(ch.catchupSource, start, now); }
  if ((type === 'default' || type === 'append') && ch.catchupSource) {
    return /^https?:/.test(ch.catchupSource) ? Playlist.fill(ch.catchupSource, start, now) : url + Playlist.fill(ch.catchupSource, start, now);
  }
  if (type === 'flussonic' || type === 'fs' || type === 'flussonic-hls') {
    m = /^(.*\/)([^\/?]+)\.m3u8(\?.*)?$/.exec(url);
    if (m) {
      return m[1] + (m[2] === 'mono' || m[2] === 'video' ? m[2] : 'index') + '-' + start + '-' + Math.max(0, now - start) + '.m3u8' + (m[3] || '');
    }
  }
  sep = url.indexOf('?') >= 0 ? '&' : '?';
  return url + sep + 'utc=' + start + '&lutc=' + now;
};
