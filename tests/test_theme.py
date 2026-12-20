"""Le thème du widget et le plancher des artefacts suivent le design system.

Le widget charge /theme/maison.css (couleurs du contrat kit-theme/0.1, forme, polices), servie par le pod. Les
artefacts, eux, reçoivent les variables écrites en clair dans le plancher : un artefact publié ne doit jamais
dépendre du pod.
"""
import re
from pathlib import Path

from fastapi.testclient import TestClient

import grist_coder as g

RACINE = Path(g.__file__).resolve().parent
WIDGET = (RACINE / "widget.html").read_text(encoding="utf-8")
CONTRAT = ["fond", "surface", "surface-2", "texte", "texte-2", "bord", "bord-champ", "accent", "accent-texte",
           "accent-fond", "action", "action-texte", "action-survol", "action-actif", "focus", "ok", "ok-fond",
           "attention", "attention-fond", "attention-filet", "alerte", "alerte-fond", "info", "info-fond", "papier",
           "ombre"]


def test_la_feuille_du_theme_est_servie_avec_ses_polices():
    c = TestClient(g.app)
    r = c.get("/theme/maison.css")
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/css")
    for nom in re.findall(r"url\(([^)]+\.woff2)\)", r.text):
        f = c.get("/theme/" + nom)
        assert f.status_code == 200 and f.headers["content-type"] == "font/woff2", nom


def test_la_feuille_porte_les_26_variables_en_clair_et_en_sombre():
    css = (Path(g.__file__).with_name("theme") / "maison.css").read_text(encoding="utf-8")
    for mode in ("clair", "sombre"):
        bloc = css.split(f'[data-mode="{mode}"]', 1)[1].split("}", 1)[0]
        assert sorted(re.findall(r"--kit-([a-z0-9-]+):", bloc)) == sorted(CONTRAT), mode


def test_la_route_du_theme_refuse_ce_qui_n_est_pas_a_elle():
    c = TestClient(g.app)
    assert c.get("/theme/..%2Fgrist_coder.py").status_code in (400, 404)
    assert c.get("/theme/OFL-atkinson.txt").status_code == 200
    assert c.get("/theme/absent.css").status_code == 404


def test_le_widget_charge_le_theme_et_n_a_plus_de_couleur_en_dur_dans_sa_feuille():
    assert '<link rel="stylesheet" href="/theme/maison.css">' in WIDGET
    feuille = WIDGET[WIDGET.index("<style>"):WIDGET.index("</style>")]
    # Seules restent les valeurs de repli des variables (après la virgule d'un var()).
    sans_repli = re.sub(r"var\(--[a-z0-9-]+,#[0-9a-fA-F]{3,6}\)", "", feuille)
    assert re.findall(r"#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b", sans_repli) == []


def test_aucun_texte_du_widget_sous_14_px():
    feuille = WIDGET[WIDGET.index("<style>"):WIDGET.index("</style>")]
    for v, u in re.findall(r"font-size:\s*([\d.]+)(px|rem)", feuille):
        px = float(v) * (16 if u == "rem" else 1)
        assert px >= 14, f"font-size:{v}{u}"


def test_le_plancher_des_artefacts_pose_le_contrat_sans_adresse_du_pod():
    debut = WIDGET.index("var BASE_KIT_CLAIR")
    plancher = WIDGET[debut:WIDGET.index("var dsfrInject")]
    for mode in ("BASE_KIT_CLAIR", "BASE_KIT_SOMBRE"):
        valeur = re.search(mode + r" = '([^']*)'", plancher).group(1)
        assert sorted(re.findall(r"--kit-([a-z0-9-]+):", valeur)) == sorted(CONTRAT), mode
    assert "/theme/" not in plancher and "/harness/" not in plancher


def test_pas_d_emoji_dans_le_widget_ni_dans_le_savoir():
    """Le design system n'emploie pas d'emoji : ni dans l'interface du widget, ni dans les exemples
    que le serveur donne à l'agent (il les recopierait dans les apps)."""
    import re
    emoji = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF]")
    fichiers = [RACINE / "widget.html", RACINE / "grist_coder.py", *sorted((RACINE / "harness").glob("*.js")),
                *sorted((RACINE / "knowledge").glob("*.md"))]
    trouves = [f"{f.name}:{i}" for f in fichiers
               for i, l in enumerate(f.read_text(encoding="utf-8").splitlines(), 1) if emoji.search(l)]
    assert not trouves, trouves
