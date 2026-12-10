"""Estado (UF) de cada operador brasileiro, pela base pública do RadioID.net.

Baixa user.csv (~17 MB, mundial) uma vez por dia, guarda só o Brasil em DATA_DIR/radioid-br.csv
e monta dois índices: DMR ID -> UF e indicativo -> UF.
"""
from __future__ import annotations

import asyncio
import csv
import io
import logging
import os
import time
import unicodedata
from pathlib import Path

import aiohttp

log = logging.getLogger("radioid")

URL = "https://database.radioid.net/static/user.csv"
MAX_AGE_S = 86400

UFS = {
    "AC": "Acre", "AL": "Alagoas", "AP": "Amapá", "AM": "Amazonas", "BA": "Bahia", "CE": "Ceará",
    "DF": "Distrito Federal", "ES": "Espírito Santo", "GO": "Goiás", "MA": "Maranhão", "MT": "Mato Grosso",
    "MS": "Mato Grosso do Sul", "MG": "Minas Gerais", "PA": "Pará", "PB": "Paraíba", "PR": "Paraná",
    "PE": "Pernambuco", "PI": "Piauí", "RJ": "Rio de Janeiro", "RN": "Rio Grande do Norte",
    "RS": "Rio Grande do Sul", "RO": "Rondônia", "RR": "Roraima", "SC": "Santa Catarina", "SP": "São Paulo",
    "SE": "Sergipe", "TO": "Tocantins",
}


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return " ".join(s.lower().replace("-", " ").split())


_BY_NAME = {_norm(n): uf for uf, n in UFS.items()} | {uf.lower(): uf for uf in UFS}


def to_uf(state: str) -> str | None:
    return _BY_NAME.get(_norm(state))


class RadioId:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "radioid-br.csv"
        self.by_id: dict[int, str] = {}
        self.by_call: dict[str, str] = {}
        self.loaded_at = 0.0
        self.bytes_rx = 0
        self._busy = False
        self._load()

    def _load(self) -> None:
        if not self.path.exists():
            return
        by_id, by_call = {}, {}
        with open(self.path, newline="", encoding="utf-8") as f:
            for rid, call, uf in csv.reader(f):
                if rid.isdigit():
                    by_id[int(rid)] = uf
                if call:
                    by_call[call.upper()] = uf
        self.by_id, self.by_call = by_id, by_call
        self.loaded_at = self.path.stat().st_mtime
        log.info("RadioID: %d DMR IDs e %d indicativos brasileiros com estado", len(by_id), len(by_call))

    def stale(self) -> bool:
        return time.time() - self.loaded_at > MAX_AGE_S

    async def refresh(self) -> None:
        if self._busy:
            return
        self._busy = True
        try:
            async with aiohttp.ClientSession() as s:
                async with s.get(URL, timeout=aiohttp.ClientTimeout(total=180)) as r:
                    r.raise_for_status()
                    raw = await r.read()
            self.bytes_rx += len(raw)
            rows = await asyncio.to_thread(self._parse, raw)
            if len(rows) < 1000:   # base vazia ou formato mudou: mantém a anterior
                raise ValueError(f"só {len(rows)} linhas brasileiras")
            tmp = self.path.with_suffix(".tmp")
            with open(tmp, "w", newline="", encoding="utf-8") as f:
                csv.writer(f).writerows(rows)
            os.replace(tmp, self.path)
            self._load()
        except Exception as e:  # noqa: BLE001
            log.warning("RadioID: não consegui atualizar (%s); tento de novo mais tarde", e)
            self.loaded_at = time.time() - MAX_AGE_S + 3600   # tenta de novo em 1 h
        finally:
            self._busy = False

    @staticmethod
    def _parse(raw: bytes) -> list[tuple[str, str, str]]:
        out = []
        for row in csv.DictReader(io.StringIO(raw.decode("utf-8", "replace"))):
            if (row.get("COUNTRY") or "").strip() != "Brazil":
                continue
            uf = to_uf(row.get("STATE") or "")
            if uf:
                out.append(((row.get("RADIO_ID") or "").strip(), (row.get("CALLSIGN") or "").strip().upper(), uf))
        return out

    def uf_of(self, src_id: int | None, call: str) -> str | None:
        if src_id and src_id in self.by_id:
            return self.by_id[src_id]
        return self.by_call.get(call)
