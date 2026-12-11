"""Estado (UF) estimado pelo indicativo brasileiro: prefixo + número + 1ª letra do sufixo.

O número diz a região, e dentro da região a Anatel separa os estados por faixas de letras
(ex.: PU5 A–L = SC, M–Z = PR). A tabela foi montada a partir dos ~7.200 indicativos brasileiros
do RadioID.net (dez/2026) e acerta o estado cadastrado em ~98,7% dos casos.

É uma estimativa: o prefixo diz onde a licença foi emitida, não onde a pessoa mora hoje.
"""
from __future__ import annotations

import re

# Indicativos brasileiros (bloco ITU PPA–PYZ e ZVA–ZZZ).
_BR = re.compile(r"^(P[P-Y]|Z[V-Z])(\d)([A-Z])[A-Z]{0,3}$")

# prefixo+número -> UF (região inteira de um estado só)
_INTEIRO = {
    "PP1": "ES", "PP2": "GO", "PP5": "SC", "PP6": "SE", "PP7": "AL", "PP8": "AM",
    "PQ2": "TO", "PR2": "SP", "PR7": "PB", "PR8": "MA", "PS7": "RN", "PS8": "PI",
    "PT2": "DF", "PT7": "CE", "PT9": "MS", "PU3": "RS", "PU4": "MG", "PV2": "SP",
    "PV8": "RR", "PW8": "RO",
    "PY1": "RJ", "PY2": "SP", "PY3": "RS", "PY4": "MG", "PY5": "PR", "PY6": "BA",
    "PY7": "PE", "PY8": "PA", "PY9": "MT",
}

# prefixo+número -> faixas de letras do sufixo
_FAIXAS = {
    "PU1": [("A", "I", "ES"), ("J", "Z", "RJ")],
    "PU2": [("A", "E", "DF"), ("F", "H", "GO"), ("I", "J", "TO"), ("K", "Z", "SP")],
    "PU5": [("A", "L", "SC"), ("M", "Z", "PR")],
    "PU6": [("A", "I", "SE"), ("J", "Z", "BA")],
    "PU7": [("A", "D", "AL"), ("E", "H", "PB"), ("I", "L", "RN"), ("M", "P", "CE"), ("Q", "Z", "PE")],
    "PU8": [("A", "C", "AM"), ("D", "D", "RO"), ("M", "O", "MA"), ("P", "S", "PI"), ("T", "T", "RR"), ("W", "Y", "PA")],
    "PU9": [("A", "N", "MS"), ("O", "Z", "MT")],
}


def e_brasileiro(call: str) -> bool:
    return bool(_BR.match((call or "").upper()))


def uf_por_prefixo(call: str) -> str | None:
    m = _BR.match((call or "").upper())
    if not m:
        return None
    pre, letra = m.group(1) + m.group(2), m.group(3)
    if pre in _INTEIRO:
        return _INTEIRO[pre]
    for a, b, uf in _FAIXAS.get(pre, ()):
        if a <= letra <= b:
            return uf
    return None
