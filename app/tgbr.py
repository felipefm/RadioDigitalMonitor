"""TGs brasileiros do BrandMeister (nome, estado, teste de voz, emergência).

A tabela fica em static/tg-br.js, que o painel também carrega: um arquivo só para os dois lados.
"""
import json
from pathlib import Path

_SRC = Path(__file__).parent / "static" / "tg-br.js"


def _load() -> dict[int, dict]:
    txt = _SRC.read_text(encoding="utf-8")
    body = txt.rsplit("window.TG_BR =", 1)[1].strip().rstrip(";")
    return {int(k): v for k, v in json.loads(body).items()}


TG_BR = _load()
TEST_TGS = {k for k, v in TG_BR.items() if v.get("teste")}           # Echotest, Parrot: devolvem a sua voz
TEST_DESTS = {f"TG {k}" for k in TEST_TGS}


def tg_name(tg: int) -> str:
    return (TG_BR.get(tg) or {}).get("n", "")


def is_test(q: dict) -> bool:
    """Teste de voz do BrandMeister: não é conversa, fica fora das rodadas e dos rankings de destinos."""
    return q.get("net") == "BrandMeister" and q.get("dest") in TEST_DESTS
