"""Radio Digital Monitor — servidor web + controle do monitoramento.

Modos:
  running         monitorando
  stopped_manual  parado pelo botão; só volta com "Iniciar" (sobrevive a reinícios)
  stopped_idle    parado porque ninguém estava olhando; volta sozinho quando alguém abre o painel
"""
import asyncio
import json
import logging
import re
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles

from .backup import Backup
from .prefixo import e_brasileiro, uf_por_prefixo
from .radioid import UFS, RadioId
from .brandmeister import BrandMeister, Filter, base_call
from .reflectors import make_collectors
from .reports import Reports
from .store import Store
from .tgbr import TEST_DESTS, TG_BR, is_test
from .tgif import TGIF


def env_list(name: str, default: str = "") -> list[str]:
    return [x.strip() for x in os.getenv(name, default).split(",") if x.strip()]


DATA_DIR = Path(os.getenv("DATA_DIR", "./data"))
AUTO_STOP_MIN = float(os.getenv("AUTO_PARAR_MINUTOS", "0"))   # valor inicial; depois vale o escolhido no painel
AUTO_CHOICES = (0, 5, 10, 30, 60)                               # 0 = nunca (ligado 24h)
BM_LAG_WARN_S = int(os.getenv("BM_ATRASO_AVISO_S", "120"))      # aviso de feed do BrandMeister atrasado
RETENTION_DAYS = int(os.getenv("RETENCAO_DIAS", "365"))
WATCH_SEED = env_list("INDICATIVOS_VIGIADOS")   # só na 1ª vez; depois a lista é editada no painel
WATCH_MAX = 50
FAV_MAX = 30
ROUND_GAP_S = 300     # rodada: 2+ indicativos no mesmo destino sem pausa maior que isso
ROUND_WINDOW_S = 600  # participantes "ativos" de uma rodada: quem falou nos últimos 10 min
FAV_RE = re.compile(r"[A-Za-z0-9 .-]{2,24}\|[A-Za-z0-9 .-]{2,24}")
# DMR IDs que retransmitem outras pessoas (ponte/repetidora): a rede DMR só mostra o ID da ponte
BRIDGE_IDS = sorted({int(x) for x in env_list("PONTES_DMR_ID") if x.isdigit()})
BRIDGE_CALLS = sorted({base_call(x) for x in env_list("PONTES_INDICATIVOS")} - {""})
REFLECTORS = env_list("REFLETORES")
G4KLX_REFLECTORS = env_list("REFLETORES_P25_NXDN")   # "Nome=url" (dashboard DG9VH)
REFLECTOR_POLL_S = float(os.getenv("REFLETORES_INTERVALO_S", "30"))
HISTORY_MAX = 200
STALE_LIVE_S = 180    # sessão antiga reenviada / refletor que parou de repetir "start" (lidos a cada 5 s)
BM_STALE_S = 900      # BrandMeister só avisa início, 1 atualização (~2 s) e fim: sem eventos no meio da fala
DEDUP_S = 90          # refletores interligados mostram a mesma chamada: junta se cair nessa janela
ALL_MODES = ["DMR", "D-STAR", "YSF", "P25", "NXDN", "M17"]

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("rdm")


class Monitor:
    def __init__(self):
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self.store = Store(str(DATA_DIR / "radio-monitor.db"))
        self.radioid = RadioId(DATA_DIR)   # estado de cada operador (mapa dos relatórios)
        self.backup = Backup(str(DATA_DIR / "radio-monitor.db"), os.getenv("BACKUP_DIR", "/backup"),
                             hour=int(os.getenv("BACKUP_HORA", "3")))
        self.store.mark_bridges(BRIDGE_IDS, BRIDGE_CALLS)
        saved = self.store.get("watch")
        self.watch: list[str] = json.loads(saved) if saved else sorted({base_call(c) for c in WATCH_SEED} - {""})
        self.flt = Filter(env_list("FILTRO_TG", "724*"), env_list("FILTRO_ID_ORIGEM", "724"), self.watch)
        saved = self.store.get("favs")
        self.favs: list[str] = json.loads(saved) if saved else []
        saved = self.store.get("calling")   # TGs de chamada (muita gente chama e sai): card compacto
        self.calling: list[str] = json.loads(saved) if saved else ["BrandMeister|TG 724"]
        # TGIF: mesmo filtro do BrandMeister, mas com os TGs favoritos da TGIF (os números não batem entre as redes)
        self.flt_tgif = Filter(env_list("FILTRO_TG", "724*"), env_list("FILTRO_ID_ORIGEM", "724"), self.watch)
        self.flt.set_favs(self._fav_tgs(BrandMeister.net))
        self.flt_tgif.set_favs(self._fav_tgs(TGIF.net))
        # rodadas: chave "rede|destino" -> {first, last, n, calls{...}}
        self.rounds: dict[str, dict] = {}
        for q in self.store.since(time.time() - ROUND_GAP_S):
            self.track_round(q)
        self.rounds_sent = ""
        self.bm = BrandMeister(self.on_qso, self.flt)
        self.tgif = TGIF(self.on_qso, self.flt_tgif)
        self.dmr_nets = {self.bm.net, self.tgif.net}   # redes DMR: DMR ID igual em todas (RadioID)
        self.reflectors = make_collectors(REFLECTORS, G4KLX_REFLECTORS, self.on_qso, REFLECTOR_POLL_S)
        self.collectors = [self.bm, self.tgif, *self.reflectors]
        # indicativo -> [{"stop": t, "nets": {...}}]: a mesma transmissão vista em refletores interligados
        self.recent_calls: dict[str, list[dict]] = {}
        # BrandMeister manda o "fim" 2x: o 1º tem a duração certa, mas às vezes vem sem indicativo/nome
        self.bm_stopped: dict[str, tuple[float, dict]] = {}
        # DMR ID -> (indicativo, nome) já vistos: o início do câmbio no BrandMeister costuma vir só com o ID
        self.id_calls: dict[int, tuple[str, str]] = self.store.known_ids()
        # nome por indicativo, de qualquer rede: completa quem chega sem nome (P25 e NXDN não informam)
        self.call_names: dict[str, str] = self.store.known_names(base_call)
        filled = self.store.fill_names(self.call_names, base_call)
        tg_filled = self.store.fill_dest_names({f"TG {k}": v["n"] for k, v in TG_BR.items()})
        if tg_filled:
            log.info("nomes de TG completados em %d câmbios antigos", tg_filled)
        if filled:
            log.info("nomes completados em %d câmbios antigos", filled)
        self.history_dirty = False
        self.live: dict[str, dict] = {}
        self.live_seen: dict[str, float] = {}
        self.live_dirty = False
        self.clients: set[WebSocket] = set()
        # filtro de cada painel aberto: (modos, incluir pontes)
        self.client_modes: dict[WebSocket, tuple[list[str], bool]] = {}
        self.mode = "stopped_idle"
        self.mode_since = time.time()
        self.idle_since: float | None = time.time()
        self.rate_kbps = 0.0
        self._last_bytes = 0
        self.day = time.strftime("%Y-%m-%d")
        self.bytes_today = int(self.store.get(f"bytes:{self.day}", "0"))
        self.lock = asyncio.Lock()
        saved = self.store.get("auto_minutes")
        self.auto_min = float(saved) if saved not in (None, "") else AUTO_STOP_MIN

    # ---------- controle ----------
    async def set_mode(self, mode: str) -> None:
        async with self.lock:
            if mode == self.mode:
                return
            if mode == "running":
                for c in self.collectors:
                    await c.start()
            else:
                for c in self.collectors:
                    await c.stop()
                self.live.clear()
                self.live_dirty = True
            self.mode, self.mode_since = mode, time.time()
            self.store.set("mode", "stopped_manual" if mode == "stopped_manual" else "auto")
            log.info("modo: %s", mode)
        await self.broadcast({"type": "status", **self.status()})

    async def boot(self) -> None:
        if self.store.get("mode") == "stopped_manual":
            self.mode = "stopped_manual"
        elif self.auto_min <= 0:
            await self.set_mode("running")
        # com modo automático, espera alguém abrir o painel para conectar

    # ---------- eventos dos coletores ----------
    async def on_qso(self, kind: str, q: dict) -> None:
        if not q.get("id"):
            return
        backfill = bool(q.pop("_backfill", False))
        if q.get("net") in self.dmr_nets and q.get("src_id"):
            sid = q["src_id"]
            if q["call"] in (str(sid), "?"):
                known = self.id_calls.get(sid)
                if known:   # mostra o indicativo conhecido enquanto a rede não manda
                    q["call"], q["name"], q["_id_lookup"] = known[0], q.get("name") or known[1], True
            elif re.search(r"[A-Za-z]", q["call"]):
                self.id_calls[sid] = (q["call"], q.get("name") or "")
        if re.search(r"[A-Za-z]", q.get("call") or ""):
            b = base_call(q["call"])
            if q.get("name"):
                self.call_names[b] = q["name"]
            elif self.call_names.get(b):
                q["name"] = self.call_names[b]
        q["bridge"] = 1 if ((q.get("net") in self.dmr_nets and q.get("src_id") in BRIDGE_IDS)
                            or base_call(q.get("call") or "") in BRIDGE_CALLS) else 0
        if kind == "gone":
            if self.live.pop(q["id"], None) is not None:
                self.live_seen.pop(q["id"], None)
                self.live_dirty = True
            return
        if kind == "stop":
            self.live.pop(q["id"], None)
            self.live_seen.pop(q["id"], None)
            self.live_dirty = True
            if not backfill and q["stop"] and time.time() - q["stop"] > STALE_LIVE_S:
                return  # sessão antiga reenviada pelo sendCurrentSessions
            if q["net"] == self.bm.net:
                prev = self.bm_stopped.get(q["id"])
                if prev is not None:
                    first = prev[1]
                    merged = dict(first)
                    if (first["call"] in (str(first["src_id"]), "?")
                            or (first.get("_id_lookup") and not q.get("_id_lookup"))):
                        merged["call"] = q["call"]   # o indicativo vindo do BrandMeister vale mais que o do banco
                        merged.pop("_id_lookup", None)
                    for k in ("name", "alias"):
                        merged[k] = first[k] or q[k]
                    if merged == first:
                        return
                    q = merged
                self.bm_stopped[q["id"]] = (time.time(), q)
            elif q["net"] == self.tgif.net:
                pass   # a TGIF manda o fim uma vez só (o coletor deduz pelo silêncio)
            else:
                # mesma chamada vista em refletores interligados (ex.: REF018 + XLX070)
                # (só junta entre refletores diferentes: o mesmo refletor repetindo o indicativo é outra fala)
                entries = self.recent_calls.setdefault(q["call"].upper(), [])
                for e in entries:
                    if q["net"] not in e["nets"] and abs(q["stop"] - e["stop"]) <= DEDUP_S:
                        e["nets"].add(q["net"])
                        return
                entries.append({"stop": q["stop"], "nets": {q["net"]}})
            self.store.add_qso(q)
            self.track_round(q)
            if backfill:
                self.history_dirty = True
            else:
                await self.broadcast({"type": "heard", "item": q})
        else:
            self.live[q["id"]] = q
            self.live_seen[q["id"]] = time.time()
            self.live_dirty = True

    # ---------- dados para o painel ----------
    def status(self) -> dict:
        return {
            "mode": self.mode,
            "since": int(self.mode_since),
            "auto_minutes": self.auto_min,
            "auto_choices": list(AUTO_CHOICES),
            "nets": [{"name": c.net, "proto": c.proto, "state": c.state} for c in self.collectors],
            "bm_lag_s": round(lag) if (lag := self.bm.lag_s) is not None and self.bm.state == "conectado" else None,
            "bm_lag_warn_s": BM_LAG_WARN_S,
            "modes_ready": ["DMR"] + (["D-STAR", "YSF", "M17"] if REFLECTORS else [])
                           + sorted({c.proto for c in self.reflectors if c.proto in ("P25", "NXDN")}),
            "modes": ALL_MODES,
            "rate_kbps": round(self.rate_kbps, 1),
            "today_mb": round(self.bytes_today / 1048576, 1),
            "backup": {"ligado": self.backup.enabled, "erro": self.backup.error, "ultimo": self.backup.last()}
                      if self.backup.enabled else {"ligado": False},
        }

    def stats(self, modes: list[str] | None = None, bridges: bool = True) -> dict:
        s = self.store.stats(int(time.time()) - 3600, modes, bridges)
        seen = self.store.last_seen(self.watch)
        on_air = {}
        for q in self.live_list():
            w = base_call(q["call"])
            if w in self.watch and not q.get("bridge"):
                on_air.setdefault(w, q)
        # os vigiados ignoram o filtro de modos
        s["watch"] = [
            {"call": c,
             "on_air": (on_air[c]["dest"] if c in on_air else None),
             "on_air_net": (on_air[c]["net"] if c in on_air else None),
             "last": seen[c]["stop"] if seen.get(c) else None,
             "last_dest": seen[c]["dest"] if seen.get(c) else None}
            for c in self.watch
        ]
        return s

    async def send_stats(self) -> None:
        cache: dict[tuple, dict] = {}
        for ws in list(self.clients):
            modes, bridges = self.client_modes.get(ws) or ([], False)
            key = (tuple(modes), bridges)
            if key not in cache:
                cache[key] = {"type": "stats", **self.stats(modes, bridges)}
            try:
                await ws.send_json(cache[key])
            except Exception:  # noqa: BLE001
                self.clients.discard(ws)

    async def set_watch(self, calls: list[str]) -> None:
        self.watch = sorted(set(calls))
        self.store.set("watch", json.dumps(self.watch))
        self.flt.set_watch(self.watch)
        self.flt_tgif.set_watch(self.watch)
        await self.send_stats()

    # ---------- rodadas e destinos favoritos ----------
    @staticmethod
    def dest_key(q: dict) -> str:
        return f"{q['net']}|{q['dest']}"

    def track_round(self, q: dict) -> None:
        stop = q.get("stop") or q.get("start") or 0
        if not q.get("dest") or time.time() - stop > ROUND_GAP_S:
            return
        if is_test(q):
            return   # Echotest/Parrot: a pessoa fala com a própria voz, não é rodada
        key = self.dest_key(q)
        r = self.rounds.get(key)
        if r is None or stop - r["last"] > ROUND_GAP_S:
            r = self.rounds[key] = {"key": key, "rid": f"{key}@{int(stop)}", "net": q["net"], "dest": q["dest"], "dest_name": q.get("dest_name") or "",
                                    "first": q.get("start") or stop, "last": stop, "n": 0, "protos": set(),
                                    "calls": {}, "ids": {}}
        ck = q["call"].upper()
        prev = r["ids"].get(q["id"])
        if prev == ck:
            return   # mesma sessão de novo (2º fim do BrandMeister, carga inicial do refletor)
        if prev is not None:   # a sessão ganhou o indicativo depois: tira do ID antigo
            old = r["calls"].get(prev)
            if old:
                old["n"] -= 1
                if old["n"] <= 0:
                    del r["calls"][prev]
        else:
            r["n"] += 1
        r["ids"][q["id"]] = ck
        r["first"] = min(r["first"], q.get("start") or stop)
        r["last"] = max(r["last"], stop)
        r["protos"].add(q["proto"])
        r["dest_name"] = r["dest_name"] or q.get("dest_name") or ""
        c = r["calls"].setdefault(ck, {"call": q["call"], "name": "", "bridge": 0, "n": 0, "last": 0})
        c["n"] += 1
        c["last"] = max(c["last"], stop)
        c["name"] = q.get("name") or c["name"]
        c["bridge"] = q.get("bridge", 0)

    def rounds_list(self) -> list[dict]:
        now = time.time()
        live_by_key: dict[str, list[dict]] = {}
        for q in self.live.values():
            live_by_key.setdefault(self.dest_key(q), []).append(q)
        out = []
        for key, r in list(self.rounds.items()):
            lv = live_by_key.get(key, [])
            if now - r["last"] > ROUND_GAP_S and not lv:
                del self.rounds[key]
                continue
            calls = {k: dict(v) for k, v in r["calls"].items()}
            for q in lv:   # quem está falando agora já conta como participante
                c = calls.setdefault(q["call"].upper(), {"call": q["call"], "name": q.get("name") or "",
                                                         "bridge": q.get("bridge", 0), "n": 0, "last": 0})
                c["live"] = 1
            for c in calls.values():
                c["recent"] = 1 if c.get("live") or now - c["last"] <= ROUND_WINDOW_S else 0
            if sum(c["recent"] for c in calls.values()) < 2:
                continue
            out.append({"key": key, "rid": r["rid"], "net": r["net"], "dest": r["dest"], "dest_name": r["dest_name"],
                        "protos": sorted(r["protos"] | {q["proto"] for q in lv}), "first": r["first"],
                        "last": int(now) if lv else r["last"], "n": r["n"], "calling": int(key in self.calling),
                        "calls": sorted(calls.values(), key=lambda c: (-c.get("live", 0), -c["last"]))})
        out.sort(key=lambda x: -x["last"])
        return out

    def rounds_msg(self) -> dict:
        return {"type": "rounds", "items": self.rounds_list(), "favs": self.favs, "calling": self.calling,
                "fav_last": self.store.last_on(self.favs)}

    async def set_calling(self, keys: list[str]) -> None:
        self.calling = sorted(set(keys))
        self.store.set("calling", json.dumps(self.calling))
        self.rounds_sent = ""
        await self.broadcast(self.rounds_msg())

    def _fav_tgs(self, which: str) -> set[int]:
        out = set()
        for k in self.favs:
            net, _, dest = k.partition("|")
            if net == which:
                m = re.fullmatch(r"TG (\d+)", dest)
                if m:
                    out.add(int(m.group(1)))
        return out

    async def set_favs(self, favs: list[str]) -> None:
        self.favs = sorted(set(favs))
        self.store.set("favs", json.dumps(self.favs))
        self.flt.set_favs(self._fav_tgs(BrandMeister.net))
        self.flt_tgif.set_favs(self._fav_tgs(TGIF.net))
        self.rounds_sent = ""
        await self.broadcast(self.rounds_msg())

    def live_list(self) -> list[dict]:
        return sorted(self.live.values(), key=lambda q: q["start"])

    async def broadcast(self, msg: dict) -> None:
        for ws in list(self.clients):
            try:
                await ws.send_json(msg)
            except Exception:  # noqa: BLE001
                self.clients.discard(ws)

    # ---------- laço de manutenção (1 s) ----------
    async def loop(self) -> None:
        tick = 0
        while True:
            await asyncio.sleep(1)
            tick += 1
            now = time.time()
            # tráfego
            total_rx = sum(c.bytes_rx for c in self.collectors) + self.radioid.bytes_rx
            delta = max(0, total_rx - self._last_bytes)
            self._last_bytes = total_rx
            self.rate_kbps = self.rate_kbps * 0.7 + (delta / 1024) * 0.3
            day = time.strftime("%Y-%m-%d")
            if day != self.day:
                self.day, self.bytes_today = day, 0
            self.bytes_today += delta
            # sessões ao vivo que nunca receberam "stop" (ou a rede caiu no meio)
            bm_down = self.bm.state != "conectado"
            tgif_down = self.tgif.state != "conectado"
            for sid, t in list(self.live_seen.items()):
                net = self.live.get(sid, {}).get("net")
                is_bm = net == self.bm.net
                if (is_bm and bm_down) or (net == self.tgif.net and tgif_down) or now - t > (BM_STALE_S if is_bm else STALE_LIVE_S):
                    self.live.pop(sid, None)
                    self.live_seen.pop(sid, None)
                    self.live_dirty = True
            if self.live_dirty:
                self.live_dirty = False
                await self.broadcast({"type": "live", "items": self.live_list()})
            if self.history_dirty:
                # carga inicial dos refletores chegou fora de ordem: painéis recarregam a lista
                self.history_dirty = False
                await self.broadcast({"type": "refresh"})
            if tick % 600 == 0:
                cut = int(now) - 3600
                self.bm_stopped = {i: v for i, v in self.bm_stopped.items() if v[0] > cut}
                self.recent_calls = {c: kept for c, es in self.recent_calls.items()
                                     if (kept := [e for e in es if e["stop"] > cut])}
            if tick % 2 == 0 and self.clients:
                msg = self.rounds_msg()
                sig = json.dumps([msg["items"], msg["favs"], msg["fav_last"]], sort_keys=True, default=str)
                if sig != self.rounds_sent:
                    self.rounds_sent = sig
                    await self.broadcast(msg)
            if tick % 5 == 0:
                await self.broadcast({"type": "status", **self.status()})
                await self.send_stats()
            if tick % 60 == 0:
                self.store.set(f"bytes:{self.day}", str(self.bytes_today))
            if tick % 3600 == 0:
                self.store.prune(RETENTION_DAYS)
            if tick % 60 == 10 and self.radioid.stale():
                asyncio.create_task(self.radioid.refresh())
            if tick % 60 == 30 and self.backup.due():
                await asyncio.to_thread(self.backup.run)
            # parada automática por inatividade
            if (self.auto_min > 0 and self.mode == "running" and not self.clients
                    and self.idle_since and now - self.idle_since >= self.auto_min * 60):
                log.info("ninguém olhando há %.0f min: parando", self.auto_min)
                await self.set_mode("stopped_idle")

    # ---------- WebSocket do painel ----------
    async def handle_ws(self, ws: WebSocket) -> None:
        await ws.accept()
        self.clients.add(ws)
        self.idle_since = None
        if self.mode == "stopped_idle":
            asyncio.create_task(self.set_mode("running"))
        await ws.send_json({"type": "status", **self.status()})
        await ws.send_json({"type": "live", "items": self.live_list()})
        await ws.send_json(self.rounds_msg())
        try:
            while True:
                msg = await ws.receive_json()
                cmd = msg.get("cmd")
                if cmd in ("history", "filter"):
                    # o painel manda o filtro de modos junto; vazio = todos
                    modes = [m for m in (msg.get("modes") or []) if m in ALL_MODES]
                    bridges = bool(msg.get("pontes"))   # padrão: esconder pontes/repetidoras
                    self.client_modes[ws] = (modes, bridges)
                    limit = max(1, min(HISTORY_MAX, int(msg.get("limit") or 12)))
                    await ws.send_json({"type": "history", "items": self.store.recent(limit, modes, bridges)})
                    await ws.send_json({"type": "stats", **self.stats(modes, bridges)})
                elif cmd in ("calling_add", "calling_remove"):
                    k = str(msg.get("key") or "").strip()
                    if FAV_RE.fullmatch(k) and len(self.calling) < FAV_MAX:
                        await self.set_calling([c for c in self.calling if c != k] + ([k] if cmd == "calling_add" else []))
                elif cmd in ("fav_add", "fav_remove"):
                    k = str(msg.get("key") or "").strip()
                    if not FAV_RE.fullmatch(k):
                        await ws.send_json({"type": "fav_error", "msg": "Destino inválido. Ex.: TG 724 ou XLX026 C"})
                    elif cmd == "fav_remove":
                        await self.set_favs([f for f in self.favs if f != k])
                    elif len(self.favs) >= FAV_MAX and k not in self.favs:
                        await ws.send_json({"type": "fav_error", "msg": f"Limite de {FAV_MAX} favoritos."})
                    else:
                        await self.set_favs([*self.favs, k])
                elif cmd in ("watch_add", "watch_remove"):
                    c = base_call(str(msg.get("call") or ""))
                    if cmd == "watch_remove":
                        await self.set_watch([w for w in self.watch if w != c])
                    elif not re.fullmatch(r"[A-Z0-9]{3,8}", c) or not re.search(r"\d", c):
                        await ws.send_json({"type": "error", "msg": f"Indicativo inválido: {msg.get('call')!r}"})
                    elif len(self.watch) >= WATCH_MAX and c not in self.watch:
                        await ws.send_json({"type": "error", "msg": f"Limite de {WATCH_MAX} vigiados."})
                    else:
                        await self.set_watch([*self.watch, c])
                elif cmd == "auto":
                    try:
                        m = int(msg.get("minutes"))
                    except (TypeError, ValueError):
                        m = -1
                    if m in AUTO_CHOICES:
                        self.auto_min = float(m)
                        self.store.set("auto_minutes", str(m))
                        log.info("parada automática: %s", "nunca" if m == 0 else f"{m} min")
                        await self.broadcast({"type": "status", **self.status()})
                elif cmd in ("stop", "start"):
                    await self.set_mode("stopped_manual" if cmd == "stop" else "running")
                    await ws.send_json({"type": "status", **self.status()})
        except (WebSocketDisconnect, RuntimeError, ValueError):
            pass
        finally:
            self.clients.discard(ws)
            self.client_modes.pop(ws, None)
            if not self.clients:
                self.idle_since = time.time()


monitor = Monitor()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await monitor.boot()
    task = asyncio.create_task(monitor.loop())
    yield
    task.cancel()
    monitor.store.set(f"bytes:{monitor.day}", str(monitor.bytes_today))
    for c in monitor.collectors:
        await c.stop()


app = FastAPI(lifespan=lifespan)


@app.get("/api/status")
async def api_status():
    """Leitura do estado (não conta como alguém olhando o painel). Útil para healthcheck."""
    return {**monitor.status(), "viewers": len(monitor.clients), "live": len(monitor.live)}


reports = Reports(str(DATA_DIR / "radio-monitor.db"))
_EPOCH_COLS = {"start", "stop", "primeira", "ultima", "desde"}


def _csv(rows: list[dict], nome: str) -> Response:
    import csv
    import io

    buf = io.StringIO()
    if rows:
        cols = list(rows[0].keys())
        w = csv.writer(buf, delimiter=";")   # ";" abre direto no Excel em português
        w.writerow(cols)
        for r in rows:
            w.writerow([time.strftime("%d/%m/%Y %H:%M:%S", time.localtime(r[c])) if c in _EPOCH_COLS and r[c]
                        else r[c] for c in cols])
    return Response(chr(0xFEFF) + buf.getvalue(), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": f'attachment; filename="{nome}.csv"'})


@app.get("/api/relatorio/{nome}")
def relatorio(nome: str, de: int, ate: int, modos: str = "", indicativo: str = "",
              ordem: str = "cambios", formato: str = "json", pontes: int = 0, rede: str = ""):
    """Relatórios do histórico. Não conta como alguém olhando (não liga a coleta)."""
    ms = [m for m in modos.split(",") if m in ALL_MODES]
    p = bool(pontes)   # incluir pontes/repetidoras (padrão: não)
    rede = rede.strip()[:24]   # vazio = todas as redes
    if ate <= de:
        raise HTTPException(400, "período inválido")
    if nome == "resumo":
        data = reports.resumo(de, ate, ms, p, rede); rows = [data]
    elif nome == "redes":
        data = rows = reports.redes(de, ate, ms, p)
    elif nome == "calor":
        data = rows = reports.calor(de, ate, ms, p, rede)
    elif nome == "destinos":
        data = rows = reports.destinos(de, ate, ms, pontes=p, rede=rede)
    elif nome == "indicativos":
        data = rows = reports.indicativos(de, ate, ms, ordem, pontes=p, rede=rede)
    elif nome == "modos":
        data = reports.modos(de, ate, ms, p, rede); rows = data["linhas"]
    elif nome == "estados":
        data = reports.estados(de, ate, ms, monitor.radioid.uf_of, base_call, UFS, pontes=p,
                               uf_prefixo=uf_por_prefixo, e_br=e_brasileiro, rede=rede)
        rows = data["estados"]
    elif nome == "novos":
        data = rows = reports.novos(de, ate, ms, rede=rede)
    elif nome == "ficha":
        c = base_call(indicativo)
        if not c:
            raise HTTPException(400, "informe o indicativo")
        data = reports.ficha(de, ate, ms, c, rede); rows = data["ultimas"]
        nome = f"ficha-{c}"
    else:
        raise HTTPException(404, "relatório desconhecido")
    if formato == "csv":
        dia = lambda t: time.strftime("%Y%m%d", time.localtime(t))  # noqa: E731
        return _csv(rows, f"{nome}{'-' + re.sub(r'[^A-Za-z0-9]+', '', rede) if rede else ''}-{dia(de)}-{dia(ate - 1)}")
    return data


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await monitor.handle_ws(ws)


@app.middleware("http")
async def no_stale_static(request, call_next):
    # sem isso o navegador pode reaproveitar app.js/style.css antigos depois de uma atualização
    resp = await call_next(request)
    if request.method == "GET" and not request.url.path.startswith("/api/"):
        resp.headers.setdefault("Cache-Control", "no-cache")
    return resp


app.mount("/", StaticFiles(directory=Path(__file__).parent / "static", html=True), name="static")
