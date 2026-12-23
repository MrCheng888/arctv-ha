# ArcTV в Home Assistant

ArcTV («Наталкин Кинозал») — IPTV-приложение для телевизоров Samsung и домашний сервер к нему.
Здесь — всё, что от ArcTV есть в этом Home Assistant. Ключей и паролей в файле нет.

Код: GitHub `MrCheng888/arctv-ha` — дополнение (`arctv/`) и интеграция (`custom_components/arctv/`).
Подробная памятка проекта — `ArcTV.md` в архиве проекта (у владельца).

## Дополнение «ArcTV» (сервер)

- Слаг `9a2b6b82_arctv`, страница — пункт **ArcTV** в боковом меню, снаружи — `http://192.168.1.200:18090`.
- Внутри HA сервер доступен по адресу `http://9a2b6b82-arctv:8090`.
- Запасной сервер — NAS `http://192.168.1.250:18090` (Docker). Данные на него уходят с HA раз в час.
  Сервер на HA и на NAS всегда одной версии.
- Обновление: push в `arctv-ha` → «Проверить обновления» в магазине дополнений → обновить
  (с резервной копией). NAS — из терминала HA (см. памятку проекта, раздел 4б / ПЕРЕХОД.md).

## Интеграция «ArcTV» (`custom_components/arctv`)

- Ставится копированием папки `custom_components/arctv` из `arctv-ha` в `/config/custom_components/arctv`,
  затем перезапуск HA. Добавлена: «Настройки → Устройства и службы → ArcTV», адрес `http://9a2b6b82-arctv:8090`,
  ключ пустой (запросы из HA сервер узнаёт сам). Папка `custom_components` в `ha-config` не синхронизируется —
  она входит в резервные копии HA.
- **Работает только с основным сервером.** Когда телевизоры ушли на запасной (NAS), в HA они «не на связи».
- Новый телевизор («Разрешить» на странице сервера) появляется в HA сам; удалённый или запрещённый —
  удаляется из HA сам (вместе с сущностями); снова разрешили — создаётся заново с теми же кодами.
- Каналы закрытых групп в HA не видны: телевизор в это время выглядит как «в меню», время просмотра не идёт.

### Сущности

Коды: `<домен>.arctv_<телевизор>_<что>`; телевизоры — `kukhnia` (Кухня), `spalnia` (Спальня), `gostinaia` (Гостиная).

| Сущность | Пример | Что |
|---|---|---|
| Медиаплеер | `media_player.arctv_spalnia` | выкл / вкл (меню) / воспроизведение / пауза; канал, передача, логотип (только просмотр) |
| Канал | `sensor.arctv_spalnia_channel` | «5 Первый» |
| Передача | `sensor.arctv_spalnia_program` | по программе передач; в архиве — в месте просмотра |
| Режим | `sensor.arctv_spalnia_mode` | off / menu / cams / live / archive / paused |
| Отставание от эфира | `sensor.arctv_spalnia_behind_live` | мин; эфир — 0, меню / выключен — нет значения |
| Время просмотра за сегодня | `sensor.arctv_spalnia_watch_time_today` | мин, с полуночи; в долгосрочной статистике |
| На связи | `binary_sensor.arctv_spalnia_online` | телевизор включён и держит связь с сервером |
| Сервер (диагностика) | `sensor.arctv_spalnia_server` | основной / запасной |
| Версия приложения (диагностика) | `sensor.arctv_spalnia_app_version` | |
| Последняя связь (диагностика) | `sensor.arctv_spalnia_last_seen` | до минуты |
| Уведомление | `notify.arctv_spalnia_notification` | строка внизу экрана на этом ТВ; эмодзи сервер заменяет простыми символами или вырезает |

Сервер: `sensor.arctv_server_server_version`, `sensor.arctv_server_nas_version`, `sensor.arctv_server_playlist_updated`,
`sensor.arctv_server_program_guide_updated`, `sensor.arctv_server_channels`, `sensor.arctv_server_last_sync_to_nas`,
`binary_sensor.arctv_server_update_error` (текст — в атрибуте `error`), `binary_sensor.arctv_server_nas_online`,
`notify.arctv_server_notification_to_all_tvs` (на все ТВ с флажком «Уведомления» на странице сервера).

Уведомления — обычные (не скрытые) объекты: на странице устройства — карточка «Уведомители» (заголовок даёт HA, его не поменять), состояние — время последней отправки (и для `arctv.send_message`). Показывается только пришедшее, когда приложение на экране; пришедшее, пока ТВ выключен или приложение скрыто, — не показывается.

Вызов уведомления (в автоматизации или скрипте, раздел действий):

```yaml
# Обычное (по умолчанию): белый текст, белая рамка
- action: notify.send_message
  target:
    entity_id: notify.arctv_spalnia_notification   # один ТВ; на все — notify.arctv_server_notification_to_all_tvs
  data:
    message: "Стиральная машина закончила стирку"

# Цветное: рамка и фон цвета color (red, yellow, green, blue)
- action: arctv.send_message
  target:
    entity_id: notify.arctv_spalnia_notification
  data:
    message: "Протечка воды в ванной!"
    color: red
```

`arctv.send_message` без `color` — тоже обычное. Цвет — с приложения 1.0.19 (старые показывают как обычное); короткий текст — по центру строки. На все ТВ — только телевизорам с флажком «Уведомления» на странице сервера; на конкретный ТВ — ему всегда.

### Журнал и история (в `configuration.yaml`)

- **Журнал активности** — без шумных сущностей (`logbook: exclude: entity_globs`): `sensor.arctv_*_channel`,
  `sensor.arctv_*_program`, `sensor.arctv_*_mode`, `sensor.arctv_*_last_seen`, `sensor.arctv_server_playlist_updated`,
  `sensor.arctv_server_program_guide_updated`, `sensor.arctv_server_last_sync_to_nas`, `notify.arctv_*`.
  Вместо канала интеграция пишет запись «смотрят «5 Первый» — Новости», когда канал продержался больше минуты.
- **История** — без «Последней связи» (`recorder: exclude: entity_globs: sensor.arctv_*_last_seen`).

## Домофон

- Пакет `includes/packages/arctv.yaml`: `rest_command.arctv_doorbell`, адрес с ключом — секрет `arctv_doorbell_url`
  в `secrets.yaml` (только там). Автоматизация «Домофон Entrance» шлёт `ring` / `end` — их не заменять.
- Окно звонка показывается на телевизорах с флажком «Домофон» на странице сервера.
