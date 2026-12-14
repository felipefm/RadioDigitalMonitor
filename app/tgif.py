"""Coletor da TGIF: o mesmo canal ao vivo da página "TGIF Live Watch" (tgif.network/lastheard-v3.php).

Não é uma API documentada: é o socket.io (versão 2, protocolo Engine.IO 3) que a própria página usa,
sem login (token vazio). Conversa direto pelo WebSocket, porque o python-socketio atual só fala a versão nova.
  wss://tgif.network/socket.io/?EIO=3&transport=websocket
  "40" (conectou) -> manda 42["handshake",""] -> recebe status 200
  evento "lastheard": um aviso por câmbio a cada ~15 s enquanto a pessoa fala

A TGIF não avisa o fim do câmbio (os avisos com repeater_id 0 são boletins de qualidade, não o fim):
o câmbio é dado por encerrado depois de END_SILENCE_S sem novos avisos. A duração é aproximada.
O feed é mundial: o filtro (mesmo do BrandMeister) é aplicado aqui.
"""
import asyncio
import json
import logging
import re
import time

import aiohttp

log = logging.getLogger("tgif")

URL = "wss://tgif.network/socket.io/?EIO=3&transport=websocket"
END_SILENCE_S = 40      # avisos chegam a cada ~15 s; medido: 99% em até ~28 s, máximo ~34 s
PING_S = 20             # Engine.IO 3: o cliente manda "2" (ping); o servidor pede a cada 25 s
NO_NAME = re.compile(r"^TGIF \d+$")   # "TGIF 373" = TG sem nome cadastrado


class TGIF:
    net = "TGIF"
    proto = "DMR"

    def __init__(self, on_qso, flt):
        self.on_qso = on_qso          # async callback(kind, qso) — kind: "start" | "update" | "stop"
        self.filter = flt
        self.task: asyncio.Task | None = None
        self.connected = False
        self.bytes_rx = 0
        self.events_rx = 0
        self.streams: dict[int, dict] = {}   # câmbios aceitos em andamento: streamid -> qso
        self.seen_at: dict[int, float] = {}  # streamid -> último aviso recebido
        self.ignored: dict[int, float] = {}  # câmbios que não passaram no filtro (não reavaliar)

    @property
    def state(self) -> str:
        if self.task is None:
            return "parado"
        return "conectado" if self.connected else "reconectando"

    async def start(self) -> None:
        if self.task is None:
            self.task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self.task = self.task, None
        if task is not None:
            task.cancel()
            try:
                await task
            except BaseException:  # noqa: BLE001
                pass
        await self._close_all()
        self.connected = False

    async def _run(self) -> None:
        sweeper = asyncio.create_task(self._sweep())
        try:
            while True:
                try:
                    await self._session()
                except asyncio.CancelledError:
                    raise
                except Exception as e:  # noqa: BLE001
                    log.warning("conexão com a TGIF falhou (vai tentar de novo): %s", e)
                self.connected = False
                await asyncio.sleep(10)
        finally:
            sweeper.cancel()

    async def _session(self) -> None:
        async with aiohttp.ClientSession() as s, s.ws_connect(URL, heartbeat=None) as ws:
            pinger = asyncio.create_task(self._ping(ws))
            try:
                async for m in ws:
                    if m.type != aiohttp.WSMsgType.TEXT:
                        break
                    d = m.data
                    self.bytes_rx += len(d)
                    if d == "40":
                        await ws.send_str('42["handshake",""]')
                    elif d.startswith("42"):
                        try:
                            ev, *args = json.loads(d[2:])
                        except ValueError:
                            continue
                        if ev == "status":
                            ok = bool(args) and args[0] == 200
                            if ok and not self.connected:
                                log.info("conectado à TGIF")
                            self.connected = ok
                        elif ev == "lastheard" and args and isinstance(args[0], dict):
                            self.events_rx += 1
                            await self._event(args[0])
            finally:
                pinger.cancel()
        log.info("desconectado da TGIF")

    @staticmethod
    async def _ping(ws) -> None:
        while True:
            await asyncio.sleep(PING_S)
            await ws.send_str("2")

    async def _event(self, x: dict) -> None:
        sid = x.get("streamid")
        if sid is None or not x.get("repeater_id"):
            return   # repeater_id 0 = boletim de qualidade do câmbio, sem quem fala
        if sid in self.ignored:
            self.ignored[sid] = time.time()
            return
        now = time.time()
        ts = int(x.get("timestamp") or now)
        q = self.streams.get(sid)
        if q is None:
            q = self.normalize(x, ts)
            if q is None or not self.filter.accepts(q):
                self.ignored[sid] = now
                return
            self.streams[sid] = q
            self.seen_at[sid] = now
            await self.on_qso("start", dict(q))
            return
        self.seen_at[sid] = now
        q["stop"] = max(q["stop"], ts)
        q["name"] = q["name"] or (x.get("name") or "").strip()
        await self.on_qso("update", dict(q))

    async def _sweep(self) -> None:
        while True:
            await asyncio.sleep(5)
            cut = time.time() - END_SILENCE_S
            for sid in [s for s, t in self.seen_at.items() if t < cut]:
                await self._finish(sid)
            old = time.time() - 600
            self.ignored = {s: t for s, t in self.ignored.items() if t > old}

    async def _finish(self, sid: int) -> None:
        self.seen_at.pop(sid, None)
        q = self.streams.pop(sid, None)
        if q is None:
            return
        # duração = do 1º ao último aviso (aproximada); câmbio com 1 aviso só fica sem duração ("—")
        q["dur"] = (q["stop"] - q["start"]) or None
        await self.on_qso("stop", q)

    async def _close_all(self) -> None:
        for sid in list(self.streams):
            await self._finish(sid)
        self.ignored.clear()

    def normalize(self, x: dict, ts: int) -> dict | None:
        tg = x.get("talkgroup")
        rid = x.get("radio_id") or 0
        if not isinstance(tg, int) or tg <= 0:
            return None
        call = (x.get("callsign") or "").strip() or str(rid or "?")
        tg_name = (x.get("talkgroup_name") or "").strip()
        if NO_NAME.match(tg_name):
            tg_name = ""
        # por onde entrou: a repetidora/hotspot de outra pessoa, ou o equipamento do próprio operador
        rpt = (x.get("rptcallsign") or "").strip()
        via = rpt if rpt and rpt.upper() != call.upper() else (x.get("product_id") or "").strip()
        return {
            "id": f"TGIF-{x['streamid']}",
            "proto": self.proto,
            "net": self.net,
            "call": call,
            "name": (x.get("name") or "").strip(),
            "alias": "",
            "src_id": rid,
            "dest_id": tg,
            "dest": f"TG {tg}",
            "dest_name": tg_name,
            "via": via,
            "start": ts,
            "stop": ts,
            "dur": None,
        }
