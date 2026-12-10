"""Backup diário do banco.

Cópia consistente (API de backup do SQLite, funciona com o monitor gravando), compactada com gzip.
Guarda as últimas N cópias diárias e M semanais.
"""
from __future__ import annotations

import gzip
import logging
import os
import shutil
import sqlite3
import time
from datetime import datetime
from pathlib import Path

log = logging.getLogger("backup")


class Backup:
    def __init__(self, db_path: str, dest: str, hour: int = 3, daily: int = 7, weekly: int = 4):
        self.db_path = db_path
        self.dest = Path(dest)
        self.hour, self.daily, self.weekly = hour, daily, weekly
        self.enabled = self.dest.is_dir()
        self.error = ""
        if not self.enabled:
            log.warning("pasta de backup %s não existe (volume não montado?): backup desligado", dest)

    def _files(self, kind: str) -> list[Path]:
        return sorted(self.dest.glob(f"{kind}-*.db.gz"))

    def last(self) -> dict | None:
        files = self._files("diario") + self._files("semanal")
        if not files:
            return None
        f = max(files, key=lambda p: p.stat().st_mtime)
        st = f.stat()
        return {"arquivo": f.name, "quando": int(st.st_mtime), "bytes": st.st_size}

    def due(self, now: float | None = None) -> bool:
        """Faz o backup do dia a partir da hora marcada (ou assim que o container subir, se perdeu a hora)."""
        if not self.enabled:
            return False
        d = datetime.fromtimestamp(now or time.time())
        return d.hour >= self.hour and not (self.dest / f"diario-{d:%Y-%m-%d}.db.gz").exists()

    def run(self) -> None:
        """Bloqueante: chamar com asyncio.to_thread."""
        d = datetime.now()
        final = self.dest / f"diario-{d:%Y-%m-%d}.db.gz"
        tmp = self.dest / f".tmp-{os.getpid()}.db"
        try:
            src = sqlite3.connect(self.db_path)
            dst = sqlite3.connect(tmp)
            with dst:
                src.backup(dst)
            src.close()
            dst.close()
            with open(tmp, "rb") as fi, gzip.open(final.with_suffix(".gz.part"), "wb", compresslevel=6) as fo:
                shutil.copyfileobj(fi, fo)
            final.with_suffix(".gz.part").replace(final)
            # semanal: se não há nenhuma cópia semanal dos últimos 7 dias
            weekly = self._files("semanal")
            if not weekly or time.time() - weekly[-1].stat().st_mtime > 6.5 * 86400:
                shutil.copy2(final, self.dest / f"semanal-{d:%Y-%m-%d}.db.gz")
            for kind, keep in (("diario", self.daily), ("semanal", self.weekly)):
                for old in self._files(kind)[:-keep]:
                    old.unlink(missing_ok=True)
            self.error = ""
            log.info("backup feito: %s (%.1f MB)", final.name, final.stat().st_size / 1048576)
        except Exception as e:  # noqa: BLE001
            self.error = str(e)
            log.warning("backup falhou: %s", e)
        finally:
            tmp.unlink(missing_ok=True)
            final.with_suffix(".gz.part").unlink(missing_ok=True)
