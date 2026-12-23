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
| Медиаплеер | `media_player.arctv_spalnia` | выкл / вкл (меню) / воспроизведение / пауза; канал, передача, логотип; управление (1.1.1) — ниже |
| Канал | `sensor.arctv_spalnia_channel` | «5 Первый» |
| Передача | `sensor.arctv_spalnia_program` | по программе передач; в архиве — в месте просмотра |
| Режим | `sensor.arctv_spalnia_mode` | off / menu / cams / live / archive / paused |
| Отставание от эфира | `sensor.arctv_spalnia_behind_live` | мин; эфир — 0, меню / выключен — нет значения |
| Время просмотра за сегодня | `sensor.arctv_spalnia_watch_time_today` | мин, с полуночи; в долгосрочной статистике |
| На связи | `binary_sensor.arctv_spalnia_online` | телевизор включён и держит связь с сервером |
| Сервер (диагностика) | `sensor.arctv_spalnia_server` | основной / запасной |
| Версия приложения (диагностика) | `sensor.arctv_spalnia_app_version` | |
| Последняя связь (диагностика) | `sensor.arctv_spalnia_last_seen` | до минуты |
| Следующий / предыдущий канал, В эфир, В меню | `button.arctv_spalnia_next_channel`, `…_previous_channel`, `…_to_live`, `…_to_menu` | кнопки управления (1.1.1) |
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

### Управление (1.1.1)

Нужно приложение 1.1.1+ на телевизоре (у старых медиаплеер — только просмотр, кнопки недоступны). Команды идут
по каналу домофона — на экране сразу; выключенному телевизору (или со скрытым приложением) — ошибка «не на связи».
Каналы закрытых групп в HA не видны и не включаются; пока смотрят закрытый канал, кнопки плеера не действуют.

- **Пауза / продолжить**, **стоп** — выйти из канала в меню.
- **⏮ / ⏭ — передачи**, как треки: ⏮ дальше 30 с от начала передачи — в её начало, иначе — в начало предыдущей;
  ⏭ — в начало следующей (догнали эфир — эфир; в эфире ⏭ ничего не делает). Только у каналов с архивом.
- **Ползунок** — место внутри текущей передачи (длина — передача по программе; у каналов без программы — час).
- **Обзор медиа** — группы и каналы телевизора, как на экране (Избранное, свои названия и порядок); нажатие включает канал.
- **Кнопки**: следующий / предыдущий канал группы, «В эфир» (из архива), «В меню».

```yaml
# Канал по номеру или названию
- action: media_player.play_media
  target:
    entity_id: media_player.arctv_kukhnia
  data:
    media_content_type: channel
    media_content_id: "206"        # или "HGTV"
# Пауза / продолжить / в меню
- action: media_player.media_pause
  target:
    entity_id: media_player.arctv_spalnia
- action: button.press
  target:
    entity_id: button.arctv_spalnia_to_live
```

**Питание (1.1.1).** ArcTV → «Настроить»: для каждого телевизора — его объект из интеграции Samsung Smart TV.
Тогда у медиаплеера ArcTV есть «Включить» / «Выключить» и громкость (интеграция 1.1.2: что умеет объект Samsung — шаг, «без звука», уровень) — команда уходит этому объекту. Выключает Samsung сам;
включение Tizen по сети — автоматизация «ArcTV контроль» (`automation.tv_spalnia_vkliuchenie`): триггер
`samsungtv.turn_on` для `media_player.tv_home_bedroom` → `wake_on_lan.send_magic_packet`, MAC `c0:48:e6:9c:85:92`,
4 раза через 3 с на два адреса (один пакет телевизор иногда пропускает — 24.12). На Tizen «Включить» у ArcTV ещё и запускает
приложение (интеграция 1.1.4: через `play_media` Samsung, код `ArcTVPlay1.ArcTV`); уже включённому — только запускает. Отдельного пункта «включение по сети»
в меню UE32M5500 нет, но по кабелю работает. Orsay (Кухня, Гостиная) по сети не включаются.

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
