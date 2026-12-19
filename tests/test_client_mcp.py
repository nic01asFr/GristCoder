"""Le widget et le harness parlent au serveur par UN seul client MCP (mcpRequete),
en 2026-07-28 sans etat. Une requete brute (sans version ni methode en en-tete)
est refusee par le SDK (« Missing session ID ») : l'agent du widget ne demarre
pas. Historique : avant le SDK, un serveur conforme repondait 406 faute d'Accept.
"""
import re
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent
WIDGET = (RACINE / "widget.html").read_text(encoding="utf-8")


def _fonction(source, nom):
    i = source.index("async function " + nom + "(")
    return source[i:source.index("\n}\n", i)]


def test_un_seul_appel_direct_a_mcp():
    fichiers = {"widget.html": WIDGET}
    for f in (RACINE / "harness").glob("*.js"):
        fichiers[f"harness/{f.name}"] = f.read_text(encoding="utf-8")
    appels = [(nom, m.start()) for nom, src in fichiers.items()
              for m in re.finditer(r"fetch\(\s*(?:base|BASE)\s*\+\s*'/mcp'", src)]
    assert len(appels) == 1 and appels[0][0] == "widget.html", appels
    assert WIDGET.index("async function mcpRequete(") < appels[0][1]


def test_mcp_requete_porte_les_marques_2026():
    f = _fonction(WIDGET, "mcpRequete")
    for marque in ("text/event-stream", "'MCP-Protocol-Version'", "'Mcp-Method'", "'Mcp-Name'",
                   "io.modelcontextprotocol/protocolVersion", "io.modelcontextprotocol/clientInfo",
                   "io.modelcontextprotocol/clientCapabilities", "X-App-Token"):
        assert marque in f, marque
    assert "MCP_VERSION = '2026-07-28'" in WIDGET


def test_le_flux_du_widget_a_sa_route():
    assert "BASE+'/evenements?token='" in WIDGET
