"""ArcTV: данные с сервера ArcTV (основного, в дополнении HA).

Состояние берётся с /api/ha/state, дальше интеграция держит ожидающий запрос /api/ha/wait:
сервер отвечает сразу, как что-то изменилось на телевизорах (канал, пауза, на связи), или через 25 с.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

import aiohttp

from homeassistant.core import HomeAssistant
from homeassistant.helpers.aiohttp_client import async_get_clientsession
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .const import DOMAIN, WAIT_TIMEOUT

_LOGGER = logging.getLogger(__name__)


class ArcTVApi:
    """Запросы к серверу ArcTV."""

    def __init__(self, hass: HomeAssistant, url: str, key: str | None) -> None:
        self.url = url.rstrip("/")
        self.key = key or ""
        self.hass = hass
        self.session = async_get_clientsession(hass)

    def _headers(self) -> dict[str, str]:
        return {"X-ArcTV-Key": self.key} if self.key else {}

    async def state(self) -> dict[str, Any]:
        return await self._get("/api/ha/state", 15)

    async def wait(self, seq: int) -> dict[str, Any]:
        return await self._get(f"/api/ha/wait?seq={seq}", WAIT_TIMEOUT)

    async def command(self, dev: str, cmd: str, **args: Any) -> None:
        """Команда телевизору (1.1.1): ch, chnext, chprev, pause, play, toggle, prev, next, seek, live, menu."""
        body: dict[str, Any] = {"dev": dev, "cmd": cmd, **{k: v for k, v in args.items() if v is not None}}
        async with self.session.post(
            self.url + "/api/ha/cmd", json=body, headers=self._headers(), timeout=aiohttp.ClientTimeout(total=10)
        ) as r:
            if r.status != 200:
                try:
                    msg = (await r.json(content_type=None)).get("error") or ""
                except Exception:  # noqa: BLE001
                    msg = (await r.text())[:200]
                raise ArcTVError(msg or f"HTTP {r.status}")

    async def tree(self, dev: str) -> dict[str, Any]:
        """Каналы телевизора по группам — для «Обзора медиа» (1.1.1)."""
        return await self._get(f"/api/ha/tree?dev={dev}", 15)

    async def progs(self, ck: str) -> dict[str, Any]:
        """Передачи канала из архива (текущая и прошедшие) — для «Обзора медиа» (1.1.9)."""
        from urllib.parse import quote
        return await self._get(f"/api/ha/progs?ck={quote(ck, safe='')}", 15)

    async def _get(self, path: str, timeout: int) -> dict[str, Any]:
        async with self.session.get(
            self.url + path, headers=self._headers(), timeout=aiohttp.ClientTimeout(total=timeout)
        ) as r:
            if r.status != 200:
                text = await r.text()
                raise ArcTVError(f"{r.status}: {text[:200]}")
            return await r.json(content_type=None)

    async def notify(self, message: str, title: str | None = None, dev: str | None = None, color: str | None = None) -> None:
        from .lampa import relay_message   # 1.5.0: на экране Lampa — показать и там
        relay_message(self.hass, message, title, dev, color)
        body: dict[str, Any] = {"message": message}
        if color:
            body["color"] = color
        if title:
            body["title"] = title
        if dev:
            body["dev"] = dev
        async with self.session.post(
            self.url + "/api/ha/notify", json=body, headers=self._headers(), timeout=aiohttp.ClientTimeout(total=10)
        ) as r:
            if r.status != 200:
                raise ArcTVError(f"{r.status}: {(await r.text())[:200]}")


class ArcTVError(Exception):
    """Ошибка сервера ArcTV."""


class ArcTVCoordinator(DataUpdateCoordinator[dict[str, Any]]):
    """Состояние сервера и телевизоров; обновляется ожидающим запросом."""

    def __init__(self, hass: HomeAssistant, api: ArcTVApi) -> None:
        super().__init__(hass, _LOGGER, name=DOMAIN, update_interval=None)
        self.api = api
        self._stop = False

    async def _async_update_data(self) -> dict[str, Any]:
        try:
            return await self.api.state()
        except (aiohttp.ClientError, asyncio.TimeoutError, ArcTVError) as err:
            raise UpdateFailed(f"Сервер ArcTV не отвечает: {err}") from err

    async def listen(self) -> None:
        """Ожидающий запрос в цикле, пока интеграция загружена."""
        fails = 0
        while not self._stop:
            seq = (self.data or {}).get("seq", 0)
            try:
                data = await self.api.wait(seq)
                fails = 0
                self.async_set_updated_data(data)
            except asyncio.CancelledError:
                raise
            except (aiohttp.ClientError, asyncio.TimeoutError, ArcTVError, ValueError) as err:
                fails += 1
                if fails == 2:
                    _LOGGER.warning("Сервер ArcTV не отвечает: %s", err)
                    self.async_set_update_error(UpdateFailed(str(err)))
                await asyncio.sleep(min(60, 5 * fails))
                if fails >= 2:
                    try:
                        self.async_set_updated_data(await self.api.state())
                        fails = 0
                    except (aiohttp.ClientError, asyncio.TimeoutError, ArcTVError, ValueError):
                        pass

    def stop(self) -> None:
        self._stop = True

    def tv(self, tv_id: str) -> dict[str, Any] | None:
        for t in (self.data or {}).get("tvs", []):
            if t.get("id") == tv_id:
                return t
        return None

    @property
    def server(self) -> dict[str, Any]:
        return (self.data or {}).get("server", {})
