#!/usr/bin/env python3
"""Команда Marantz M-CR611 по telnet (порт 23): marantz_telnet.py АДРЕС КОМАНДА, например 192.168.1.61 "BDSKIP +".

Аппарат слышит команду только через секунду после подключения и держит одну связь — нажатия идут по очереди.
Для shell_command Home Assistant, вызывает карточка arctv-music-card. 26.12.2026.
"""
import fcntl
import re
import socket
import sys
import time

WAIT = 1.0      # с, от подключения до команды: 0,6 мало, 1,0 проверено
QUEUE = 8       # с, дольше в очереди не ждать: нажатие уже устарело


def main() -> int:
    host, cmd = sys.argv[1], " ".join(sys.argv[2:]).strip()
    if not re.fullmatch(r"[A-Z0-9 ?+/-]{2,24}", cmd):
        print("Недопустимая команда", file=sys.stderr)
        return 2
    end = time.monotonic() + QUEUE
    with open("/tmp/marantz_telnet.lock", "w") as lock:
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.monotonic() > end:
                    print("Занято", file=sys.stderr)
                    return 3
                time.sleep(0.05)
        with socket.create_connection((host, 23), 4) as s:
            time.sleep(WAIT)
            s.sendall((cmd + "\r").encode("ascii"))
            time.sleep(0.4)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except OSError as err:
        print(f"Нет связи: {err}", file=sys.stderr)
        sys.exit(1)
