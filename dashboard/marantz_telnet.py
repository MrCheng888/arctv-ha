#!/usr/bin/env python3
"""Команда Marantz M-CR611 по telnet (порт 23): marantz_telnet.py АДРЕС КОМАНДА, например 192.168.1.61 "BDSKIP +".

Сначала спрашиваем громкость (MV?): ответил — значит, слушает. Связь одна, нажатия идут по очереди; закрываем её аккуратно:
от оборванных связей аппарат зависает. Пока на нём открыто меню настроек, команды CD он пропускает.
Для shell_command Home Assistant, вызывает карточка arctv-music-card. 26.12.2026.
"""
import fcntl
import re
import socket
import sys
import time

READY = 3.0     # с, сколько ждать ответа на MV?
HOLD = 0.5      # с, подержать связь после команды
QUEUE = 8       # с, дольше в очереди не ждать: нажатие уже устарело


def read(s: socket.socket) -> bytes | None:
    """Что пришло; b"" — пока ничего, None — связь закрыта."""
    try:
        return s.recv(1024) or None
    except TimeoutError:
        return b""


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
            s.settimeout(0.1)
            start = asked = time.monotonic()
            s.sendall(b"MV?\r")
            seen = b""
            while not re.search(rb"MV\d", seen) and time.monotonic() - start < READY:
                if time.monotonic() - asked > 1:   # спросить ещё раз
                    asked = time.monotonic()
                    s.sendall(b"MV?\r")
                got = read(s)
                if got is None:
                    raise OSError("аппарат закрыл связь")
                seen += got
            s.sendall((cmd + "\r").encode("ascii"))
            end = time.monotonic() + HOLD
            while time.monotonic() < end:
                read(s)
            s.shutdown(socket.SHUT_WR)
            end = time.monotonic() + 0.5
            while time.monotonic() < end and read(s) is not None:   # дочитать до закрытия с той стороны
                pass
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except OSError as err:
        print(f"Нет связи: {err}", file=sys.stderr)
        sys.exit(1)
