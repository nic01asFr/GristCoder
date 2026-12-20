"""La copie du lecteur de ThemeDef rend ce que rend l'original (vecteurs de lecture du kit)."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

RACINE = Path(__file__).resolve().parent.parent


@pytest.mark.skipif(not shutil.which("node"), reason="Node requis")
def test_les_142_vecteurs_du_kit_avec_les_ecarts_de_form_builder_et_eux_seuls():
    out = subprocess.run(["node", str(RACINE / "tests/js/themedef_vecteurs.js")], capture_output=True, text=True, timeout=60)
    r = json.loads(out.stdout.strip().splitlines()[-1])
    assert r["lectures"] == 142
    assert r["desaccords"] == r["attendus"]


def test_le_widget_lit_le_theme_du_document_sans_jamais_l_ecrire():
    w = (RACINE / "widget.html").read_text(encoding="utf-8")
    assert "/theme/themedef.js" in w
    # aucun ecrivain : ni AddTable ni AddRecord vers Theme_document depuis le widget
    assert "'AddTable','Theme_document'" not in w and '"AddTable","Theme_document"' not in w
