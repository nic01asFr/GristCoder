"""Le contrat des champs du wizard : une reference (harness/wizard-contrat.js),
un miroir serveur (grist_coder._wz_*). Les memes cas passent dans les deux ;
toute divergence casse ce test.

Sans Node, la partie parite est sautee ; les attentes Python restent verifiees.
"""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

import grist_coder as g

RACINE = Path(__file__).resolve().parent.parent
MODULE = RACINE / "harness" / "wizard-contrat.js"

CHAMPS = [
    {"id": "nom", "type": "text", "label": "Nom", "required": True},
    {"id": "nb", "type": "number", "label": "Utilisateurs", "min": 1, "max": 500},
    {"id": "age", "widget": "integer"},
    {"id": "cat", "type": "select", "options": ["Suivi", "Carte", "Tableau de bord"]},
    {"id": "pub", "type": "toggle", "label": "Publier"},
    {"colId": "couches", "widget": "multiselect",
     "options": {"choices": [{"id": "osm", "label": "OSM"}, {"id": "ign", "label": "IGN"}]},
     "condition": {"field": "cat", "operator": "==", "value": "Carte"}},
    {"colId": "echeance", "type": "Date",
     "condition": {"op": "and", "rules": [
         {"field": "pub", "operator": "truthy"},
         {"op": "not", "rules": [{"field": "nb", "operator": "<", "value": 10}]}]}},
    {"id": "contact", "type": "email", "hint": "Adresse de reference"},
]

REPONSES = [
    {"nom": " Suivi test ", "nb": "12", "age": "40", "cat": "Suivi", "pub": False},
    {"nom": "", "nb": "abc", "cat": "Carte", "couches": ["osm"], "pub": "on",
     "echeance": "2026-12-31"},
    {"nom": "x", "nb": "12,5", "age": "3.5", "cat": "Carte", "couches": "zzz",
     "pub": True, "echeance": "31/12/2026", "contact": "pas-un-mail"},
    {"nom": "x", "nb": "5", "cat": "Inconnue", "pub": True, "echeance": "nimporte"},
    {"nom": "x", "nb": "9999"},
]

CARTES_FAUTIVES = [
    [],
    [{"id": "a", "type": "slider"}],
    [{"id": "a"}, {"id": "a"}],
    [{"type": "text"}],
    [{"id": "s", "type": "select"}],
    [{"id": "a", "condition": {"field": "a", "operator": "eq", "value": 1}}],
    [{"id": "a", "condition": {"field": "zz", "operator": "=="}}],
    [{"id": "a", "condition": {"op": "xor", "rules": []}}],
    [{"id": "a", "condition": {"op": "not", "rules": [{"field": "a"}, {"field": "a"}]}}],
    [{"id": "a", "condition": {"source": "audience", "field": "a"}}],
]

CONDITIONS = [
    ({"field": "a", "operator": "==", "value": 1}, {"a": "1"}),
    ({"field": "a", "operator": "==", "value": 0}, {"a": ""}),
    ({"field": "a", "operator": "!=", "value": "x"}, {"a": None}),
    ({"field": "a", "operator": ">=", "value": 3}, {"a": "3"}),
    ({"field": "a", "operator": "<", "value": "z"}, {"a": 1}),
    ({"field": "a", "operator": "contains", "value": "b"}, {"a": ["a", "b"]}),
    ({"field": "a", "operator": "contains", "value": "ar"}, {"a": "Carte"}),
    ({"field": "a", "operator": "in", "value": [1, 2]}, {"a": "2"}),
    ({"field": "a", "operator": "notIn", "value": "x"}, {"a": "y"}),
    ({"field": "a", "operator": "truthy"}, {"a": []}),
    ({"field": "a", "operator": "truthy"}, {"a": "false"}),
    ({"field": "a", "operator": "empty"}, {"a": []}),
    ({"field": "a", "operator": "notEmpty"}, {}),
    ({"field": "a", "operator": "==", "value": "a"}, {"a": ["a"]}),
    ({"op": "or", "rules": [{"field": "a", "operator": "empty"},
                            {"field": "b", "operator": "==", "value": True}]}, {"a": "x", "b": "true"}),
    ({}, {}),
]


def python():
    return {
        "valides": [g._wz_valider_champs(CHAMPS)["champs"]],
        "typages": [g._wz_typer(g._wz_valider_champs(CHAMPS)["champs"], r) for r in REPONSES],
        "fautes": [len(g._wz_valider_champs(c)["erreurs"]) > 0 for c in CARTES_FAUTIVES],
        "conditions": [g._wz_evaluer(c, v) for c, v in CONDITIONS],
    }


def node():
    script = """
const C = require(process.argv[1]);
const d = JSON.parse(require('fs').readFileSync(0, 'utf8'));
const champs = C.validerChamps(d.champs).champs;
process.stdout.write(JSON.stringify({
  valides: [champs],
  typages: d.reponses.map(r => C.typer(champs, r)),
  fautes: d.fautives.map(c => C.validerChamps(c).erreurs.length > 0),
  conditions: d.conditions.map(([c, v]) => C.evaluer(c, v)),
}));
"""
    entree = json.dumps({"champs": CHAMPS, "reponses": REPONSES,
                         "fautives": CARTES_FAUTIVES, "conditions": CONDITIONS})
    out = subprocess.run(["node", "-e", script, str(MODULE)], input=entree,
                         capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.skipif(not shutil.which("node"), reason="Node absent")
def test_parite_js_python():
    # Passage par JSON des deux cotes : memes types qu'apres le transport HTTP.
    assert json.loads(json.dumps(python())) == node()


def test_toutes_les_cartes_fautives_sont_refusees():
    assert all(python()["fautes"])


def test_typage_attendu():
    t = python()["typages"]
    assert t[0] == {"values": {"nom": "Suivi test", "nb": 12, "age": 40, "cat": "Suivi",
                               "pub": False, "contact": None}, "erreurs": {}}
    # Champ requis vide, nombre illisible, champ conditionnel visible et rempli
    assert t[1]["erreurs"] == {"nom": "Champ requis.", "nb": "Nombre attendu."}
    assert t[1]["values"]["couches"] == ["osm"] and t[1]["values"]["pub"] is True
    # Virgule decimale acceptee ; entier, option, date, e-mail controles
    assert t[2]["values"]["nb"] == 12.5
    assert set(t[2]["erreurs"]) == {"age", "couches", "echeance", "contact"}
    # Condition fausse (nb < 10) : echeance masquee, donc ni controlee ni rendue
    assert "echeance" not in t[3]["values"] and "echeance" not in t[3]["erreurs"]
    assert t[3]["erreurs"] == {"cat": "Option inconnue : Inconnue."}
    assert t[4]["erreurs"] == {"nb": "Maximum : 500."}


def test_operateur_alias_propose_la_correction():
    e = g._wz_valider_champs([{"id": "a", "condition": {"field": "a", "operator": "eq"}}])["erreurs"]
    assert "vouliez-vous dire « == »" in e[0]


def _js_constantes():
    out = subprocess.run(["node", "-e",
        "const C=require(process.argv[1]);process.stdout.write(JSON.stringify({w:C.WIDGETS,o:C.OPERATEURS}))",
        str(MODULE)], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


@pytest.mark.skipif(not shutil.which("node"), reason="Node absent")
def test_une_seule_liste_de_widgets_et_d_operateurs():
    """Serveur, module de reference, schema ask_user du harness et description de
    canvas_wizard annoncent les memes widgets et les memes operateurs."""
    js = _js_constantes()
    assert g._WZ_WIDGETS == js["w"]
    assert g._WZ_OPERATEURS == js["o"]
    outils = (RACINE / "harness" / "mcp-tools.js").read_text(encoding="utf-8")
    assert "enum: [" + ", ".join("'" + w + "'" for w in js["w"]) + "]" in outils
    desc = json.dumps(next(t for t in g.TOOLS if t["name"] == "canvas_wizard"), ensure_ascii=False)
    assert "|".join(js["w"]) in desc
    assert ",".join(js["o"]) in desc


def test_le_widget_charge_le_contrat_et_n_a_plus_de_submit_inline():
    w = (RACINE / "widget.html").read_text(encoding="utf-8")
    assert w.index('src="/harness/wizard-contrat.js"') < w.index("function _wzForm(")
    assert 'onsubmit="wzSubmitForm' not in w
