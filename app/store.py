"""Armazenamento em SQLite: QSOs encerrados e configurações persistentes."""
import sqlite3
import time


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
            CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT);
            """
        )
        self.db.commit()

    # ---- QSOs ----
    COLS = ("id", "proto", "net", "call", "name", "alias", "src_id", "dest_id",
            "dest", "dest_name", "via", "start", "stop", "dur")

    def add_qso(self, q: dict) -> None:
        self.db.execute(
            f"INSERT OR REPLACE INTO qso ({','.join(self.COLS)}) VALUES ({','.join('?' * len(self.COLS))})",
            [q.get(c) for c in self.COLS],
        )
        self.db.commit()

    @staticmethod
    def _protos(protos) -> tuple[str, list]:
        """Trecho de WHERE para o filtro de modos (None/vazio = todos)."""
        if not protos:
            return "", []
        return f" AND proto IN ({','.join('?' * len(protos))})", list(protos)

    def recent(self, limit: int, protos=None) -> list[dict]:
        w, a = self._protos(protos)
        rows = self.db.execute(f"SELECT * FROM qso WHERE 1=1{w} ORDER BY stop DESC LIMIT ?", (*a, limit)).fetchall()
        return [dict(r) for r in rows]

    def stats(self, since: int, protos=None) -> dict:
        w, a = self._protos(protos)
        one = self.db.execute(
            f"SELECT COUNT(*) n, COUNT(DISTINCT call) u FROM qso WHERE stop >= ?{w}", (since, *a)
        ).fetchone()
        top = self.db.execute(
            f"SELECT dest, dest_name, COUNT(*) n FROM qso WHERE stop >= ?{w} GROUP BY dest ORDER BY n DESC LIMIT 5",
            (since, *a),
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
                "SELECT stop, dest, net FROM qso WHERE UPPER(call) = ? OR UPPER(call) LIKE ? OR UPPER(call) LIKE ?"
                " OR UPPER(call) LIKE ? ORDER BY stop DESC LIMIT 1",
                (c, c + "/%", c + "-%", c + " %"),
            ).fetchone()
            out[c] = dict(r) if r else None
        return out

    def prune(self, days: int) -> None:
        self.db.execute("DELETE FROM qso WHERE stop < ?", (int(time.time()) - days * 86400,))
        self.db.commit()

    # ---- configurações ----
    def get(self, k: str, default=None):
        r = self.db.execute("SELECT v FROM settings WHERE k = ?", (k,)).fetchone()
        return r["v"] if r else default

    def set(self, k: str, v: str) -> None:
        self.db.execute("INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)", (k, v))
        self.db.commit()
