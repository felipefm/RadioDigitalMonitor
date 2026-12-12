"""Coletor do BrandMeister: feed Last Heard em tempo real (socket.io).

Mesmo mecanismo usado pelo Hoseline (hose.brandmeister.network):
  wss://api.brandmeister.network, path "/lh", query version=2
  emit("join", "everything") + emit("sendCurrentSessions")
  evento "mqtt" -> {"topic": "LH", "payload": "<json>"}

O feed é mundial (sem filtro no servidor): o filtro é aplicado aqui.
"""
import asyncio
import json
import logging
import statistics
import time
from collections import deque
from fnmatch import fnmatch

import aiohttp
import socketio

from .tgbr import tg_name

log = logging.getLogger("brandmeister")

URL = "https://api.brandmeister.network?version=2"
TG_URL = "https://api.brandmeister.network/v2/talkgroup"


def base_call(call: str) -> str:
    """Indicativo base: "pu1jqd/m", "PU1JQD-P" e "PU1JQD  B" viram "PU1JQD"."""
    import re

    parts = [p for p in re.split(r"[/\-\s]+", (call or "").upper()) if p]
    return parts[0] if parts else ""


class Filter:
    """Decide quais QSOs interessam. Sem nenhum filtro configurado, aceita tudo.
    Indicativos vigiados passam sempre, de qualquer TG do mundo."""

    def __init__(self, tg_patterns: list[str], src_prefixes: list[str], watch: list[str]):
        self.tg = [p for p in tg_patterns if p]
        self.src = [p for p in src_prefixes if p]
        self.watch_ids: set[int] = set()   # DMR IDs dos vigiados (o 1º evento às vezes vem sem indicativo)
        self.fav_tgs: set[int] = set()     # TGs favoritos passam sempre (mesmo fora do filtro)
        self.set_watch(watch)

    def set_favs(self, tgs: set[int]) -> None:
        self.fav_tgs = set(tgs)

    def set_watch(self, calls: list[str]) -> None:
        self.watch = {base_call(c) for c in calls if base_call(c)}
        self.watch_ids.clear()

    def accepts(self, q: dict) -> bool:
        if base_call(q["call"]) in self.watch:
            if q.get("src_id"):
                self.watch_ids.add(q["src_id"])
            return True
        if q.get("src_id") and q["src_id"] in self.watch_ids:
            return True
        if not self.tg and not self.src:
            return True
        if q.get("dest_id") in self.fav_tgs:
            return True
        if any(fnmatch(str(q["dest_id"]), p) for p in self.tg):
            return True
        return any(str(q["src_id"]).startswith(p) for p in self.src)


class BrandMeister:
    net = "BrandMeister"
    proto = "DMR"

    def __init__(self, on_qso, flt: Filter):
        self.on_qso = on_qso          # async callback(kind, qso) — kind: "start" | "update" | "stop"
        self.filter = flt
        self.sio: socketio.AsyncClient | None = None
        self.tg_names: dict[str, str] = {}
        self.tg_loaded = 0.0
        self.bytes_rx = 0             # bytes recebidos (aprox., conteúdo das mensagens)
        self.events_rx = 0
        # atraso do feed: (quando chegou, segundos desde o início do câmbio) dos avisos de início ao vivo
        self.lag_samples: deque[tuple[float, float]] = deque(maxlen=400)

    @property
    def lag_s(self) -> float | None:
        """Mediana do atraso dos inícios de câmbio nos últimos 2 min (None = poucos dados)."""
        cut = time.time() - 120
        lags = [lag for t, lag in self.lag_samples if t >= cut]
        return statistics.median(lags) if len(lags) >= 5 else None

    @property
    def state(self) -> str:
        if self.sio is None:
            return "parado"
        return "conectado" if self.sio.connected else "reconectando"

    async def load_talkgroups(self) -> None:
        if time.time() - self.tg_loaded < 86400 and self.tg_names:
            return
        try:
            async with aiohttp.ClientSession() as s:
                async with s.get(TG_URL, timeout=aiohttp.ClientTimeout(total=20)) as r:
                    data = await r.json(content_type=None)
                    body_len = r.content_length or 0
            if isinstance(data, dict):
                self.tg_names = {str(k): str(v) for k, v in data.items()}
                self.tg_loaded = time.time()
                self.bytes_rx += body_len
                log.info("nomes de talkgroups carregados: %d", len(self.tg_names))
        except Exception as e:  # noqa: BLE001
            log.warning("não foi possível carregar nomes de TGs: %s", e)

    async def start(self) -> None:
        if self.sio is not None:
            return
        await self.load_talkgroups()
        sio = socketio.AsyncClient(reconnection=True, reconnection_delay=2, reconnection_delay_max=30)
        self.sio = sio

        @sio.event
        async def connect():
            log.info("conectado ao BrandMeister")
            await sio.emit("join", "everything")
            await sio.emit("sendCurrentSessions")

        @sio.event
        async def disconnect(*_):
            log.info("desconectado do BrandMeister")

        @sio.on("mqtt")
        async def on_mqtt(msg):
            payload = msg.get("payload") if isinstance(msg, dict) else None
            if not payload:
                return
            self.bytes_rx += len(payload) + 40
            self.events_rx += 1
            if msg.get("topic") not in ("LH", "LH-Startup"):
                return
            try:
                p = json.loads(payload)
            except ValueError:
                return
            if msg.get("topic") == "LH" and p.get("Event") == "Session-Start" and p.get("Start"):
                now = time.time()
                self.lag_samples.append((now, max(0.0, now - p["Start"])))
            q = self.normalize(p)
            if q is None or not self.filter.accepts(q):
                return
            kind = {"Session-Start": "start", "Session-Update": "update", "Session-Stop": "stop"}[p["Event"]]
            await self.on_qso(kind, q)

        try:
            await sio.connect(URL, socketio_path="/lh", transports=["websocket"], wait_timeout=15)
        except Exception as e:  # noqa: BLE001
            log.warning("falha ao conectar (vai tentar de novo): %s", e)
            asyncio.create_task(self._retry())

    async def _retry(self) -> None:
        while self.sio is not None and not self.sio.connected:
            await asyncio.sleep(10)
            if self.sio is None:
                return
            try:
                await self.sio.connect(URL, socketio_path="/lh", transports=["websocket"], wait_timeout=15)
            except Exception:  # noqa: BLE001
                continue

    async def stop(self) -> None:
        self.lag_samples.clear()
        sio, self.sio = self.sio, None
        if sio is not None:
            try:
                await sio.disconnect()
            except Exception:  # noqa: BLE001
                pass

    def normalize(self, p: dict) -> dict | None:
        # Chamadas de voz em grupo (SessionType 7) para TGs reais (> 90; inclui TGs de 7 dígitos,
        # comuns no Brasil, ex. 7247289), ignorando registros duplicados/secundários
        # (bits 1 e 2 do FlagSet), como faz o Hoseline.
        if p.get("SessionType") != 7:
            return None
        if p.get("Event") not in ("Session-Start", "Session-Update", "Session-Stop"):
            return None
        dest_id = p.get("DestinationID") or 0
        if not (90 < dest_id <= 9999999):
            return None
        if (p.get("FlagSet") or 0) & 3:
            return None
        start = int(p.get("Start") or time.time())
        stop = int(p.get("Stop") or 0)
        # nome: o do BrandMeister; sem ele, o da tabela de TGs brasileiros (tg-br.js)
        name = p.get("DestinationName") or self.tg_names.get(str(dest_id), "") or tg_name(dest_id)
        return {
            "id": p.get("SessionID"),
            "proto": self.proto,
            "net": self.net,
            "call": (p.get("SourceCall") or str(p.get("SourceID") or "?")).strip(),
            "name": (p.get("SourceName") or "").strip(),
            "alias": (p.get("TalkerAlias") or "").strip(),
            "src_id": p.get("SourceID") or 0,
            "dest_id": dest_id,
            "dest": f"TG {dest_id}",
            "dest_name": name,
            "via": p.get("LinkName") or p.get("LinkTypeName") or "",
            "start": start,
            "stop": stop,
            "dur": max(0, stop - start) if stop else 0,
        }
