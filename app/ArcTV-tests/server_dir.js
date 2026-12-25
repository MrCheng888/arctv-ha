// Где лежит сервер: в архиве — ArcTV-server/app, в репозитории arctv-ha — arctv/app (папка app/ рядом).
const fs = require('fs'), path = require('path');
const DIR = [path.join(__dirname, '..', 'ArcTV-server', 'app'), path.join(__dirname, '..', '..', 'arctv', 'app')].find((d) => fs.existsSync(d));
module.exports = (...p) => path.join(DIR, ...p);
