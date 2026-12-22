"""Couche protocole (gristcoder/protocole.py) : un vrai serveur HTTP, le client
officiel du SDK, en 2026-07-28 (server/discover, saisie requise) et en mode
ancien (initialize, requete d'elicitation directe)."""
import asyncio
import socket
import threading
import time

import httpx
import httpx2
import mcp_types as types
import pytest
import uvicorn
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

import grist_coder as g

JETON_APP = "garde-test"
UID = "uid:test-protocole"


def _port_libre():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close()
    return p


@pytest.fixture(scope="module")
def serveur():
    mp = pytest.MonkeyPatch()
    mp.setattr(g, "APP_AUTH_TOKEN", JETON_APP)
    g.registry.provision(UID, grist_key="cle-test", site="https://grist.example")
    ctx = g.registry.register_session(UID, "docProto", "Doc proto", "https://grist.example",
                                      grist_key="cle-test")
    g._token_to_uid[ctx.token] = UID
    port = _port_libre()
    cfg = uvicorn.Config(g.app, host="127.0.0.1", port=port, log_level="warning", lifespan="on")
    srv = uvicorn.Server(cfg)
    t = threading.Thread(target=srv.run, daemon=True); t.start()
    for _ in range(100):
        if srv.started: break
        time.sleep(0.05)
    yield {"url": f"http://127.0.0.1:{port}/mcp", "base": f"http://127.0.0.1:{port}", "ctx": ctx}
    srv.should_exit = True; t.join(timeout=5)
    g._token_to_uid.pop(ctx.token, None)
    mp.undo()


CARTE = {"id": "cadrage", "type": "form", "title": "Cadrage", "fields": [
    {"colId": "nom", "widget": "text", "label": "Nom", "required": True},
    {"colId": "nb", "widget": "integer", "label": "Utilisateurs", "max": 500},
    {"colId": "cat", "widget": "radio", "options": ["Suivi", "Carte"], "required": True},
    {"colId": "couches", "widget": "multiselect", "options": ["osm", "ign"],
     "condition": {"field": "cat", "operator": "==", "value": "Carte"}},
    {"colId": "pub", "widget": "checkbox", "label": "Publier"}]}


def _client(srv, mode, rappel=None, jeton=None):
    hc = httpx2.AsyncClient(headers={"Authorization": f"Bearer {jeton or srv['ctx'].token}",
                                     "X-App-Token": JETON_APP}, timeout=30)
    return hc, Client(streamable_http_client(srv["url"], http_client=hc), mode=mode,
                      elicitation_callback=rappel)


def _executer(coro):
    return asyncio.run(coro)


@pytest.mark.parametrize("mode,version", [("auto", "2026-07-28"), ("legacy", None)])
def test_outils_et_resultats(serveur, mode, version):
    async def f():
        hc, c = _client(serveur, mode)
        async with hc, c:
            if version:
                assert c.protocol_version == version
            outils = {t.name: t for t in (await c.list_tools()).tools}
            assert len(outils) == len(g.TOOLS)
            assert outils["grist_apply"].annotations.destructive_hint is True
            assert outils["savoir_faire"].annotations.read_only_hint is True
            r = await c.call_tool("savoir_faire", {"besoin": "afficher une carte avec filtres"})
            assert not r.is_error and r.structured_content["unites"]
            # Jeton de widget : un jeton qui n'est plus celui d'aucune session designe le meme document.
            r = await c.call_tool("canvas_read", {"token": "gc-inexistant"})
            assert "limite a son propre document" not in r.content[0].text
            r = await c.call_tool("grist_apply", {"actions": "pas une liste"})
            assert r.is_error
    _executer(f())


def _repondeur(tours):
    """Rappel d'elicitation : choisit Carte au premier tour, puis les fonds."""
    async def rappel(ctx, params):
        props = set(params.requested_schema["properties"])
        tours.append(sorted(props))
        if "nom" in props:
            return types.ElicitResult(action="accept", content={"nom": "Suivi des arretes", "nb": 12,
                                                                "cat": "Carte", "pub": True})
        return types.ElicitResult(action="accept", content={"couches": ["ign"]})
    return rappel


@pytest.mark.parametrize("mode", ["auto", "legacy"])
def test_carte_posee_en_tours_sans_widget(serveur, mode):
    tours = []

    async def f():
        hc, c = _client(serveur, mode, _repondeur(tours))
        async with hc, c:
            return await c.call_tool("canvas_wizard", {"step": CARTE})
    r = _executer(f())
    assert not r.is_error, r.content[0].text
    # Tour 1 : tout sauf le champ conditionnel ; tour 2 : le champ rendu visible.
    assert tours == [["cat", "nb", "nom", "pub"], ["couches"]]
    v = r.structured_content["values"]
    assert v == {"nom": "Suivi des arretes", "nb": 12, "cat": "Carte", "couches": ["ign"], "pub": True}
    assert r.structured_content["source"] == "elicitation"
    assert "_ux_task" in r.structured_content
    assert serveur["ctx"].wizard_responses[0]["values"] == v


def test_condition_fausse_un_seul_tour(serveur):
    tours = []

    async def rappel(ctx, params):
        tours.append(sorted(params.requested_schema["properties"]))
        return types.ElicitResult(action="accept", content={"nom": "x", "cat": "Suivi"})

    async def f():
        hc, c = _client(serveur, "auto", rappel)
        async with hc, c:
            return await c.call_tool("canvas_wizard", {"step": CARTE})
    r = _executer(f())
    assert len(tours) == 1
    assert "couches" not in r.structured_content["values"]
    assert r.structured_content["values"]["pub"] is False


@pytest.mark.parametrize("mode", ["auto", "legacy"])
def test_refus(serveur, mode):
    async def rappel(ctx, params):
        return types.ElicitResult(action="decline")

    async def f():
        hc, c = _client(serveur, mode, rappel)
        async with hc, c:
            return await c.call_tool("canvas_wizard", {"step": {"id": "q", "type": "choice",
                                     "title": "Type d'app ?", "choices": [{"id": "a", "label": "A"}]}})
    r = _executer(f())
    assert r.structured_content["status"] == "cancelled"
    assert r.structured_content["action"] == "decline"


def test_sans_elicitation_le_client_recoit_la_faute(serveur):
    async def f():
        hc, c = _client(serveur, "auto", None)
        async with hc, c:
            return await c.call_tool("canvas_wizard", {"step": CARTE})
    r = _executer(f())
    assert r.is_error and r.structured_content["_code"] == "sans_widget"


def test_carte_fautive_refusee_avant_tout(serveur):
    async def f():
        hc, c = _client(serveur, "auto", _repondeur([]))
        async with hc, c:
            return await c.call_tool("canvas_wizard", {"step": {"id": "f", "type": "form", "title": "x",
                                     "fields": [{"id": "a", "type": "slider"}]}})
    r = _executer(f())
    assert r.is_error and r.structured_content["erreurs"]


def test_garde(serveur):
    corps = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    h = {"accept": "application/json, text/event-stream", "content-type": "application/json"}
    assert httpx.post(serveur["url"], json=corps, headers=h).status_code == 401
    r = httpx.post(serveur["url"], json=corps, headers={**h, "Authorization": f"Bearer {serveur['ctx'].token}"})
    assert r.status_code == 401 and "X-App-Token" in r.text
    r = httpx.post(serveur["url"], json=corps, headers={**h, "Authorization": "Bearer gc-faux",
                                                       "X-App-Token": JETON_APP})
    assert r.status_code == 401


def test_flux_du_widget_reste_hors_du_sdk(serveur):
    # GET /mcp?token=... est le flux d'evenements du widget : il ne doit jamais
    # tomber dans le SDK (qui l'interpreterait comme une session MCP).
    r = httpx.get(serveur["url"] + "?token=gc-inconnu", headers={"X-App-Token": JETON_APP})
    assert r.status_code == 401 and r.text == "Authorization requis"


@pytest.mark.parametrize("method,params,nom", [
    ("tools/list", {}, None),
    ("tools/call", {"name": "savoir_faire", "arguments": {"besoin": "carte"}}, "savoir_faire"),
    ("resources/read", {"uri": "grist-coder://docs/wizard"}, "grist-coder://docs/wizard"),
])
def test_requete_du_widget(serveur, method, params, nom):
    """La forme exacte de mcpRequete() (widget.html) est acceptee par le SDK."""
    meta = {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": {"name": "grist-coder-widget", "version": "6.0"},
            "io.modelcontextprotocol/clientCapabilities": {}}
    h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
         "Authorization": f"Bearer {serveur['ctx'].token}", "MCP-Protocol-Version": "2026-07-28",
         "Mcp-Method": method, "X-App-Token": JETON_APP}
    if nom:
        h["Mcp-Name"] = nom
    r = httpx.post(serveur["url"], headers=h,
                   json={"jsonrpc": "2.0", "id": 1, "method": method, "params": {**params, "_meta": meta}})
    assert r.status_code == 200, r.text[:300]
    assert "result" in r.json(), r.text[:300]


def test_un_client_mcp_qui_pilote_est_signale_au_widget(monkeypatch):
    """Un client MCP autre que le widget qui appelle un outil : le widget l'apprend (« Piloté par … »),
    une fois par minute au plus ; les appels du widget lui-même ne comptent pas."""
    import types as _t
    from gristcoder import protocole as P
    pousses = []
    m = _t.SimpleNamespace(_push=lambda uid, ev: pousses.append((uid, ev)))
    P._DERNIER_SIGNAL.clear()
    def params(nom):
        return _t.SimpleNamespace(meta={"io.modelcontextprotocol/clientInfo": {"name": nom, "version": "1"}})
    ctx = _t.SimpleNamespace(session=None)
    P._signaler_pilote(m, ctx, params("grist-coder-widget"), "uid:1", {})
    assert pousses == []
    P._signaler_pilote(m, ctx, params("claude-ai"), "uid:1", {"token": "gc-x"})
    P._signaler_pilote(m, ctx, params("claude-ai"), "uid:1", {})
    assert len(pousses) == 1
    uid, ev = pousses[0]
    assert uid == "uid:1" and ev["type"] == "pilote" and ev["nom"] == "claude-ai" and ev["token"] == "gc-x"


@pytest.mark.parametrize("mode", ["brut", "sdk"])
def test_le_signal_de_pilote_part_du_vrai_serveur(serveur, monkeypatch, mode):
    """De bout en bout : un appel d'outil d'un client MCP (requete brute 2026-07-28, ou client du SDK)
    pousse l'evenement « pilote » vers les widgets du compte."""
    from gristcoder import protocole as P
    P._DERNIER_SIGNAL.clear()
    pousses = []
    vrai = g._push
    monkeypatch.setattr(g, "_push", lambda uid, ev: (pousses.append(ev), vrai(uid, ev))[1])
    if mode == "brut":
        meta = {"io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientInfo": {"name": "claude-ai", "version": "1"},
                "io.modelcontextprotocol/clientCapabilities": {}}
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
             "Authorization": f"Bearer {serveur['ctx'].token}", "MCP-Protocol-Version": "2026-07-28",
             "Mcp-Method": "tools/call", "Mcp-Name": "savoir_faire", "X-App-Token": JETON_APP}
        r = httpx.post(serveur["url"], headers=h, json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": "savoir_faire", "arguments": {"besoin": "carte"}, "_meta": meta}})
        assert r.status_code == 200, r.text[:300]
    else:
        async def go():
            hc, cl = _client(serveur, "auto")
            async with hc, cl:
                await cl.call_tool("savoir_faire", {"besoin": "carte"})
        _executer(go())
    assert any(ev.get("type") == "pilote" for ev in pousses), pousses


def test_une_faute_d_outil_revient_lisible(serveur, monkeypatch):
    async def casse(*a, **k):
        raise RuntimeError("Grist a repondu 400 : SQLITE_ERROR: no such column: Date_prevue")
    monkeypatch.setattr(g, "call_tool", casse)

    async def f():
        hc, c = _client(serveur, "auto")
        async with hc, c:
            return await c.call_tool("grist_sql", {"sql": "SELECT Date_prevue FROM Interventions"})
    r = _executer(f())
    assert r.is_error and "no such column: Date_prevue" in r.content[0].text


def test_chaque_outil_a_titre_marque_et_arguments_decrits():
    from gristcoder import protocole as P
    for t in g.TOOLS:
        o = P._outil(t)
        assert t["name"] in P.OUTILS_META, f"{t['name']} sans entree dans OUTILS_META"
        assert o.title and o.annotations.title, t["name"]
        assert o.annotations.read_only_hint is not None, t["name"]
        if not o.annotations.read_only_hint:
            assert o.annotations.destructive_hint is not None, t["name"]
        for k, v in (o.input_schema.get("properties") or {}).items():
            assert v.get("description"), f"{t['name']}.{k} sans description"
    assert set(P.OUTILS_META) == {t["name"] for t in g.TOOLS}


def test_un_argument_requis_manquant_est_dit_clairement(serveur):
    async def f():
        hc, c = _client(serveur, "auto")
        async with hc, c:
            return await c.call_tool("grist_records", {})
    r = _executer(f())
    assert r.is_error and "Argument requis manquant : table_id" in r.content[0].text


def test_un_appel_long_garde_le_flux_en_vie_pour_un_ancien_client(serveur, monkeypatch):
    """Vecu (12/2026) : « MCP error -32000: Connection closed » pendant les cartes du wizard.
    Un appel qui attend ne fait passer aucun octet ; un proxy coupe le flux muet. Un client
    d'avant 2026-07-28 doit recevoir un signe de vie regulier avant le resultat."""
    from gristcoder import protocole as p
    monkeypatch.setattr(p, "BATTEMENT_S", 0.3)

    async def lent(uid, sid, name, args):
        await asyncio.sleep(1.2)
        return {"ok": True}
    monkeypatch.setattr(g, "call_tool", lent)
    h = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json",
         "Authorization": f"Bearer {serveur['ctx'].token}", "X-App-Token": JETON_APP}
    r = httpx.post(serveur["url"], headers=h, json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": {"name": "ancien", "version": "1"}}})
    h = {**h, "Mcp-Session-Id": r.headers["mcp-session-id"], "MCP-Protocol-Version": "2025-11-25"}
    httpx.post(serveur["url"], headers=h, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
    corps = {"jsonrpc": "2.0", "id": 2, "method": "tools/call",
             "params": {"name": "session_info", "arguments": {}, "_meta": {"progressToken": "p1"}}}
    evenements = []
    with httpx.stream("POST", serveur["url"], headers=h, json=corps, timeout=10) as rep:
        for ligne in rep.iter_lines():
            if ligne.startswith("data:"):
                evenements.append(ligne[5:].strip())
    import json as _json
    messages = [_json.loads(e) for e in evenements if e]
    progressions = [x for x in messages if x.get("method") == "notifications/progress"]
    assert len(progressions) >= 2, messages
    assert messages[-1].get("id") == 2 and "result" in messages[-1]
