"""Armazenamento em SQLite: QSOs encerrados e configurações persistentes."""
import sqlite3
import time

from .tgbr import TEST_DESTS


class Store:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(
            """
            CREATE TABLE IF NOT EXISTS qso (
                id TEXT PRIMARY KEY,
                proto TEXT, net TEXT, call TEXT, name TEXT, alias TEXT,
                src_id INTEGER, dest_id INTEGER, dest TEXT, dest_name TEXT,
                via TEXT, start INTEGER, stop INTEGER, dur INTEGER
            );
            CREATE INDEX IF NOT EXISTS qso_stop ON qso(stop);
            CREATE INDEX IF NOT EXISTS qso_start ON qso(start);
            CREATE INDEX IF NOT EXISTS qso_dest ON qso(net, dest, stop);
            CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
            """
        )
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(qso)")}
        if "bridge" not in cols:   # 1 = DMR ID de ponte/repetidora (não é uma pessoa)
            self.db.execute("ALTER TABLE qso ADD COLUMN bridge INTEGER NOT NULL DEFAULT 0")
        self.db.commit()

    def mark_bridges(self, ids: list[int], calls: list[str] = ()) -> None:
        """Reaplica as listas de pontes em todo o histórico (podem mudar no compose).
        ids: DMR IDs nas redes DMR (BrandMeister e TGIF); calls: indicativo base, em qualquer rede (PY2KCT pega PY2KCT/R, PY2KCT-B…)."""
        marks = ",".join("?" * len(ids)) or "NULL"
        by_call = " OR ".join("upper(call) = ? OR upper(call) LIKE ? OR upper(call) LIKE ? OR upper(call) LIKE ?"
                              for _ in calls) or "0"
        args = [*ids] + [v for c in calls for v in (c, f"{c}/%", f"{c}-%", f"{c} %")]
        self.db.execute(f"UPDATE qso SET bridge = CASE WHEN (net IN ('BrandMeister', 'TGIF') AND src_id IN ({marks})) "
                        f"OR ({by_call}) THEN 1 ELSE 0 END", args)
        self.db.commit()

    # ---- QSOs ----
    COLS = ("id", "proto", "net", "call", "name", "alias", "src_id", "dest_id",
            "dest", "dest_name", "via", "start", "stop", "dur", "bridge")

    def add_qso(self, q: dict) -> None:
        self.db.execute(
            f"INSERT OR REPLACE INTO qso ({','.join(self.COLS)}) VALUES ({','.join('?' * len(self.COLS))})",
            [q.get(c) for c in self.COLS],
        )
        self.db.commit()

    @staticmethod
    def _protos(protos, bridges: bool = True) -> tuple[str, list]:
        """Trecho de WHERE para o filtro de modos (None/vazio = todos) e para esconder as pontes."""
        w = "" if bridges else " AND bridge = 0"
        if not protos:
            return w, []
        return w + f" AND proto IN ({','.join('?' * len(protos))})", list(protos)

    def since(self, ts: float) -> list[dict]:
        return [dict(r) for r in self.db.execute("SELECT * FROM qso WHERE stop >= ? ORDER BY stop", (int(ts),))]

    def last_on(self, keys: list[str]) -> dict[str, int]:
        """Última atividade por destino (chave "rede|destino")."""
        out = {}
        for k in keys:
            net, _, dest = k.partition("|")
            r = self.db.execute("SELECT MAX(stop) m FROM qso WHERE net = ? AND dest = ?", (net, dest)).fetchone()
            if r and r["m"]:
                out[k] = r["m"]
        return out

    def recent(self, limit: int, protos=None, bridges: bool = True) -> list[dict]:
        w, a = self._protos(protos, bridges)
        rows = self.db.execute(f"SELECT * FROM qso WHERE 1=1{w} ORDER BY stop DESC LIMIT ?", (*a, limit)).fetchall()
        return [dict(r) for r in rows]

    def stats(self, since: int, protos=None, bridges: bool = True) -> dict:
        w, a = self._protos(protos, bridges)
        one = self.db.execute(
            f"SELECT COUNT(*) n, COUNT(DISTINCT CASE WHEN bridge = 0 THEN call END) u FROM qso WHERE stop >= ?{w}", (since, *a)
        ).fetchone()
        top = self.db.execute(
            f"SELECT net, dest, MAX(dest_name) dest_name, COUNT(*) n FROM qso WHERE stop >= ?{w}"
            f" AND NOT (net = 'BrandMeister' AND dest IN ({','.join('?' * len(TEST_DESTS))}))"
            f" GROUP BY net, dest ORDER BY n DESC LIMIT 5",   # por rede: TG 72444 do BM não é o da TGIF
            (since, *a, *sorted(TEST_DESTS)),
        ).fetchall()
        modes = self.db.execute(
            f"SELECT proto, COUNT(*) n FROM qso WHERE stop >= ?{w} GROUP BY proto", (since, *a)
        ).fetchall()
        return {
            "qsos": one["n"],
            "uniques": one["u"],
            "top": [dict(r) for r in top],
            "modes": {r["proto"]: r["n"] for r in modes},
        }

    def last_seen(self, calls: list[str]) -> dict:
        """Última vez que cada indicativo base apareceu (pega também /M, -P, " B"...)."""
        out = {}
        for c in calls:
            r = self.db.execute(
                "SELECT stop, dest, net FROM qso WHERE bridge = 0 AND (UPPER(call) = ? OR UPPER(call) LIKE ? OR UPPER(call) LIKE ?"
                " OR UPPER(call) LIKE ?) ORDER BY stop DESC LIMIT 1",
                (c, c + "/%", c + "-%", c + " %"),
            ).fetchone()
            out[c] = dict(r) if r else None
        return out

    def prune(self, days: int) -> None:
        self.db.execute("DELETE FROM qso WHERE stop < ?", (int(time.time()) - days * 86400,))
        self.db.commit()

    def known_ids(self) -> dict[int, tuple[str, str]]:
        """DMR ID -> (indicativo, nome) mais recente visto nas redes DMR (BrandMeister e TGIF)."""
        out: dict[int, tuple[str, str]] = {}
        for r in self.db.execute("SELECT src_id, call, name FROM qso WHERE net IN ('BrandMeister', 'TGIF') AND src_id > 0 "
                                 "AND call GLOB '*[A-Za-z]*' ORDER BY stop"):
            out[r["src_id"]] = (r["call"], r["name"] or "")
        return out

    def known_names(self, base) -> dict[str, str]:
        """Indicativo base -> nome mais recente visto em qualquer rede."""
        out: dict[str, str] = {}
        for r in self.db.execute("SELECT call, name FROM qso WHERE name <> '' AND call GLOB '*[A-Za-z]*' ORDER BY stop"):
            b = base(r["call"])
            if b:
                out[b] = r["name"]
        return out

    def fill_names(self, names: dict[str, str], base) -> int:
        """Completa o nome dos câmbios gravados sem nome (P25/NXDN não informam), pelo nome visto em outra rede."""
        n = 0
        for (call,) in self.db.execute("SELECT DISTINCT call FROM qso WHERE (name IS NULL OR name = '') "
                                       "AND call GLOB '*[A-Za-z]*'").fetchall():
            name = names.get(base(call))
            if name:
                n += self.db.execute("UPDATE qso SET name = ? WHERE call = ? AND (name IS NULL OR name = '')",
                                     (name, call)).rowcount
        self.db.commit()
        return n

    def fill_dest_names(self, names: dict[str, str]) -> int:
        """Completa o nome dos TGs do BrandMeister gravados sem nome (tabela de TGs brasileiros)."""
        n = 0
        for dest, name in names.items():
            n += self.db.execute("UPDATE qso SET dest_name = ? WHERE net = 'BrandMeister' AND dest = ? "
                                 "AND (dest_name IS NULL OR dest_name = '')", (name, dest)).rowcount
        self.db.commit()
        return n

    # ---- configurações ----
    def get(self, k: str, default=None):
        r = self.db.execute("SELECT v FROM settings WHERE k = ?", (k,)).fetchone()
        return r["v"] if r else default

    def set(self, k: str, v: str) -> None:
        self.db.execute("INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)", (k, v))
        self.db.commit()
