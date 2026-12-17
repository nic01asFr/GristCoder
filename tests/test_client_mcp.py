"""Les appels POST /mcp du widget et du harness doivent annoncer Accept JSON + SSE.

La specification Streamable HTTP l'impose. Constate en test : un serveur conforme
repond 406 « Client must accept both application/json and text/event-stream »
et l'agent du widget ne demarre pas.
"""
import re
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
FICHIERS = ["widget.html", "harness/agent-loop.js", "harness/mcp-tools.js"]


def test_chaque_post_mcp_annonce_accept():
    for nom in FICHIERS:
        texte = (RACINE / nom).read_text(encoding="utf-8")
        for m in re.finditer(r"fetch\(\s*(?:base|BASE)\s*\+\s*'/mcp'", texte):
            avant = texte[max(0, m.start() - 600):m.start()]
            assert "text/event-stream" in avant, f"{nom} : POST /mcp sans Accept SSE"
