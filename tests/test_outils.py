"""Le contrat des outils MCP : ce que voit un client avant tout appel."""
import re

import grist_coder as g

TOOLS = g.TOOLS


def test_noms_uniques():
    noms = [t["name"] for t in TOOLS]
    assert len(noms) == len(set(noms))


def test_chaque_outil_est_decrit():
    for t in TOOLS:
        assert t.get("description", "").strip(), t["name"]
        schema = t.get("inputSchema", {})
        assert schema.get("type") == "object", t["name"]
        props = schema.get("properties", {})
        for requis in schema.get("required", []):
            assert requis in props, f"{t['name']}: '{requis}' requis mais non declare"


def test_le_nombre_annonce_est_le_nombre_reel():
    """La doc a deja derive (34 annonces, 35 reels)."""
    annonce = re.search(r"OUTILS \((\d+)\)", g.SERVER_INSTRUCTIONS)
    assert annonce, "SERVER_INSTRUCTIONS n'annonce plus le nombre d'outils"
    assert int(annonce.group(1)) == len(TOOLS)


def test_les_prompts_sont_resolus():
    for p in g.PROMPTS:
        assert g._prompt_messages(p["name"], {}), p["name"]


def test_versions_alignees():
    """Meme controle que la CI GitLab : docstring, constante, chart, registre, paquet."""
    import json
    from pathlib import Path
    racine = Path(__file__).resolve().parent.parent
    doc = re.search(r"MCP Server v([\d.]+)", (racine / "grist_coder.py").read_text(encoding="utf-8")).group(1)
    chart = re.search(r'^appVersion:\s*["\']?([\d.]+)',
                      (racine / "charts/grist-coder/Chart.yaml").read_text(encoding="utf-8"), re.M).group(1)
    oci = json.loads((racine / "server.json").read_text(encoding="utf-8"))["packages"][0]["version"]
    paquet = re.search(r'^version = "([\d.]+)"', (racine / "pyproject.toml").read_text(encoding="utf-8"), re.M).group(1)
    assert doc == g.VERSION == chart == oci == paquet
