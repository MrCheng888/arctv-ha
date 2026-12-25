// Продолжение просмотра (1.0.9, ES5). Телевизор выключили кнопкой питания (или ушли в другое приложение),
// не выйдя из канала в меню, — при следующем запуске приложения (Orsay; Tizen, если телевизор выгрузил
// приложение) и после пробуждения (Tizen) продолжается тот же канал, архив с места остановки (на 10 с раньше;
// если смотрели эфир — архив с момента выключения). Место запоминается в телевизоре раз в минуту, пока идёт
// просмотр, и сразу — при запуске канала, перемотке, паузе, уходе в фон.
// Любое исключение — у канала нет архива, архив уже не достаёт, расширенная или закрытая группа, прошло
// больше 3 суток — экран групп. Выход из канала в меню (Return, Stop) и выход из приложения запись стирают.
var Resume = {
  KEY: 'arctv.resume', MAX_MS: 3 * 86400 * 1000, EVERY_MS: 60000, MARGIN_SEC: 60, timer: null
};

Resume.get = function () {
  var t = U.store.get(Resume.KEY), r = null;
  if (!t) { return null; }
  try { r = JSON.parse(t); } catch (e) { r = null; }
  if (!r || !r.ck || !r.pos || !r.at || U.nowMs() - r.at > Resume.MAX_MS || r.at > U.nowMs() + 600000) { Resume.clear(); return null; }
  return r;
};

Resume.clear = function () { U.store.del(Resume.KEY); };

// Можно ли продолжать этот канал вообще (без закрытых, расширенных и каналов без архива)
Resume.ok = function (ch) { return !!(ch && ch.g && !ch.g.adult && !ch.g.ext && ch.rec > 0); };

// Текущее место: при перемотке — куда перематываем, в архиве — позиция, в эфире — «сейчас»
Resume.pos = function () {
  return Math.floor(UI.seekPending ? UI.seekTarget : (Player.mode === 'archive' ? Player.archivePosition() : U.nowSec()));
};

// Запомнить место (force — и на паузе: в момент нажатия паузы)
Resume.save = function (force) {
  var ch = Player.channel;
  if (UI.screen !== 'player' || Player.mode === 'stop' || !ch) { return; }
  if (Player.paused && !force) { return; }            // на паузе место не движется — запомнено при нажатии
  if (!Resume.ok(ch)) { Resume.clear(); return; }
  U.store.set(Resume.KEY, JSON.stringify({ pl: Main.plId || 0, ck: UI.favKey(ch), ch: ch.num + ' ' + ch.name, pos: Resume.pos(), at: U.nowMs() }));
};

Resume.start = function () {
  if (Resume.timer) { return; }
  Resume.timer = setInterval(function () { if (!Main.asleep) { Resume.save(false); } }, Resume.EVERY_MS);
};

// Канал записи в загруженном плейлисте и можно ли его продолжить; иначе null
Resume.channel = function (r) {
  var ch = UI.saveChannel({ ck: r.ck });
  if (!Resume.ok(ch)) { return null; }
  if (r.pos - UI.SV_BACK < U.nowSec() - ch.rec * 86400 + Resume.MARGIN_SEC) { return null; }   // архив уже не достаёт
  return ch;
};

// Запустить по записи (плейлист уже загружен); не получилось — запись стираем, остаётся экран групп
Resume.play = function (r) {
  var ch = r ? Resume.channel(r) : null;
  if (!ch) { Resume.clear(); return false; }
  // ближе «границы эфира» к «сейчас» — эфир (решает Player.playArchive)
  UI.startChannel(UI.useGroupOf(ch), r.pos - UI.SV_BACK);
  UI.showInfo(true);
  return true;
};

// При запуске приложения: какой плейлист открыть, чтобы продолжить (null — продолжать нечего)
Resume.atStart = function () {
  var r = Resume.get();
  if (!r) { return null; }
  if (Main.multi()) { return Main.plById(r.pl) ? r : null; }
  return r;
};
