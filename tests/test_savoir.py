"""Le routage du savoir : l'index doit rester coherent avec les fichiers qu'il decrit.

Chaque test fixe une regression deja vecue (voir les commentaires de grist_coder.py) :
une unite qui remonte avec un contenu VIDE, ou une reponse hors sujet qui a l'air
d'en etre une.
"""
import grist_coder as g
import pytest

UNITES = g._savoir_index()


def test_index_non_vide():
    assert len(UNITES) >= 40


def test_ids_uniques():
    ids = [u["id"] for u in UNITES]
    assert len(ids) == len(set(ids))


@pytest.mark.parametrize("unite", UNITES, ids=lambda u: u["id"])
def test_chaque_unite_a_un_contenu(unite):
    """Regression « Qui regarde l'ecran » : bonne unite, zero caractere rendu."""
    assert (g._SAVOIR_DIR / unite["fichier"].split("/")[-1]).exists()
    assert g._savoir_corps(unite).strip(), f"corps vide pour {unite['id']}"


@pytest.mark.parametrize(
    "unite", [u for u in UNITES if u.get("marqueurs", {}).get("intention")],
    ids=lambda u: u["id"],
)
def test_une_intention_remonte_sa_propre_unite(unite):
    """Annoncer son intention doit ramener l'unite qui la porte, parmi les trois premieres."""
    marqueur = unite["marqueurs"]["intention"][0]
    rendu = g.savoir_faire(besoin=marqueur, limite=3)
    assert unite["id"] in [x["id"] for x in rendu["unites"]], marqueur


def test_hors_sujet_ne_rend_rien():
    """Une reponse hors sujet est pire qu'une absence de reponse."""
    rendu = g.savoir_faire(besoin="recette de la tarte aux pommes")
    assert rendu["unites"] == []


def test_deux_unites_au_plus_et_bornees():
    rendu = g.savoir_faire(besoin="formulaire carte tableau ecran page", limite=10)
    assert len(rendu["unites"]) <= 3
    for u in rendu["unites"]:
        assert len(u["contenu"]) <= 2500 + len(g._SAVOIR_SUITE)
