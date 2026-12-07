"""Coletores de refletores (D-STAR / XLX / URF multiprotocolo).

Dois tipos:
  XlxDashboard  lê a página do dashboard padrão xlxd/urfd (tabela de "last heard") a cada N s.
                A tabela guarda o ÚLTIMO horário de cada indicativo, então uma chamada nova
                aparece como "horário mudou". Não informa duração.
  Xlx026Api     usa a API JSON do dashboard do XLX026 (início, fim, duração e protocolo
                de cada transmissão, mais quem está no ar agora).
"""
import asyncio
import logging
import math
import re
import time
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.parse import urljoin, urlparse

import aiohttp

log = logging.getLogger("refletores")

USER_AGENT = "RadioDigitalMonitor/1.0 (painel pessoal de homelab)"


def proto_label(raw: str | None, default: str = "D-STAR") -> str:
    """Traduz o protocolo informado pelo refletor para o modo exibido no painel."""
    r = (raw or "").upper()
    if not r:
        return default
    if "M17" in r:
        return "M17"
    if "YSF" in r or "C4FM" in r or "FUSION" in r or "IMRS" in r or "FCS" in r:
        return "YSF"
    if "DMR" in r or "MMDVM" in r or "BM" == r:
        return "DMR"
    if "P25" in r:
        return "P25"
    if "NXDN" in r:
        return "NXDN"
    if any(x in r for x in ("DCS", "DPLUS", "DEXTRA", "D-STAR", "DSTAR", "REF", "XRF")):
        return "D-STAR"
    return default


class _Poller:
    """Base comum: liga/desliga, contador de bytes e estado para o painel."""

    proto = "XLX"

    def __init__(self, url: str, on_qso, interval: float):
        self.url = url
        self.on_qso = on_qso
        self.interval = interval
        self.net = urlparse(url).hostname or url
        self.task: asyncio.Task | None = None
        self.session: aiohttp.ClientSession | None = None
        self.bytes_rx = 0
        self.ok: bool | None = None
        self.error = ""

    @property
    def state(self) -> str:
        if self.task is None:
            return "parado"
        if self.ok is None:
            return "conectando"
        return "conectado" if self.ok else "erro"

    async def start(self) -> None:
        if self.task is None:
            self.session = aiohttp.ClientSession(
                headers={"User-Agent": USER_AGENT},
                timeout=aiohttp.ClientTimeout(total=25),
            )
            self.task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        task, self.task = self.task, None
        if task:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
        if self.session:
            await self.session.close()
            self.session = None
        self.ok = None

    async def fetch(self, url: str) -> str:
        assert self.session is not None
        async with self.session.get(url) as r:
            r.raise_for_status()
            body = await r.read()
            # content_length é o tamanho comprimido (gzip) quando o servidor informa
            self.bytes_rx += (r.content_length or len(body)) + 300
            return body.decode(r.charset or "utf-8", errors="replace")

    async def _run(self) -> None:
        first = True
        while True:
            try:
                await self.poll(first)
                first = False
                if not self.ok:
                    log.info("%s: lendo normalmente", self.net)
                self.ok, self.error = True, ""
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001
                if self.ok is not False:
                    log.warning("%s: falha ao ler (%s)", self.net, e)
                self.ok, self.error = False, str(e)
            await asyncio.sleep(self.interval)

    async def poll(self, first: bool) -> None:  # pragma: no cover - abstrato
        raise NotImplementedError


# ---------------------------------------------------------------- dashboard HTML


class _TableParser(HTMLParser):
    """Extrai todas as tabelas como listas de linhas; cada célula vira (tag, texto)."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables: list[list[list[tuple[str, str]]]] = []
        self.title = ""
        self._stack: list[list] = []
        self._row: list | None = None
        self._cell: list[str] | None = None
        self._cell_tag = ""
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag == "title":
            self._in_title = True
        elif tag == "table":
            self._stack.append([])
        elif tag == "tr" and self._stack:
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell, self._cell_tag = [], tag
        elif tag == "img" and self._cell is not None:
            a = dict(attrs)
            if a.get("alt"):
                self._cell.append(f" {a['alt']} ")
        elif tag == "br" and self._cell is not None:
            self._cell.append(" ")

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        elif tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append((self._cell_tag, re.sub(r"\s+", " ", "".join(self._cell)).strip()))
            self._cell = None
        elif tag == "tr" and self._row is not None and self._stack:
            self._stack[-1].append(self._row)
            self._row = None
        elif tag == "table" and self._stack:
            self.tables.append(self._stack.pop())

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        if self._cell is not None:
            self._cell.append(data)


# nome da coluna -> campo (procura por trecho, minúsculas)
_COLS = [
    ("call", ("callsign", "indicativo")),
    ("suffix", ("suffix", "sufixo")),
    ("via", ("via", "gateway")),
    ("name", ("nome", "operador", "operator", "name")),
    ("city", ("cidade", "origem", "origin", "city")),
    ("time", ("last heard", "última", "ultima", "atividade", "activity", "horário")),
    ("proto", ("protocolo", "protocol")),
    ("module", ("listening", "ouvindo", "módulo", "modulo")),
]

_DATE_FORMATS = ("%d/%m/%Y, %H:%M:%S", "%d/%m/%Y %H:%M:%S", "%d.%m.%Y %H:%M:%S",
                 "%d.%m.%Y %H:%M", "%d/%m/%Y, %H:%M", "%d/%m/%Y %H:%M", "%Y-%m-%d %H:%M:%S")


def _map_header(cells: list[str]) -> dict[str, int]:
    m: dict[str, int] = {}
    for i, c in enumerate(cells):
        low = c.lower()
        for field, keys in _COLS:
            if field not in m and any(k in low for k in keys):
                m[field] = i
                break
    return m


def _parse_naive(s: str) -> float | None:
    s = s.strip()
    for f in _DATE_FORMATS:
        try:
            return datetime.strptime(s, f).replace(tzinfo=timezone.utc).timestamp()
        except ValueError:
            continue
    return None


class XlxDashboard(_Poller):
    """Dashboard padrão xlxd/urfd (e variantes brasileiras)."""

    def __init__(self, url: str, on_qso, interval: float = 30):
        super().__init__(url, on_qso, interval)
        base = url if url.endswith("/") or url.endswith(".php") else url + "/"
        self.page = base if base.endswith(".php") else urljoin(base, "index.php")
        self.nodes_page = self.page + "?show=repeaters"
        self.offset = 3 * 3600          # horário do dashboard -> UTC (padrão: Brasília, UTC-3)
        self.offset_learned = False
        self.seen: dict[tuple, str] = {}
        self.modules: dict[str, str] = {}
        self.node_proto: dict[str, str] = {}
        self.polls = 0

    async def poll(self, first: bool) -> None:
        html = await self.fetch(self.page)
        p = _TableParser()
        p.feed(html)
        m = re.search(r"\b(XLX|REF|XRF|DCS|URF)[0-9A-Z]{3}\b", p.title.upper())
        if m:
            self.net = m.group(0)
        if self.polls % 10 == 0:
            await self._load_nodes()
        self.polls += 1

        rows, header = self._find_rows(p)
        if header is None:
            raise ValueError("tabela de last heard não encontrada")
        # nomes dos módulos ("Module C | DStar Nacional (49)")
        for t in p.tables:
            for r in t:
                for tag, txt in r:
                    mm = re.match(r"M[oó]dul(?:e|o|os) ([A-Z])\s*\|\s*([^(]+)", txt)
                    if tag == "th" and mm:
                        self.modules[mm.group(1)] = mm.group(2).strip()

        now = time.time()
        if not self.offset_learned:
            # nenhuma chamada pode estar no futuro: se o fuso padrão (Brasília) colocar a mais recente
            # adiante do relógio, o dashboard está em outro fuso (ex.: UTC no XLX581)
            ti = header.get("time")
            naives = [n for c in rows if ti is not None and ti < len(c) and (n := _parse_naive(c[ti])) is not None]
            if naives and max(naives) + self.offset > now + 120:
                self.offset = math.floor((now - max(naives)) / 1800) * 1800
        for cells in rows:
            get = lambda f: cells[header[f]] if f in header and header[f] < len(cells) else ""  # noqa: E731
            call = get("call").split()[0] if get("call") else ""
            tstr = get("time")
            if not call or not tstr:
                continue
            key = (call, get("via"))
            changed = self.seen.get(key) != tstr
            self.seen[key] = tstr
            if not changed:
                continue
            naive = _parse_naive(tstr)
            if naive is None:
                continue
            if not first and not self.offset_learned:
                # chamada nova acabou de acontecer: aprende o fuso do dashboard
                self.offset = round((now - naive) / 1800) * 1800
                self.offset_learned = True
            ts = int(naive + self.offset)
            if ts > now + 300:
                continue  # horário impossível (fuso ainda errado)
            if first and now - ts > 3600:
                continue  # na carga inicial, só a última hora
            module = (get("module").strip()[-1:] or "").upper()
            via = get("via")
            node = via.split()[0] if via else call
            proto = proto_label(get("proto") or self.node_proto.get(node.upper()))
            await self.on_qso("stop", {
                "id": f"{self.net}:{call}:{ts}",
                "proto": proto,
                "net": self.net,
                "call": call,
                "name": get("name"),
                "alias": "",
                "src_id": 0,
                "dest_id": 0,
                "dest": f"{self.net} {module}".strip(),
                "dest_name": self.modules.get(module, ""),
                "via": via,
                "start": ts,
                "stop": ts,
                "dur": None,
                "_backfill": first,
            })

    def _find_rows(self, p: _TableParser):
        for t in p.tables:
            for i, r in enumerate(t):
                if not r or not all(tag == "th" for tag, _ in r):
                    continue
                h = _map_header([txt for _, txt in r])
                if "call" in h and "time" in h:
                    if "module" not in h:
                        h["module"] = len(r) - 1
                    data = [[txt for _, txt in row] for row in t[i + 1:]
                            if row and all(tag == "td" for tag, _ in row) and len(row) >= len(r) - 1]
                    return data, h
        return [], None

    async def _load_nodes(self) -> None:
        """Página de nós/repetidoras: protocolo de cada gateway (quando o dashboard mostra)."""
        try:
            html = await self.fetch(self.nodes_page)
        except Exception:  # noqa: BLE001
            return
        p = _TableParser()
        p.feed(html)
        for t in p.tables:
            for i, r in enumerate(t):
                if not r or not all(tag == "th" for tag, _ in r):
                    continue
                cols = [txt.lower() for _, txt in r]
                gi = next((j for j, c in enumerate(cols) if "gateway" in c or "callsign" in c or "indicativo" in c), None)
                pi = next((j for j, c in enumerate(cols) if "protoc" in c), None)
                if gi is None or pi is None:
                    continue
                for row in t[i + 1:]:
                    if len(row) > max(gi, pi):
                        node = row[gi][1].split()[0].upper() if row[gi][1] else ""
                        if node:
                            self.node_proto[node] = row[pi][1]
                return


# ---------------------------------------------------------------- XLX026 (API JSON)


class Xlx026Api(_Poller):
    """API JSON do dashboard do XLX026: histórico com duração + quem está no ar."""

    def __init__(self, url: str, on_qso, interval: float = 5):
        super().__init__(url, on_qso, interval)
        u = urlparse(url)
        self.base = f"{u.scheme}://{u.netloc}/"
        self.net = "XLX026"
        self.seen: set[str] = set()
        self.live_keys: set[str] = set()
        self.modules: dict[str, str] = {}
        self.polls = 0

    def _q(self, x: dict, kind_backfill: bool = False) -> dict:
        mod = x.get("module") or ""
        start = int(x.get("started_at") or time.time())
        end = int(x.get("ended_at") or 0)
        return {
            "id": f"XLX026:{x.get('key')}",
            "proto": proto_label(x.get("protocol")),
            "net": self.net,
            "call": x.get("callsign") or "?",
            "name": x.get("name") or "",
            "alias": "",
            "src_id": 0,
            "dest_id": 0,
            "dest": f"XLX026 {mod}".strip(),
            "dest_name": self.modules.get(mod, ""),
            "via": x.get("gateway") or x.get("via") or "",
            "start": start,
            "stop": end,
            "dur": x.get("duration") if end else 0,
            "_backfill": kind_backfill,
        }

    async def poll(self, first: bool) -> None:
        import json

        # quem está no ar (leve: ~80 bytes quando ninguém transmite)
        live = json.loads(await self.fetch(urljoin(self.base, f"api/live.php?ts={int(time.time())}")))
        active = live.get("active") or {}
        keys_now = set()
        for x in active.values():
            if isinstance(x, dict) and x.get("key"):
                keys_now.add(x["key"])
                await self.on_qso("start", self._q(x))
        for k in self.live_keys - keys_now:
            await self.on_qso("gone", {"id": f"XLX026:{k}"})
        changed = bool(self.live_keys - keys_now)
        self.live_keys = keys_now

        # histórico: na largada, quando alguém termina de falar, e a cada ~30 s
        if first or changed or self.polls % 6 == 0:
            st = json.loads(await self.fetch(urljoin(self.base, f"api/status.php?history=30&ts={int(time.time())}")))
            for mod, info in (st.get("modules") or {}).items():
                if isinstance(info, dict) and info.get("name"):
                    self.modules[mod] = info["name"]
            for x in reversed(st.get("history") or []):
                k = x.get("key")
                if not k or k in self.seen or x.get("state") != "ended":
                    continue
                self.seen.add(k)
                q = self._q(x, first)
                if first and time.time() - q["stop"] > 3600:
                    continue
                await self.on_qso("stop", q)
        self.polls += 1


# ---------------------------------------------------------------- P25 / NXDN (dashboard DG9VH)


class G4klxDashboard(_Poller):
    """Dashboard "P25Reflector/NXDNReflector-Dashboard" (DG9VH) dos refletores G4KLX.

    A página traz a tabela com TODAS as transmissões (horário, indicativo, TG, gateway, duração)
    e o txinfo.php diz quem está transmitindo agora. O fuso vem no cabeçalho: "Time (UTC)".
    """

    def __init__(self, name: str, url: str, on_qso, interval: float = 30):
        # txinfo.php (quem está no ar) a cada 5 s; a página com o histórico a cada `interval`
        super().__init__(url, on_qso, 5)
        self.page_every = max(1, int(interval // 5))
        self.page = url if url.endswith("/") or url.endswith(".php") else url + "/"
        self.txinfo = urljoin(self.page, "txinfo.php")
        self.net = name
        self.proto = "NXDN" if "NXDN" in (name + url).upper() else "P25"
        self.tz = None
        self.seen: set[str] = set()
        self.live_ids: set[str] = set()
        self.polls = 0

    def _ts(self, s: str) -> int | None:
        from zoneinfo import ZoneInfo

        try:
            dt = datetime.strptime(s.strip(), "%Y-%m-%d %H:%M:%S")
        except ValueError:
            return None
        return int(dt.replace(tzinfo=self.tz or ZoneInfo("America/Sao_Paulo")).timestamp())

    def _q(self, cells: list[str], backfill: bool) -> dict | None:
        if len(cells) < 4:
            return None
        start = self._ts(cells[0])
        call = cells[1].split()[0].rstrip(":") if cells[1] else ""
        if start is None or not call:
            return None
        try:
            dur = int(float(cells[4])) if len(cells) > 4 and cells[4] else None
        except ValueError:
            dur = None
        return {
            "id": f"{self.net}:{call}:{start}",
            "proto": self.proto,
            "net": self.net,
            "call": call,
            "name": "",
            "alias": "",
            "src_id": 0,
            "dest_id": 0,
            "dest": cells[2],
            "dest_name": "",
            "via": cells[3],
            "start": start,
            "stop": start + (dur or 0),
            "dur": dur,
            "_backfill": backfill,
        }

    async def poll(self, first: bool) -> None:
        from zoneinfo import ZoneInfo

        # quem está transmitindo agora (resposta mínima quando ninguém fala)
        p = _TableParser()
        p.feed("<table>" + await self.fetch(self.txinfo) + "</table>")
        ids_now = set()
        for t in p.tables:
            for r in t:
                q = self._q([txt for _, txt in r], False) if len(r) >= 4 else None
                if q:
                    q["id"] = f"{self.net}:live:{q['call']}:{q['start']}"
                    q["stop"], q["dur"] = 0, 0
                    ids_now.add(q["id"])
                    await self.on_qso("start", q)
        for gone in self.live_ids - ids_now:
            await self.on_qso("gone", {"id": gone})
        ended = bool(self.live_ids - ids_now)
        self.live_ids = ids_now

        # histórico completo: na largada, quando alguém para de falar, e a cada ~intervalo
        if not (first or ended or self.polls % self.page_every == 0):
            self.polls += 1
            return
        self.polls += 1
        p = _TableParser()
        p.feed(await self.fetch(self.page))
        best, header = [], None
        for t in p.tables:
            if not t:
                continue
            h = [txt.lower() for _, txt in t[0]]
            if any("callsign" in c for c in h) and any("dur" in c for c in h) and len(t) > len(best):
                best, header = t, h
        if header is None:
            raise ValueError("tabela de transmissões não encontrada")
        m = re.search(r"time \(([^)]+)\)", header[0])
        if m:
            try:
                self.tz = ZoneInfo("UTC" if m.group(1).strip().upper() == "UTC" else m.group(1).strip().title().replace(" ", "_"))
            except Exception:  # noqa: BLE001
                self.tz = None
        now = time.time()
        for r in reversed(best[1:]):
            q = self._q([txt for _, txt in r], first)
            if not q or q["id"] in self.seen:
                continue
            self.seen.add(q["id"])
            if first and now - q["stop"] > 3600:
                continue
            await self.on_qso("stop", q)


def _split_named(entry: str) -> tuple[str, str]:
    """"Nome=url" -> (Nome, url); só "url" -> ("", url)."""
    if "=" in entry and not entry.lower().startswith("http"):
        n, u = entry.split("=", 1)
        return n.strip(), u.strip()
    return "", entry.strip()


def make_collectors(urls: list[str], g4klx: list[str], on_qso, interval: float) -> list[_Poller]:
    out: list[_Poller] = []
    for u in urls:
        host = urlparse(u).hostname or ""
        if host.endswith("xlx026.net"):
            out.append(Xlx026Api(u, on_qso))
        else:
            out.append(XlxDashboard(u, on_qso, interval))
    for entry in g4klx:
        name, u = _split_named(entry)
        out.append(G4klxDashboard(name or (urlparse(u).hostname or u), u, on_qso, interval))
    return out
