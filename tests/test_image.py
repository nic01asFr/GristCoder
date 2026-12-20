"""Ce que le serveur lit à côté de lui doit être copié dans l'image.

Vécu le 20/12/2026 : theme/ servi par /theme/{fichier} manquait au Dockerfile ; en local tout
passait, en production le widget perdait sa feuille, ses polices et son lecteur de thème (404).
"""
import re
from pathlib import Path

RACINE = Path(__file__).resolve().parent.parent


def test_chaque_chemin_lu_a_cote_du_serveur_est_copie_dans_l_image():
    source = (RACINE / "grist_coder.py").read_text(encoding="utf-8")
    lus = set(re.findall(r'Path\(__file__\)\.parent / "([^"]+)"', source))
    assert lus, "aucun chemin relevé : le motif ne correspond plus au code"
    copies = set()
    for ligne in (RACINE / "Dockerfile").read_text(encoding="utf-8").splitlines():
        m = re.match(r"\s*COPY\s+(\S+)\s+\S+", ligne)
        if m:
            copies.add(m.group(1).rstrip("/"))
    manquants = sorted(c for c in lus if c not in copies)
    assert not manquants, f"absents de l'image (ajouter un COPY au Dockerfile) : {manquants}"
