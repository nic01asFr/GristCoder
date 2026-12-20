"""Couche protocole MCP de GristCoder, sur le SDK officiel (mcp 2.x).

Le SDK porte le transport (Streamable HTTP), la negociation de version
(server/discover pour 2026-07-28, initialize pour les clients anciens), les
capacites declarees a chaque appel, et le scellement de l'etat des allers-retours
(requestState). Cette couche ne fait que trois choses :

1. authentifier comme avant (jeton Grist, jeton de widget gc-, jeton OAuth gco-,
   garde du pod, verrou proprietaire) et poser l'identite sur la requete ;
2. traduire les definitions du metier (outils, ressources, prompts) et ses
   resultats (dict -> structuredContent + texte, faute -> isError) ;
3. poser une carte du wizard dans le client MCP (elicitation) quand aucun widget
   n'est ouvert et que le client le permet : tours successifs pour les champs
   conditionnels, en « saisie requise » (2026-07-28) ou en requete directe
   (clients anciens). Le resultat a la forme exacte d'une reponse du widget.

Le metier (grist_coder) est passe en parametre a monter() : aucune importation
circulaire, et ce module se teste avec un metier simule.
"""
from __future__ import annotations

import hashlib
import json
import time
import os
from contextlib import asynccontextmanager
from typing import Any

import mcp_types as types
from mcp.server.lowlevel import Server
from mcp.server.request_state import RequestStateBoundary, RequestStateSecurity
from starlette.requests import Request
from starlette.responses import JSONResponse

from gristcoder import elicitation as eli

MODERNE = "2026-07-28"
TOURS_MAX = 8

# Annotations completees ici plutot que dans chaque definition : un client doit
# savoir quoi confirmer avant d'executer (MCP : destructiveHint, readOnlyHint).
ANNOTATIONS_EN_PLUS = {
    "grist_apply": {"destructiveHint": True},
    "grist_webhooks": {"destructiveHint": True},
    "grist_records_patch": {"destructiveHint": False},
    "grist_records_add": {"destructiveHint": False},
    "grist_upsert": {"destructiveHint": False},
    "canvas_write": {"destructiveHint": True},
    "canvas_wizard": {"readOnlyHint": True},
    "canvas_wizard_close": {"readOnlyHint": True},
    "session_open": {"readOnlyHint": True},
    "app_essai": {"destructiveHint": True},
    "app_ranger_pages": {"destructiveHint": False},
    "app_check": {"readOnlyHint": True},
}


def _outil(t: dict) -> types.Tool:
    d = dict(t)
    ann = {**(d.get("annotations") or {}), **ANNOTATIONS_EN_PLUS.get(d["name"], {})}
    if ann:
        d["annotations"] = ann
    return types.Tool.model_validate(d)


# ── Identite ────────────────────────────────────────────────────────────────

class Garde:
    """Authentification avant le SDK. Reprend a l'identique les controles de
    l'ancien POST /mcp, et depose l'identite dans scope["gristcoder"], que le
    gestionnaire relit sur ctx.request (une variable de contexte ne traverse pas
    toujours la frontiere des taches du SDK, une requete si)."""

    def __init__(self, app, m):
        self.app, self.m = app, m

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        m = self.m
        req = Request(scope)
        if m._trop_d_echecs(req):
            return await m._refus_debit()(scope, receive, send)
        bearer = m._auth(req.headers.get("authorization"))
        if not bearer:
            hdrs = ({"WWW-Authenticate": f'Bearer resource_metadata="{m.PUBLIC_URL}'
                     '/.well-known/oauth-protected-resource"'} if m._oauth_enabled() else {})
            return await JSONResponse({"error": "Authorization: Bearer requis"},
                                      status_code=401, headers=hdrs)(scope, receive, send)
        if not bearer.startswith("gco-") and not m._check_app_token(req):
            m._noter_echec(req)
            return await JSONResponse({"error": "Garde du pod : en-tete X-App-Token manquant ou invalide."},
                                      status_code=401)(scope, receive, send)
        uid_key = await m._resolve_uid_key(bearer, req.headers.get("x-grist-site"))
        if not uid_key:
            if not bearer.startswith("gc-"):
                m._noter_echec(req)
            return await JSONResponse({"error": "Token inconnu ou expire. Rechargez le widget."},
                                      status_code=401)(scope, receive, send)
        if not await m._proprietaire_ok(uid_key):
            return await m._refus_identite(req)(scope, receive, send)
        sid = req.headers.get("mcp-session-id") or ("cred:" + hashlib.sha1(bearer.encode()).hexdigest()[:12])
        if bearer.startswith("gc-") and m.registry.resolve(uid_key, bearer):
            m._active_tokens[sid] = bearer
        scope["gristcoder"] = {"uid": uid_key, "sid": sid,
                               "portee": bearer if bearer.startswith("gc-") else None}
        await self.app(scope, receive, send)


def _identite(ctx) -> dict:
    req = ctx.request
    gc = (getattr(req, "scope", None) or {}).get("gristcoder") if req is not None else None
    if not gc:
        raise PermissionError("requete non authentifiee")
    return gc


def _principal(ctx) -> str | None:
    """L'etat d'un aller-retour est lie a l'utilisateur GristCoder qui l'a ouvert."""
    try:
        return _identite(ctx)["uid"]
    except PermissionError:
        return None


# ── Resultats ───────────────────────────────────────────────────────────────

def _resultat(m, name: str, res: Any) -> types.CallToolResult:
    if name == "canvas_screenshot" and isinstance(res, dict) and res.get("ok") and "_image_b64" in res:
        return types.CallToolResult(content=[
            types.ImageContent(type="image", data=res["_image_b64"], mime_type=res.get("mime", "image/jpeg")),
            types.TextContent(type="text", text=json.dumps({
                "ok": True, "_next": "Rendu correct -> grist_view_create pour publier la page si pas "
                                     "encore fait. Correction necessaire -> canvas_patch."}, ensure_ascii=False))])
    texte = m._scrub_secrets(json.dumps(res, ensure_ascii=False, indent=2))
    structure = None
    if isinstance(res, dict):
        try:
            structure = json.loads(m._scrub_secrets(json.dumps(res, ensure_ascii=False)))
        except Exception:
            structure = None
    # Une faute signalee par le metier ({"error": ...}) devient isError : le client
    # la distingue d'un succes sans avoir a lire le texte.
    faute = isinstance(res, dict) and bool(res.get("error")) and not res.get("ok")
    return types.CallToolResult(content=[types.TextContent(type="text", text=texte)],
                                structured_content=structure, is_error=faute)


# ── Qui pilote ─────────────────────────────────────────────────────────────

_DERNIER_SIGNAL: dict = {}   # uid -> (nom du client, instant du dernier signal)


def _nom_client(ctx, params) -> str:
    """Le nom que le client MCP donne de lui-meme : dans _meta (2026-07-28) ou a l'initialisation."""
    meta = getattr(params, "meta", None)
    if isinstance(meta, dict):
        info = meta.get("io.modelcontextprotocol/clientInfo") or {}
        if isinstance(info, dict) and info.get("name"):
            return str(info["name"])
    try:
        info = ctx.session.client_params.clientInfo
        return str(getattr(info, "name", "") or "")
    except Exception:
        return ""


def _signaler_pilote(m, ctx, params, uid: str, args: dict) -> None:
    """Un client MCP autre que le widget appelle un outil : le widget le dit (« Piloté par … ») et garde
    sa saisie pour les moments ou ce client attend une reponse. Au plus un signal par minute et par compte."""
    nom = _nom_client(ctx, params)
    if not nom or nom == "grist-coder-widget":
        return
    maintenant = time.time()
    dernier = _DERNIER_SIGNAL.get(uid)
    if dernier and dernier[0] == nom and maintenant - dernier[1] < 60:
        return
    _DERNIER_SIGNAL[uid] = (nom, maintenant)
    ev = {"type": "pilote", "nom": nom[:60], "ts": maintenant}
    if isinstance(args.get("token"), str):
        ev["token"] = args["token"]
    try:
        m._push(uid, ev)
    except Exception:
        pass


# ── Wizard dans le client (elicitation) ────────────────────────────────────

def _peut_eliciter(ctx) -> bool:
    caps = ctx.session.client_capabilities if ctx.session is not None else None
    return bool(caps and caps.elicitation is not None)


def _contenu(r) -> tuple[str, dict]:
    """(action, contenu) depuis une reponse d'elicitation, quelle que soit sa forme."""
    if r is None:
        return "cancel", {}
    if hasattr(r, "model_dump"):
        r = r.model_dump(mode="json", by_alias=True)
    return r.get("action", "cancel"), r.get("content") or {}


def _finir(m, uid: str, token: str, step: dict, champs, connus: dict, action: str) -> dict:
    ctx_s = m.registry.resolve(uid, token) if token else None
    sid = step.get("id") or "carte"
    if action != "accept":
        resp = {"step_id": sid, "type": "cancel", "values": {"cancelled": True},
                "source": "elicitation", "action": action}
    else:
        resp = eli.reponse_finale(step, champs, connus)
        resp.pop("erreurs", None)
    if ctx_s is not None:
        ctx_s.wizard_responses.appendleft(resp)
        m._enrich_wizard_response(resp, sid, step.get("type", "form"), ctx_s)
    return resp


async def _eliciter_ancien(m, ctx, uid, token, step, champs) -> dict:
    """Client sans 2026-07-28 : requetes d'elicitation directes, tour par tour."""
    connus: dict = {}
    for tour in range(TOURS_MAX):
        a_poser = eli.tour_suivant(champs, connus)
        if not a_poser:
            break
        r = await ctx.session.elicit_form(eli.message(step, tour), eli.schema(a_poser),
                                          related_request_id=ctx.request_id)
        action, contenu = _contenu(r)
        if action != "accept":
            return _finir(m, uid, token, step, champs, connus, action)
        connus = eli.integrer(a_poser, connus, contenu)
    return _finir(m, uid, token, step, champs, connus, "accept")


def _eliciter_moderne(m, ctx, params, uid, token, step, champs):
    """2026-07-28 : chaque tour est un « input_required » ; le client rappelle
    l'outil avec les reponses et l'etat (scelle par le SDK, lie a l'utilisateur)."""
    etat = {"token": token, "connus": {}, "tour": 0}
    if params.request_state:
        try:
            etat = json.loads(params.request_state)
        except ValueError:
            pass
    connus = etat.get("connus") or {}
    tour = int(etat.get("tour") or 0)
    if params.input_responses:
        r = params.input_responses.get("carte")
        action, contenu = _contenu(r)
        if action != "accept":
            return _resultat(m, "canvas_wizard", _finir(m, uid, token, step, champs, connus, action))
        connus = eli.integrer(eli.tour_suivant(champs, connus), connus, contenu)
        tour += 1
    a_poser = eli.tour_suivant(champs, connus) if tour < TOURS_MAX else []
    if not a_poser:
        return _resultat(m, "canvas_wizard", _finir(m, uid, token, step, champs, connus, "accept"))
    demande = types.ElicitRequest(params=types.ElicitRequestFormParams(
        message=eli.message(step, tour), requested_schema=eli.schema(a_poser)))
    return types.InputRequiredResult(
        input_requests={"carte": demande},
        request_state=json.dumps({"token": token, "connus": connus, "tour": tour}, ensure_ascii=False))


# ── Serveur ─────────────────────────────────────────────────────────────────

def construire(m) -> Server:
    """Serveur MCP du SDK branche sur le metier m (module grist_coder)."""

    async def list_tools(ctx, params):
        return types.ListToolsResult(tools=[_outil(t) for t in m.TOOLS])

    async def call_tool(ctx, params):
        gc = _identite(ctx)
        m._portee_session.set(gc["portee"])
        name, args = params.name, dict(params.arguments or {})
        _signaler_pilote(m, ctx, params, gc["uid"], args)
        moderne = ctx.protocol_version == MODERNE
        # Suite d'un aller-retour d'elicitation : le client rappelle avec les memes
        # arguments, les reponses et l'etat ; on ne repasse pas par le metier.
        if name == "canvas_wizard" and moderne and (params.request_state or params.input_responses):
            step = _carte(args)
            champs = eli.champs_de_la_carte(step)
            etat = json.loads(params.request_state) if params.request_state else {}
            if champs is not None:
                return _eliciter_moderne(m, ctx, params, gc["uid"], etat.get("token", ""), step, champs)
        try:
            res = await m.call_tool(gc["uid"], gc["sid"], name, args)
        except Exception as e:  # noqa: BLE001 — une faute d'outil se rend au client, pas en erreur interne
            # Avant, une requete SQL fautive (colonne inconnue) remontait en « Internal server error » :
            # l'agent ne voyait pas la phrase de Grist qui lui disait quoi corriger.
            res = {"error": str(e) or e.__class__.__name__}
        if (name == "canvas_wizard" and isinstance(res, dict) and res.get("_code") == "sans_widget"
                and _peut_eliciter(ctx)):
            step = _carte(args)
            champs = eli.champs_de_la_carte(step)
            if champs is not None:
                if moderne:
                    return _eliciter_moderne(m, ctx, params, gc["uid"], res.get("token", ""), step, champs)
                return _resultat(m, name, await _eliciter_ancien(m, ctx, gc["uid"], res.get("token", ""),
                                                                 step, champs))
        return _resultat(m, name, res)

    async def list_prompts(ctx, params):
        return types.ListPromptsResult(prompts=[types.Prompt.model_validate(p) for p in m.PROMPTS])

    async def get_prompt(ctx, params):
        p = next((p for p in m.PROMPTS if p["name"] == params.name), None)
        if not p:
            raise ValueError(f"Prompt inconnu : {params.name}")
        return types.GetPromptResult.model_validate({
            "description": p["description"],
            "messages": m._prompt_messages(params.name, dict(params.arguments or {}))})

    async def list_resources(ctx, params):
        gc = _identite(ctx)
        return types.ListResourcesResult.model_validate({"resources": m._resources_list(gc["uid"])})

    async def list_templates(ctx, params):
        return types.ListResourceTemplatesResult.model_validate({"resourceTemplates": m.RESOURCE_TEMPLATES})

    async def read_resource(ctx, params):
        gc = _identite(ctx)
        m._portee_session.set(gc["portee"])
        contenu = await m._read_resource(gc["uid"], gc["sid"], str(params.uri))
        return types.ReadResourceResult.model_validate({"contents": [contenu]})

    srv = Server("grist-coder", version=m.VERSION, instructions=m.SERVER_INSTRUCTIONS,
                 on_list_tools=list_tools, on_call_tool=call_tool,
                 on_list_prompts=list_prompts, on_get_prompt=get_prompt,
                 on_list_resources=list_resources, on_list_resource_templates=list_templates,
                 on_read_resource=read_resource)
    cle = os.getenv("GRIST_CODER_STATE_KEY", "").strip()
    securite = (RequestStateSecurity(keys=[cle], bind_principal=_principal) if len(cle) >= 32
                else RequestStateSecurity(keys=[os.urandom(32)], bind_principal=_principal))
    srv.middleware.append(RequestStateBoundary(securite, default_audience="grist-coder"))
    return srv


def _carte(args: dict) -> dict:
    step = args.get("step", {})
    if isinstance(step, str):
        try:
            step = json.loads(step)
        except ValueError:
            step = {}
    return step if isinstance(step, dict) else {}


class Aiguillage:
    """Point d'entree ASGI : /mcp va au SDK (chemin exact, sans barre finale
    imposee), le flux du widget (GET /mcp?token=...) a sa route /evenements, tout
    le reste reste a l'application FastAPI du metier (widget, /register, OAuth...)."""

    def __init__(self, app_metier, app_mcp):
        self.metier, self.mcp = app_metier, app_mcp

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].rstrip("/") == "/mcp":
            if scope["method"] == "GET" and b"token=" in (scope.get("query_string") or b""):
                scope = dict(scope, path="/evenements", raw_path=b"/evenements")
                return await self.metier(scope, receive, send)
            if scope["method"] == "OPTIONS":
                return await self.metier(scope, receive, send)
            scope = dict(scope, path="/", raw_path=b"/")
            return await self.mcp(scope, receive, send)
        return await self.metier(scope, receive, send)


def aiguiller(app_metier, m):
    """Construit le point d'entree. Le gestionnaire de vie du SDK est enchaine
    dans celui de l'application metier via m._VIES_EN_PLUS."""
    from starlette.middleware.cors import CORSMiddleware
    srv = construire(m)
    asgi = srv.streamable_http_app(streamable_http_path="/", host="0.0.0.0")
    garde = CORSMiddleware(Garde(asgi, m), allow_origins=["*"], allow_methods=["*"],
                           allow_headers=["*"], expose_headers=["Mcp-Session-Id"])

    @asynccontextmanager
    async def vie():
        async with srv.session_manager.run():
            yield
    m._VIES_EN_PLUS.append(vie)
    return Aiguillage(app_metier, garde)
