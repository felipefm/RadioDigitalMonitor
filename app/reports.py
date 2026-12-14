"""Relatórios sobre o histórico (SQLite). Só leitura: cada consulta abre a sua conexão.

Todas recebem o período [de, ate) em epoch e, opcionalmente, a lista de modos e a rede
(rede = onde o câmbio aconteceu: BrandMeister, TGIF, XLX026…; modo = o rádio de quem falou).
Horários são agrupados no fuso do container (TZ).
"""
import sqlite3

# indicativo "só número" = DMR ID sem indicativo conhecido, e pontes/repetidoras: ficam fora dos rankings de pessoas
_NOT_ID = "NOT (call GLOB '[0-9]*' AND call NOT GLOB '*[^0-9]*') AND bridge = 0"
_LOCAL = "'unixepoch','localtime'"


class Reports:
    def __init__(self, path: str):
        self.path = path

    def _q(self, sql: str, args) -> list[dict]:
        db = sqlite3.connect(f"file:{self.path}?mode=ro", uri=True)
        db.row_factory = sqlite3.Row
        try:
            return [dict(r) for r in db.execute(sql, args).fetchall()]
        finally:
            db.close()

    @staticmethod
    def _where(de: int, ate: int, modos: list[str] | None, pontes: bool = True, rede: str = "") -> tuple[str, list]:
        w, a = "start >= ? AND start < ?", [de, ate]
        if not pontes:
            w += " AND bridge = 0"
        if modos:
            w += f" AND proto IN ({','.join('?' * len(modos))})"
            a += list(modos)
        if rede:
            w += " AND net = ?"
            a.append(rede)
        return w, a

    # redes com câmbios no período (para o menu "Rede"): respeita modos e pontes, não a rede escolhida
    def redes(self, de, ate, modos, pontes=True):
        w, a = self._where(de, ate, modos, pontes)
        return self._q(f"SELECT net rede, COUNT(*) cambios FROM qso WHERE {w} GROUP BY net ORDER BY cambios DESC", a)

    # ---- visão geral ----
    def resumo(self, de, ate, modos, pontes=True, rede=""):
        w, a = self._where(de, ate, modos, pontes, rede)
        r = self._q(
            f"SELECT COUNT(*) cambios, COUNT(DISTINCT CASE WHEN {_NOT_ID} THEN UPPER(call) END) indicativos,"
            f" COUNT(DISTINCT net || '|' || dest) destinos, COALESCE(SUM(dur),0) tempo_s,"
            f" SUM(CASE WHEN dur IS NOT NULL THEN 1 ELSE 0 END) com_duracao FROM qso WHERE {w}", a)[0]
        r["desde"] = self._q("SELECT MIN(start) t FROM qso", [])[0]["t"]
        return r

    # 1. mapa de calor: dia da semana (0 = domingo) x hora
    def calor(self, de, ate, modos, pontes=True, rede=""):
        w, a = self._where(de, ate, modos, pontes, rede)
        return self._q(
            f"SELECT CAST(strftime('%w', start, {_LOCAL}) AS INT) dia, CAST(strftime('%H', start, {_LOCAL}) AS INT) hora,"
            f" COUNT(*) cambios, COUNT(DISTINCT CASE WHEN bridge = 0 THEN UPPER(call) END) indicativos FROM qso WHERE {w} GROUP BY dia, hora", a)

    # 2. top destinos
    def destinos(self, de, ate, modos, limite=2000, pontes=True, rede=""):
        w, a = self._where(de, ate, modos, pontes, rede)
        return self._q(
            f"SELECT dest destino, MAX(dest_name) nome, net rede, MAX(proto) modo, COUNT(*) cambios,"
            f" COUNT(DISTINCT CASE WHEN {_NOT_ID} THEN UPPER(call) END) indicativos, COALESCE(SUM(dur),0) tempo_s,"
            f" SUM(bridge) via_ponte FROM qso WHERE {w} GROUP BY dest, net ORDER BY cambios DESC LIMIT ?", [*a, limite])

    # 3. top indicativos (por câmbios ou por tempo no ar)
    def indicativos(self, de, ate, modos, ordem="cambios", limite=5000, pontes=True, rede=""):
        w, a = self._where(de, ate, modos, pontes, rede)
        col = "tempo_s" if ordem == "tempo" else "cambios"
        return self._q(
            f"SELECT UPPER(call) indicativo, MAX(name) nome, COUNT(*) cambios, COALESCE(SUM(dur),0) tempo_s,"
            f" GROUP_CONCAT(DISTINCT net) redes, GROUP_CONCAT(DISTINCT proto) modos, MAX(stop) ultima"
            f" FROM qso WHERE {w} AND {_NOT_ID} GROUP BY UPPER(call) ORDER BY {col} DESC, cambios DESC LIMIT ?",
            [*a, limite])

    # 4. ficha de um indicativo (pelo indicativo base: pega /M, -P, " B")
    def ficha(self, de, ate, modos, call: str, rede=""):
        c = call.upper()
        w, a = self._where(de, ate, modos, rede=rede)   # a ficha mostra tudo do indicativo pedido
        w += " AND (UPPER(call) = ? OR UPPER(call) LIKE ? OR UPPER(call) LIKE ? OR UPPER(call) LIKE ?)"
        a += [c, c + "/%", c + "-%", c + " %"]
        resumo = self._q(
            f"SELECT COUNT(*) cambios, COALESCE(SUM(dur),0) tempo_s, MIN(start) primeira, MAX(stop) ultima,"
            f" MAX(name) nome, COUNT(DISTINCT dest) destinos, MAX(bridge) ponte FROM qso WHERE {w}", a)[0]
        por_destino = self._q(
            f"SELECT dest destino, MAX(dest_name) nome, net rede, MAX(proto) modo, COUNT(*) cambios,"
            f" COALESCE(SUM(dur),0) tempo_s, MAX(stop) ultima FROM qso WHERE {w} GROUP BY dest, net ORDER BY cambios DESC", a)
        por_hora = self._q(
            f"SELECT CAST(strftime('%H', start, {_LOCAL}) AS INT) hora, COUNT(*) cambios FROM qso WHERE {w} GROUP BY hora", a)
        ultimas = self._q(
            f"SELECT start, stop, dur, proto modo, net rede, call indicativo, dest destino, dest_name nome_destino, via"
            f" FROM qso WHERE {w} ORDER BY start DESC LIMIT 200", a)
        return {"indicativo": c, "resumo": resumo, "por_destino": por_destino, "por_hora": por_hora, "ultimas": ultimas}

    # 5. atividade por modo ao longo do tempo (por hora em períodos curtos, por dia nos longos)
    def modos(self, de, ate, modos, pontes=True, rede=""):
        w, a = self._where(de, ate, modos, pontes, rede)
        span = ate - de
        if span <= 2 * 86400:
            escala, expr = "hora", f"strftime('%Y-%m-%d %H:00', start, {_LOCAL})"
        elif span <= 92 * 86400:
            escala, expr = "dia", f"date(start, {_LOCAL})"
        else:   # períodos longos: por semana (segunda-feira de cada semana)
            escala, expr = "semana", f"date(start, {_LOCAL}, '-6 days', 'weekday 1')"
        rows = self._q(
            f"SELECT {expr} periodo, proto modo, COUNT(*) cambios"
            f" FROM qso WHERE {w} GROUP BY periodo, modo ORDER BY periodo", a)
        return {"escala": escala, "linhas": rows}

    # 6. indicativos vistos pela primeira vez no período (dentro do histórico guardado)
    def estados(self, de, ate, modos, uf_of, base, ufs: dict, pontes=True, uf_prefixo=None, e_br=None, rede=""):
        """Operadores diferentes por estado.

        Fonte do estado, nesta ordem: RadioID (onde a pessoa diz morar) e, para quem não tem
        cadastro, o prefixo do indicativo (estimado). Estrangeiros ficam fora do mapa.
        """
        w, a = self._where(de, ate, modos, pontes, rede)
        rows = self._q(f"SELECT src_id, call, COUNT(*) n FROM qso WHERE {w} GROUP BY src_id, call", a)
        # junta por operador: o mesmo indicativo pode vir com IDs diferentes
        ops: dict[str, dict] = {}
        for r in rows:
            b = base(r["call"] or "")
            has_call = any(ch.isalpha() for ch in b)
            key = b if has_call else f"id:{r['src_id']}"
            o = ops.setdefault(key, {"n": 0, "uf": None, "fonte": None, "br": False})
            o["n"] += r["n"]
            uf = uf_of(r["src_id"], b if has_call else "")
            if uf:
                o.update(uf=uf, fonte="radioid", br=True)
                continue
            if has_call and e_br and e_br(b):
                o["br"] = True
                if o["fonte"] != "radioid" and uf_prefixo:
                    est = uf_prefixo(b)
                    if est:
                        o.update(uf=est, fonte="prefixo")
            elif not has_call and str(r["src_id"] or "").startswith("724"):
                o["br"] = True          # DMR ID brasileiro (724…) sem indicativo
        por_uf: dict[str, dict] = {}
        fontes = {"radioid": 0, "prefixo": 0}
        sem = {"operadores": 0, "cambios": 0}
        ext = {"operadores": 0, "cambios": 0}
        for o in ops.values():
            if not o["br"]:
                ext["operadores"] += 1; ext["cambios"] += o["n"]
            elif not o["uf"]:
                sem["operadores"] += 1; sem["cambios"] += o["n"]
            else:
                x = por_uf.setdefault(o["uf"], {"operadores": 0, "cambios": 0, "estimados": 0})
                x["operadores"] += 1; x["cambios"] += o["n"]
                x["estimados"] += o["fonte"] == "prefixo"
                fontes[o["fonte"]] += 1
        est = sorted(({"uf": uf, "nome": ufs.get(uf, uf), **v} for uf, v in por_uf.items()),
                     key=lambda x: (-x["operadores"], -x["cambios"]))
        com = sum(fontes.values())
        return {"estados": est, "brasileiros": com + sem["operadores"], "com_estado": com,
                "fontes": fontes, "sem_estado": sem, "estrangeiros": ext,
                "operadores": com + sem["operadores"] + ext["operadores"]}

    def novos(self, de, ate, modos, limite=200, pontes=True, rede=""):
        # "novo" = 1ª vez no histórico dentro dos filtros (com rede escolhida: 1ª vez naquela rede)
        conds, ma = [], []
        if modos:
            conds.append(f"proto IN ({','.join('?' * len(modos))})")
            ma = list(modos)
        if rede:
            conds.append("net = ?")
            ma.append(rede)
        mw = f" WHERE {' AND '.join(conds)}" if conds else ""
        return self._q(
            f"SELECT UPPER(call) indicativo, MAX(name) nome, MIN(start) primeira, COUNT(*) cambios,"
            f" GROUP_CONCAT(DISTINCT net) redes FROM qso{mw}{' AND' if mw else ' WHERE'} {_NOT_ID}"
            f" GROUP BY UPPER(call) HAVING primeira >= ? AND primeira < ? ORDER BY primeira DESC LIMIT ?",
            [*ma, de, ate, limite])
