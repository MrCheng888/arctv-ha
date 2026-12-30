"""ArcTV: константы."""
DOMAIN = "arctv"
CONF_URL = "url"
CONF_KEY = "key"
DEFAULT_URL = "http://9a2b6b82-arctv:8090"
SERVER_ID = "server"
WAIT_TIMEOUT = 40
TIZEN_APP_ID = "ArcTVPlay1.ArcTV"   # код приложения на Tizen (config.xml) — запуск через интеграцию Samsung (1.1.4)
CONF_LAMPA_TVS = "lampa_tvs"   # 1.4.0: телевизоры только с Lampa (без ArcTV) — их объекты из интеграции телевизора
CONF_DOOR_CAMERA = "door_camera"   # 1.5.0: камера домофона для окна в Lampa
CONF_DOOR_OPEN = "door_open"       # скрипты кнопок окна: открыть дверь, сбросить вызов
CONF_DOOR_HANGUP = "door_hangup"
CONF_TORR = "torr"                 # 1.9.0: прослойка к TorrServer для старых Samsung: «порт=адрес:порт|запасной:порт»
CONF_TORR_TVS = "torr_tvs"         # порт открыт, пока включён один из них
