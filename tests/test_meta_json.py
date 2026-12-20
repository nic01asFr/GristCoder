"""Le piege qui a brique un document : un champ meta JSON passe en objet."""
import json

import grist_coder as g


def test_objet_serialise_en_chaine_json():
    sortie = g._normalise_json_meta({"widgetOptions": {"choices": ["a", "b"]}})
    assert isinstance(sortie["widgetOptions"], str)
    assert json.loads(sortie["widgetOptions"]) == {"choices": ["a", "b"]}


def test_chaine_deja_json_inchangee():
    brut = {"widgetOptions": '{"choices": ["a"]}'}
    assert g._normalise_json_meta(brut) == brut


def test_repr_python_refuse():
    """Quotes simples = repr() : le frontend ne sait plus relire le champ."""
    erreurs = g._erreurs_json_meta({"widgetOptions": "{'choices': ['a']}"})
    assert erreurs
    assert "widgetOptions" in erreurs[0]


def test_json_valide_accepte():
    assert g._erreurs_json_meta({"widgetOptions": '{"choices": ["a"]}'}) == []
