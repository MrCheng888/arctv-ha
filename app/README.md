# ArcTV — исходники приложения для телевизоров

Приложение «Наталкин Кинозал» для Samsung Tizen и Orsay. Версия здесь — **1.8.0** (код — как в 1.3.1). Сервер — в [`../arctv/app`](../arctv/app), интеграция HA — в [`../custom_components/arctv`](../custom_components/arctv).

Решение владельца 25.12.2026: исходники хранятся здесь, чтобы не потерялись (прежнее решение «в репозиторий не класть» отменено). Репозиторий читается без входа: пароли, ключи, сертификаты (`*.p12`) и адреса плейлистов сюда не класть.

| Папка | Что |
|---|---|
| `ArcTV/` | приложение Tizen: `index.html`, `js/`, `css/`, `config.xml`, `install.ps1` |
| `ArcTV-Orsay/` | слой Orsay и сборка `build_orsay.py` (берёт код из `../ArcTV`) |
| `ArcTV-icon/` | логотип, иконки, значки праздников |
| `ArcTV-tests/` | проверки (Node 18+) |

## Как выпускать

1. Код — ES5: без `let`, `const`, стрелочных функций и шаблонных строк (старые движки телевизоров).
2. Номер — общий для приложения, сервера и интеграции: сейчас **1.8.0** (решение владельца 26.12.2026); интеграция — 1.8.5, исправления только в ней. Меняется в пяти местах: `ArcTV/config.xml`, `VERSION` в `ArcTV/js/server.js`, `arctv/config.yaml`, `arctv/app/package.json`, `custom_components/arctv/manifest.json`.
3. Проверки: `node app/ArcTV-tests/strict_test.js`, так же `epg_test.js`, `notify_test.js`, `ha_test.js`, `peer_test.js` (около минуты), `saver_test.js`.
4. Orsay: `python3 app/ArcTV-Orsay/build_orsay.py` → `ArcTV_Orsay_<версия>.zip`. Папка `build/` и zip в git не хранятся.
5. Отдельный коммит с названием `app <версия>: что изменено` (например, 1.2.8 — `e71edf6`). Метки не ставим.
6. Владельцу — полный архив `ArcTV_<версия>.zip` (`ArcTV`, `ArcTV-Orsay` с собранным zip, `ArcTV-server/app` = `arctv/app`, `ArcTV-HA` = этот репозиторий без `app/`, `ArcTV-icon`, `ArcTV-tests`, `ArcTV.md`). Архив для перехода — только по просьбе.
7. Подпись и установка Tizen — у владельца: `install.ps1`, профиль White.

Сервер правится в `arctv/app`. Обновлять дополнение HA и NAS — только с согласия владельца.
