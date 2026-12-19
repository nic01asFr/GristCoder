"""Chemin serveur du wizard : POST /wizard/{token} type la reponse selon la carte
emise, et renvoie 422 par champ quand elle n'est pas conforme."""
import pytest
from fastapi.testclient import TestClient

import grist_coder as g


@pytest.fixture
def session(monkeypatch):
    monkeypatch.setattr(g, "APP_AUTH_TOKEN", "")
    uid = "uid:test-wizard"
    g.registry.provision(uid, grist_key="cle-test", site="https://grist.example")
    ctx = g.registry.register_session(uid, "docTest", "Doc test", "https://grist.example",
                                      grist_key="cle-test")
    g._token_to_uid[ctx.token] = uid
    ctx._async_wizard_responses.clear()
    ctx._active_wizard_cards.clear()
    champs = g._wz_valider_champs([
        {"id": "nom", "type": "text", "required": True},
        {"id": "nb", "type": "integer", "max": 500},
        {"id": "cat", "type": "radio", "options": ["Suivi", "Carte"]},
        {"id": "couches", "type": "multiselect", "options": ["osm", "ign"],
         "condition": {"field": "cat", "operator": "==", "value": "Carte"}},
        {"id": "pub", "type": "toggle"},
    ])["champs"]
    ctx._active_wizard_cards["cadrage"] = {"type": "wizard_step", "token": ctx.token,
                                          "step": {"id": "cadrage", "type": "form", "fields": champs}}
    yield ctx
    g._token_to_uid.pop(ctx.token, None)


def test_reponse_typee(session):
    c = TestClient(g.app)
    r = c.post(f"/wizard/{session.token}", json={
        "step_id": "cadrage", "type": "form",
        "values": {"nom": " App ", "nb": "12", "cat": "Suivi", "couches": ["osm"], "pub": "on"}})
    assert r.status_code == 200
    v = session._async_wizard_responses["cadrage"]["values"]
    # Champ masque par sa condition (cat != Carte) : retire de la reponse
    assert v == {"nom": "App", "nb": 12, "cat": "Suivi", "pub": True}


def test_reponse_fautive_422_par_champ(session):
    c = TestClient(g.app)
    r = c.post(f"/wizard/{session.token}", json={
        "step_id": "cadrage", "type": "form", "values": {"nom": "", "nb": "3.5", "cat": "Autre"}})
    assert r.status_code == 422
    assert set(r.json()["erreurs"]) == {"nom", "nb", "cat"}
    assert "cadrage" not in session._async_wizard_responses


def test_annulation_non_controlee(session):
    c = TestClient(g.app)
    r = c.post(f"/wizard/{session.token}", json={
        "step_id": "cadrage", "type": "cancel", "values": {"cancelled": True}})
    assert r.status_code == 200
    assert session._async_wizard_responses["cadrage"]["type"] == "cancel"
