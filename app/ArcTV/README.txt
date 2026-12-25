ArcTV 0.4.2 — IPTV-плеер для Samsung Tizen 3.0 (полная памятка — ArcTV.md)

1. Откройте js\config.js (образец — config.example.js): SERVER_URL — адрес домашнего сервера,
   PLAYLIST_URL — ссылка на плейлист (запасной путь без сервера).
2. Соберите, подпишите профилем White и установите (PowerShell, из папки ArcTV):
   C:\tizen-studio\tools\sdb connect 192.168.1.53
   C:\tizen-studio\tools\ide\bin\tizen build-web -- .
   C:\tizen-studio\tools\ide\bin\tizen package -t wgt -s White -- .buildResult
   C:\tizen-studio\tools\ide\bin\tizen install -n ArcTV.wgt -t UE32M5500 -- .buildResult

Пульт: стрелки, OK, Назад; ЗЕЛЁНАЯ — программа передач канала; КРАСНАЯ — в Избранное / убрать; цифры — номер канала (сквозной по всему списку); 0 — обновить плейлист и программу;
в плеере: Channel Up/Down — следующий/предыдущий канал, вниз — панель канала, OK — список каналов, INFO — панель,
влево/вправо — архив -2/+2 мин (удержание по 10), RW/FF — +-10 мин.
Выход из приложения — Exit (или Return на экране групп), затем ещё раз той же кнопкой (Exit — Exit, Return — Return).
Если установка даст ошибку, уберите в config.xml строки <tizen:privilege .../> и повторите.
