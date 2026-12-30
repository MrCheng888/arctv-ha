# Пульт для панели Home Assistant

`arctv-remote-card.js` — карточка-пульт для телевизоров Samsung с переключателем комнат (сделана 25.12.2026 по просьбе владельца). Оформление своё: чёрный корпус в любой теме, порядок кнопок как на обычном пульте. Версия 1.9.0 (30.12.2026).

- Кнопки — `remote.send_command` интеграции Samsung (`remote.*`). Верхний ряд — список «Аpps» (Спальня) или кнопки ArcTV «в эфир» / «в меню» (Кухня, Гостиная).
- Питание: включить и выключить — удерживать полсекунды; включить — только где `can_turn_on: true` (Спальня).
- Выбранная комната запоминается в браузере каждого устройства. `room: Кухня` в настройке закрепляет комнату и убирает переключатель.
- Под именем комнаты — `info`; если он равен `channel_app`, показывается канал из `channel` (Спальня: в Кинозале — канал, иначе — название приложения).
- `label` — надпись внизу пульта; без неё строки нет.
- `lampa: true` у комнаты — кнопка «Поиск в Lampa» (нужны интеграция ArcTV 1.3.0 и плагин в Lampa: Настройки → Расширения → Добавить плагин → `http://<IP HA>:8123/arctv/lampa.js`).
- Телевизор не включается по сети (нет `can_turn_on`, Orsay): при заданном `lampa_player` кнопка поиска видна, только пока Lampa открыта (карточка 1.8.0).
- `message: notify.arctv_<телевизор>_notification` у комнаты — кнопка «Написать сообщение» под поиском (карточка 1.9.0). Видна, пока на экране Lampa (`lampa_player`) или Кинозал (`arctv_mode` у `player`). Пока поле открыто, цветные клавиши пульта выбирают цвет рамки и на телевизор не уходят. Нет `message` — кнопки нет (Гостиная).
- `lampa_player` у комнаты — плеер Lampa (интеграция ArcTV 1.4.0): под именем комнаты видно фильм и время.
- `player` у комнаты — плеер ArcTV. Кнопки ⏮ ⏭ переключают серии в Lampa или передачи в Кинозале (что на экране); переключать нечего — бледные.
- Адрес панели с `?poisk=1` (например `/pult-tv/pult?poisk=1`) — открыть сразу с полем «Поиск в Lampa».
- `keys` у комнаты — замена кодов кнопок (`home: KEY_CONTENTS`); имена — `KEYS` в начале файла.

## Установка

1. Файл — в `/config/www/arctv-remote-card.js`.
2. Ресурс панелей: `/local/arctv-remote-card.js?v=<версия>`, тип «Модуль JavaScript». После замены файла поменять `?v=` — иначе телефон покажет старую.
3. Карточка (отдельная панель «Пульт», `/pult-tv`):

```json
{
 "type": "custom:arctv-remote-card",
 "rooms": [
  {
   "name": "Спальня",
   "remote": "remote.tv_home_bedroom",
   "media_player": "media_player.tv_home_bedroom",
   "can_turn_on": true,
   "info": "select.arctv_spalnia_apps",
   "top": [
    {
     "name": "Эфир",
     "icon": "mdi:antenna",
     "entity": "select.arctv_spalnia_apps",
     "option": "Прямой эфир"
    },
    {
     "name": "Кинозал",
     "icon": "mdi:movie-open",
     "entity": "select.arctv_spalnia_apps",
     "option": "Наталкин кинозал"
    },
    {
     "name": "Lampa",
     "icon": "mdi:lightbulb-outline",
     "entity": "select.arctv_spalnia_apps",
     "option": "Lampa"
    },
    {
     "name": "YouTube",
     "icon": "mdi:youtube",
     "entity": "select.arctv_spalnia_apps",
     "option": "YouTube"
    }
   ],
   "channel": "sensor.arctv_spalnia_channel",
   "channel_app": "Наталкин кинозал",
   "lampa": true,
   "lampa_player": "media_player.arctv_spalnia_lampa",
   "player": "media_player.arctv_spalnia"
  },
  {
   "name": "Кухня",
   "remote": "remote.tv_kukhnia",
   "media_player": "media_player.tv_kukhnia",
   "info": "sensor.arctv_kukhnia_channel",
   "keys": {
    "home": "KEY_CONTENTS"
   },
   "top": [
    {
     "name": "В эфир",
     "icon": "mdi:antenna",
     "entity": "button.arctv_kukhnia_to_live"
    },
    {
     "name": "В меню",
     "icon": "mdi:view-grid-outline",
     "entity": "button.arctv_kukhnia_to_menu"
    }
   ],
   "player": "media_player.arctv_kukhnia"
  },
  {
   "name": "Гостиная",
   "remote": "remote.tv_livingroom_2",
   "media_player": "media_player.tv_livingroom_2",
   "info": "sensor.arctv_gostinaia_channel",
   "keys": {
    "home": "KEY_CONTENTS"
   },
   "top": [
    {
     "name": "В эфир",
     "icon": "mdi:antenna",
     "entity": "button.arctv_gostinaia_to_live"
    },
    {
     "name": "В меню",
     "icon": "mdi:view-grid-outline",
     "entity": "button.arctv_gostinaia_to_menu"
    }
   ],
   "player": "media_player.arctv_gostinaia"
  }
 ],
 "label": "Samsung"
}
```

## Пульт для музыки — `arctv-music-card.js`

Карточка `custom:arctv-music-card` 1.14.0: питание (включить и выключить — держать полсекунды), колонки A/B (держать секунду), источники, громкость, ⏮ ⏯ ⏹ ⏭, стрелки, цифры. Экранчик
появляется, когда известно, что играет. Файл — `/config/www/arctv-music-card.js`, ресурс `/local/arctv-music-card.js?v=1.14.0`.

```json
{
 "type": "custom:arctv-music-card",
 "devices": [
  {
   "name": "Гостиная",
   "label": "Marantz",
   "media_player": "media_player.marantz_m_cr611",
   "player": "media_player.marantz_m_cr611_3",
   "app": "rest_command.marantz_command",
   "telnet": "shell_command.marantz_telnet",
   "dlna": "media_player.marantz_m_cr611_2",
   "library": {
    "search": "media-source://dlna_dms/homeserver/",
    "sections": [{"name": "Папки", "icon": "mdi:folder-music", "id": "media-source://dlna_dms/homeserver/:64$0"}]
   },
   "commands": {}
  }
 ]
}
```

- `media_player` — плеер интеграции Denon AVR; `player` — тот же аппарат в Music Assistant (название, обложка, ⏮ ⏭ для музыки из HA).
- `app` — служба для команд XML (лоток, цифры, яркость, колонки). В `configuration.yaml` или пакете:

```yaml
rest_command:
  marantz_command:
    url: "http://АДРЕС_MARANTZ/goform/{{ page }}"
    method: post
    content_type: text/xml
    timeout: 5
    payload: '<?xml version="1.0" encoding="utf-8" ?><tx>{{ body }}</tx>'
```

- `telnet` — служба для команд порта 23 (CD, сон, часы, бас). Скрипт `marantz_telnet.py` — в `/config/includes/scripts/`:

```yaml
shell_command:
  marantz_telnet: "python3 /config/includes/scripts/marantz_telnet.py АДРЕС_MARANTZ {{ cmd }}"
```

- `dlna` и `library` — кнопка «Музыка»: плеер DLNA того же аппарата и разделы сервера музыки (id — из медиабраузера HA). Нужна интеграция ArcTV 1.6.4.
  Поиск — для MiniDLNA и других серверов с поиском. Без этих настроек кнопка серая.
- `radio: true` — «Избранное» и «Добавить в избранное»: станции из Music Assistant (нужны `player` и интеграция ArcTV 1.6.5).
- «Избранное» и «Добавить в избранное» без `radio` — серые, пока для них нет строки в `commands`.
- `commands` — своя команда для кнопки: `"sleep": "SLP030"`; пустая строка — кнопка отключена. Начинается с `/` — полный адрес запроса,
  с `<` — XML через `app`, с `>` — telnet; список — каждое нажатие шлёт следующую.
  Имена кнопок: eject, sleep, clock, speaker, favadd, fav, tone, up, down, left, right, enter, back, n0–n9, plus10,
  clear, shuffle, repeat, dimmer, info, а также источники (radio, usb, server, tuner, analog, optical, cd, bluetooth) и prev, play, stop, next.
- `sources` — другие имена источников: `"optical": ["Optical In 1"]`. Несколько имён — каждое нажатие выбирает следующее.
- Второе устройство в `devices` — сверху появится переключатель.
