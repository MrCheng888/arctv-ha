// Строгое правило закрытых групп на телевизоре (1.0.1). Запуск: node ArcTV-tests/strict_test.js
const fs = require('fs'), vm = require('vm'), path = require('path');
const mem = {};
const ctx = { console, setInterval() {}, setTimeout, CONFIG: { SERVER_URL: 'http://ha', SERVER_URL_BACKUP: 'http://nas' },
  U: { store: { get: (k) => (k in mem ? mem[k] : null), set: (k, v) => { mem[k] = v; }, del: (k) => { delete mem[k]; } }, nowMs: () => Date.now(), get() {} } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'ArcTV', 'js', 'server.js'), 'utf8') + ';this.Srv=Srv;', ctx);
const Srv = ctx.Srv, C = ctx.CONFIG; let ok = 0, bad = 0;
const t = (n, c, x) => { if (c) { ok++; console.log('  ✔ ' + n); } else { bad++; console.log('  ✘ ' + n, JSON.stringify(x)); } };
// 1) ответ основного: «Кино 2» закрыта, Кухне закрытые запрещены
const haResp = { config: { ADULT_KEYWORDS: ['взросл', '18+'], CLOSED_ALLOWED: false }, pls: [{ id: 1, CLOSED_GROUPS: ['Кино 2'] }] };
Srv.onBackup = false; Srv.savePrim(haResp); Srv.apply(haResp.config);
t('на HA: флажок «нельзя» как на HA', C.CLOSED_ALLOWED === false);
// 2) переход на NAS со старыми данными: там группа открыта, флажок «можно», слов меньше
Srv.onBackup = true;
const nasResp = { config: { ADULT_KEYWORDS: ['взросл'], CLOSED_ALLOWED: true }, pls: [{ id: 1, CLOSED_GROUPS: [] }] };
Srv.apply(nasResp.config);
t('на NAS: флажок остаётся «нельзя»', C.CLOSED_ALLOWED === false, C.CLOSED_ALLOWED);
t('на NAS: слова — объединение', C.ADULT_KEYWORDS.indexOf('18+') >= 0, C.ADULT_KEYWORDS);
t('на NAS: «Кино 2» закрыта, хотя NAS прислал открытой', JSON.stringify(Srv.strictGroups(1, nasResp.pls[0].CLOSED_GROUPS)) === '["Кино 2"]');
t('на NAS: закрытое на NAS тоже закрыто', JSON.stringify(Srv.strictGroups(1, ['Ночное'])) === '["Ночное","Кино 2"]');
// 3) на HA открыли — пока NAS не обновлён, на NAS закрыта
Srv.onBackup = false;
const ha2 = { config: { ADULT_KEYWORDS: ['взросл', '18+'], CLOSED_ALLOWED: true }, pls: [{ id: 1, CLOSED_GROUPS: [] }] };
Srv.savePrim(ha2); Srv.apply(ha2.config);
t('на HA открыли: на HA открыта', JSON.stringify(Srv.strictGroups(1, [])) === '[]' && C.CLOSED_ALLOWED === true);
Srv.onBackup = true;
t('на NAS (не обновлён): по-прежнему закрыта', JSON.stringify(Srv.strictGroups(1, ['Кино 2'])) === '["Кино 2"]');
t('на NAS (обновлён): открыта', JSON.stringify(Srv.strictGroups(1, [])) === '[]');
// 4) ответ запасного не перезаписывает память основного
const before = mem['arctv.prim']; Srv.onBackup = true;
t('ответ NAS память основного не трогает', mem['arctv.prim'] === before);
console.log('Итого: ' + ok + ' ✔, ' + bad + ' ✘'); process.exit(bad ? 1 : 0);
