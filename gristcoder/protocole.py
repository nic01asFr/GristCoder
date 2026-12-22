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

import anyio
import mcp_types as types
from mcp.server.lowlevel import Server
from mcp.server.request_state import RequestStateBoundary, RequestStateSecurity
from starlette.requests import Request
from starlette.responses import JSONResponse

from gristcoder import elicitation as eli

MODERNE = "2026-07-28"
TOURS_MAX = 8

# Ce qu'un client doit savoir de chaque outil avant de l'appeler (MCP : title, readOnlyHint,
# destructiveHint, idempotentHint, openWorldHint), complete ici pour tous les outils plutot que dans
# chaque definition. test_protocole verifie qu'aucun outil n'en manque.
#   L = lecture seule ; E = ecrit sans rien detruire ; D = peut ecraser ou supprimer.
_L, _E, _D = ({"readOnlyHint": True}, {"readOnlyHint": False, "destructiveHint": False},
              {"readOnlyHint": False, "destructiveHint": True})
_I, _O = {"idempotentHint": True}, {"openWorldHint": True}
OUTILS_META = {
    "sessions_list":           ("Lister les documents ouverts", _L),
    "session_open":            ("Ouvrir une session sur un document", {**_L, **_I}),
    "session_select":          ("Choisir la session courante", {**_L, **_I}),
    "grist_doc_create":        ("Créer un document Grist", _E),
    "session_info":            ("Résumer la session", _L),
    "canvas_select":           ("Choisir l'écran", {**_L, **_I}),
    "canvas_read":             ("Lire le code de l'écran", _L),
    "canvas_write":            ("Écrire l'écran", {**_D, **_I}),
    "canvas_patch":            ("Modifier un fragment de l'écran", _D),
    "canvas_exec":             ("Exécuter le code Python de l'écran", {**_E, **_O}),
    "canvas_screenshot":       ("Capturer l'écran", _L),
    "canvas_type":             ("Changer le type de l'écran", {**_E, **_I}),
    "canvas_wizard":           ("Poser une carte de cadrage", _L),
    "canvas_wizard_close":     ("Fermer une carte", {**_L, **_I}),
    "plan_update":             ("Mettre à jour le plan du projet", {**_E, **_I}),
    "canvas_context_update":   ("Afficher une carte de contexte", {**_E, **_I}),
    "chat_reply":              ("Répondre dans le chat du widget", _E),
    "wait_for_chat":           ("Attendre un message de la personne", _L),
    "subagent_call":           ("Consulter un spécialiste", {**_L, **_O}),
    "artefact_init":           ("Préparer la table des écrans", {**_E, **_I}),
    "artefact_publish":        ("Publier l'écran dans le document", _E),
    "savoir_faire":            ("Consulter le savoir-faire", _L),
    "grist_schema":            ("Lire la structure du document", _L),
    "grist_records":           ("Lire des lignes", _L),
    "grist_sql":               ("Interroger les données (SQL)", _L),
    "grist_records_add":       ("Ajouter des lignes", _E),
    "grist_records_patch":     ("Modifier des lignes", {**_D, **_I}),
    "grist_upsert":            ("Écrire des lignes par clé", {**_D, **_I}),
    "app_essai":               ("Essayer l'écran par de vrais gestes", _D),
    "app_ranger_pages":        ("Ranger les pages", {**_E, **_I}),
    "app_check":               ("Contrôler l'app", _L),
    "grist_apply":             ("Appliquer des actions Grist", _D),
    "grist_validate":          ("Vérifier des actions avant écriture", _L),
    "grist_views_list":        ("Lister les pages", _L),
    "grist_section_configure": ("Configurer une vue", {**_E, **_I}),
    "grist_view_add_widget":   ("Ajouter un widget à une page", _E),
    "grist_view_create":       ("Créer une page", _E),
    "grist_webhooks":          ("Gérer les webhooks", {**_D, **_O}),
}
# Arguments communs qu'une definition laisse sans description.
DESCRIPTIONS_ARGUMENTS = {
    "token": "Jeton de session (gc-...) : a passer quand plusieurs documents sont ouverts",
    "table_id": "Identifiant de la table Grist (ex. Interventions)",
    "limit": "Nombre maximal de lignes rendues (100 au plus)",
    "code": "Code complet de l'ecran",
    "message": "Texte du message",
    "timeout": "Attente maximale, en secondes",
    "max_tokens": "Longueur maximale de la reponse",
}
ANNOTATIONS_EN_PLUS = {n: a for n, (_, a) in OUTILS_META.items()}   # nom garde pour l'existant


def _outil(t: dict) -> types.Tool:
    d = dict(t)
    titre, ann = OUTILS_META.get(d["name"], (None, {}))
    d["annotations"] = {**(d.get("annotations") or {}), **ann, **({"title": titre} if titre else {})}
    if titre:
        d.setdefault("title", titre)
    schema = dict(d.get("inputSchema") or {"type": "object"})
    props = {}
    for k, v in (schema.get("properties") or {}).items():
        v = dict(v)
        if not v.get("description") and k in DESCRIPTIONS_ARGUMENTS:
            v["description"] = DESCRIPTIONS_ARGUMENTS[k]
        props[k] = v
    if props:
        schema["properties"] = props
    d["inputSchema"] = schema
    return types.Tool.model_validate(d)


def _manquants(m, name, args):
    """Arguments requis absents ou vides, d'apres le schema annonce. Sans cette verification, l'outil
    echouait sur une cle Python (« 'table_id' ») ou envoyait null a Grist."""
    t = next((x for x in m.TOOLS if x["name"] == name), None)
    if not t:
        return []
    schema = t.get("inputSchema") or {}
    return [k for k in schema.get("required", []) if args.get(k) in (None, "", [], {})]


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
        manque = _manquants(m, name, args)
        if manque:
            props = ((next((x for x in m.TOOLS if x["name"] == name), {}).get("inputSchema") or {})
                     .get("properties") or {})
            detail = "; ".join(f"{k} : {(props.get(k) or {}).get('description') or DESCRIPTIONS_ARGUMENTS.get(k, '')}"
                               for k in manque)
            return _resultat(m, name, {"error": f"Argument requis manquant : {', '.join(manque)}.",
                                       "_hint": detail})
        try:
            res = await _avec_battement(ctx, m.call_tool(gc["uid"], gc["sid"], name, args), moderne)
        except KeyError as e:
            cle = e.args[0] if e.args else ""
            props = ((next((x for x in m.TOOLS if x["name"] == name), {}).get("inputSchema") or {})
                     .get("properties") or {})
            res = {"error": (f"Argument manquant ou mal nomme : {cle}" if cle in props
                             else f"Erreur interne de l'outil (cle absente : {cle})")}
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


BATTEMENT_S = float(os.getenv("GRIST_CODER_BATTEMENT_S", "15"))


async def _battre(ctx):
    """Un signe de vie sur le flux de la requete, toutes les BATTEMENT_S secondes.

    Un appel long (carte du wizard en attente de reponse, wait_for_chat) ne fait passer aucun octet :
    un proxy ou un ingress qui coupe les connexions muettes ferme alors le flux, et le client rend
    « MCP error -32000: Connection closed ». Le protocole 2026-07-28 a son propre ping (SDK) ; les
    clients plus anciens n'en ont pas. On envoie une progression si le client a fourni un jeton de
    progression (certains clients relancent alors leur delai d'attente), sinon un message de journal."""
    import warnings
    n = 0
    while True:
        await anyio.sleep(BATTEMENT_S)
        n += 1
        meta = ctx.meta or {}
        jeton = (meta.get("progress_token", meta.get("progressToken")) if isinstance(meta, dict)
                 else getattr(meta, "progress_token", None))
        try:
            if jeton is not None:
                await ctx.session.send_progress_notification(jeton, n, None, "en cours",
                                                             related_request_id=ctx.request_id)
            else:
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore")
                    await ctx.session.send_log_message(level="debug", data="en cours", logger="grist-coder",
                                                       related_request_id=ctx.request_id)
        except Exception:  # noqa: BLE001 — flux deja ferme : rien a garder en vie
            return


async def _avec_battement(ctx, appel, moderne):
    """Execute l'appel ; pour un client d'avant 2026-07-28, garde le flux en vie pendant qu'il dure."""
    if moderne or ctx.session is None or ctx.request_id is None:
        return await appel
    resultat = {}
    async with anyio.create_task_group() as tg:
        tg.start_soon(_battre, ctx)
        resultat["v"] = await appel
        tg.cancel_scope.cancel()
    return resultat["v"]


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
