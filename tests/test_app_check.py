"""Le controle avant la fin (app_check) et les ecritures sures du pont.

Ces cas viennent d'une vraie construction : dates ecrites en jours (1970-01-01 dans Grist),
references enregistrees en texte depuis un <select>, fiche « liee a la selection » qui ne lisait
jamais la ligne choisie, textes en 12 px et couleurs en dur. L'agent les annoncait verifies.
"""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

import grist_coder as g

RACINE = Path(__file__).resolve().parent.parent


def test_le_controle_trouve_ce_que_la_construction_reelle_ratait():
    code = """<style>body{font-family:system-ui,sans-serif;background:var(--kit-fond,#f6f7fb)}
    .l{font-size:13px;color:#b26a00} th{font-size:12px;color:var(--kit-inexistante)}</style>
    <label>Titre</label><input id=t><script>new Date(j*86400000)</script>"""
    err, avert = g._controle_code("Ecran", code, lie=True)
    texte = " ".join(err)
    assert "12 px" in texte and "13 px" in texte
    assert "#b26a00" in texte
    assert "police" in texte
    assert "--kit-inexistante" in texte
    assert "86400000" in texte
    assert "onRecord" in texte
    assert not any("libellé" in a for a in avert)   # le socle les relie à l'affichage


def test_un_ecran_conforme_passe():
    code = """<style>body{font-family:var(--ff-texte)} .x{color:var(--kit-texte);border-radius:var(--rayon-moyen)}
    .y{font-size:16px}</style><label for=t>Titre</label><input id=t>
    <script>grist.onRecord(function(r){ grist.util.dateTexte(r.Date) })</script>"""
    err, avert = g._controle_code("Ecran", code, lie=True)
    assert err == [] and avert == []


def test_app_check_est_annonce_et_present():
    assert any(t["name"] == "app_check" for t in g.TOOLS)
    assert "app_check" in g.SERVER_INSTRUCTIONS


@pytest.mark.skipif(not shutil.which("node"), reason="Node requis")
def test_le_pont_convertit_selon_le_type_de_colonne():
    out = subprocess.run(["node", str(RACINE / "tests/js/pont_conversions.js"), str(RACINE / "widget.html")],
                         capture_output=True, text=True, timeout=30)
    lignes = [l for l in out.stdout.splitlines() if l.startswith("[[")]
    ajout, maj = json.loads(lignes[0]), json.loads(lignes[1])
    champs = ajout[0][3]
    assert champs["Batiment"] == [2]                 # '2' d'un <select> -> reference 2
    assert champs["DatePrevue"] == [1799971200]      # 'AAAA-MM-JJ' -> secondes, minuit UTC
    assert champs["Cout"] == [12.5]                  # '12,5' -> 12.5
    assert maj[0][2] == 3 and maj[0][3]["Batiment"] == 0   # id texte -> entier ; '' -> reference vide
    assert maj[0][3]["DatePrevue"] == 1799971200     # jours rattrapes
    assert "ressemble a des JOURS" in out.stderr
    assert "2027-01-15 15 janv. 2027 1799971200" in out.stdout


def test_l_adresse_d_un_serveur_de_travail_est_ramenee_a_l_adresse_publique(monkeypatch):
    monkeypatch.setattr(g, "_sites_grist_autorises", lambda: {"https://grist.numerique.gouv.fr"})
    assert g._site_verifie("https://grist.numerique.gouv.fr/dw/10-42-18-181/o/docs") == "https://grist.numerique.gouv.fr/o/docs"
    assert g._site_verifie("https://grist.numerique.gouv.fr/o/docs") == "https://grist.numerique.gouv.fr/o/docs"


def test_un_ajout_qui_revient_en_lecture_n_est_pas_compte_comme_fait(monkeypatch):
    import asyncio

    async def faux_post(ctx, chemin, corps):     # ce que rend une écriture redirigée en lecture
        return {"records": [{"id": i, "fields": {"Nom": "x"}} for i in (1, 2, 3, 4)]}
    monkeypatch.setattr(g, "grist_post", faux_post)
    with pytest.raises(RuntimeError, match="non confirmé"):
        asyncio.run(g._ecrire_donnees("uid:1", object(), "Batiments", [{"fields": {"Nom": "a"}}], mode="add"))

    async def vrai_post(ctx, chemin, corps):
        return {"records": [{"id": 5}]}
    monkeypatch.setattr(g, "grist_post", vrai_post)
    r = asyncio.run(g._ecrire_donnees("uid:1", object(), "Batiments", [{"fields": {"Nom": "a"}}], mode="add"))
    assert r["records"] == [{"id": 5}]


def test_une_ecriture_redirigee_reste_une_ecriture():
    import asyncio
    import httpx
    vus = []

    def gerer(req):
        vus.append((req.method, str(req.url), req.content))
        if req.url.path == "/defi":
            return httpx.Response(302, headers={"Location": "/apply"})
        return httpx.Response(200, json={"ok": True})

    async def essai():
        async with g._ClientGrist(transport=httpx.MockTransport(gerer), follow_redirects=True) as c:
            return await c.post("https://grist.test/defi", content=b'{"sql":"SELECT 1"}')
    r = asyncio.run(essai())
    assert r.status_code == 200
    assert vus[-1][0] == "POST" and vus[-1][2] == b'{"sql":"SELECT 1"}'


def test_la_fenetre_qui_se_ferme_a_tout_clic_est_signalee():
    mauvais = """<script>function m(){return `<div class="iv-overlay" data-close>
      <form class="iv-modal" id="iv-form"><input name="Titre"></form></div>`;}
      el.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>{modal=null;render();}));</script>"""
    err, _ = g._controle_code("Ecran", mauvais, lie=False)
    assert any("se ferme à tout clic" in e for e in err)
    bon = mauvais.replace("()=>{modal=null", "(e)=>{if(e.target!==b)return;modal=null")
    err, _ = g._controle_code("Ecran", bon, lie=False)
    assert not any("se ferme à tout clic" in e for e in err)


def test_les_pages_se_rangent_ecrans_d_abord(monkeypatch):
    import asyncio
    pages = [{"id": 1, "pagePos": 1, "indentation": 1, "vue": 1, "name": "Table1"},
             {"id": 2, "pagePos": 2, "indentation": 0, "vue": 2, "name": "Coder"},
             {"id": 3, "pagePos": 3, "indentation": 0, "vue": 3, "name": "Artefacts"},
             {"id": 4, "pagePos": 4, "indentation": 1, "vue": 4, "name": "Données — Batiments"},
             {"id": 5, "pagePos": 5, "indentation": 0, "vue": 5, "name": "Interventions"},
             {"id": 6, "pagePos": 6, "indentation": 0, "vue": 6, "name": "Tableau de bord"}]
    secs = [{"parentId": 2, "parentKey": "custom"}, {"parentId": 5, "parentKey": "custom"},
            {"parentId": 6, "parentKey": "custom"}, {"parentId": 4, "parentKey": "record"}]
    ecrit = []

    async def faux_post(ctx, chemin, corps):
        q = corps["sql"]
        return {"records": [{"fields": r} for r in (pages if "_grist_Pages" in q else secs)]}

    async def faux_apply(ctx, actions):
        ecrit.extend(actions)
    monkeypatch.setattr(g, "grist_post", faux_post)
    monkeypatch.setattr(g, "_grist_apply_post", faux_apply)
    r = asyncio.run(g._ranger_pages(object()))
    assert r["ordre"] == ["Tableau de bord", "Interventions", "Table1", "Données — Batiments", "Coder", "Artefacts"]
    assert all(a[3]["indentation"] == 0 for a in ecrit)


def test_l_essai_peut_donner_une_ligne_a_une_fiche():
    outil = next(t for t in g.TOOLS if t["name"] == "app_essai")
    ligne = outil["inputSchema"]["properties"]["ligne"]
    assert ligne["required"] == ["table", "id"]
    assert "ligne" in Path("harness/agent-loop.js").read_text(encoding="utf-8").split("ESSAIE CE QUE TU CONSTRUIS")[1][:900]


def test_la_lecture_garde_ses_parametres_avec_le_jeton(monkeypatch):
    import asyncio
    vus = {}

    class Faux:
        async def __aenter__(self): return self
        async def __aexit__(self, *a): return False
        async def get(self, url, headers=None, params=None):
            vus["params"] = params
            class R:
                status_code = 200
                def json(self): return {"records": []}
            return R()
    monkeypatch.setattr(g, "_grist_client", lambda: Faux())
    monkeypatch.setattr(g, "_base", lambda ctx: "https://x")
    monkeypatch.setattr(g, "_gh", lambda ctx: {})
    monkeypatch.setattr(g, "_aq", lambda ctx: {"auth": "t"})
    monkeypatch.setattr(g, "_leve_si_erreur", lambda r: None)
    asyncio.run(g.grist_get(object(), "tables/T/records", params={"filter": '{"id":[2]}'}))
    assert vus["params"] == {"auth": "t", "filter": '{"id":[2]}'}


@pytest.mark.skipif(not shutil.which("node"), reason="node requis")
def test_la_conversation_survit_au_redemarrage_et_au_stockage_plein():
    sortie = subprocess.run(["node", "tests/js/memoire_sauvegarde.js"], capture_output=True, text=True, check=True).stdout
    assert "sauvé 62 messages" in sortie
    assert "pendant le semis, gardé: 62" in sortie and "après semis: 62" in sortie
    assert "stockage presque plein: 40 dernier encore" in sortie


def test_un_jeton_perime_du_meme_document_est_remplace(monkeypatch):
    import asyncio
    jeton = g._portee_session.set("gc-courant")
    try:
        class Ctx:
            token = "gc-courant"; current_art_nom = None; grist_key = ""
            def touch(self): pass
        monkeypatch.setattr(g.registry, "resolve", lambda uid, t: None if t == "gc-ancien" else Ctx())
        args = {"token": "gc-ancien", "etapes": []}
        r = asyncio.run(g.call_tool("uid:1", None, "app_essai", args))
        assert "limite a son propre document" not in str(r)
        args = {"token": "gc-autre-doc", "etapes": []}
        r = asyncio.run(g.call_tool("uid:1", None, "app_essai", args))
        assert "limite a son propre document" in r["error"]
    finally:
        g._portee_session.reset(jeton)


def test_un_essai_reussi_survit_au_redemarrage(tmp_path, monkeypatch):
    monkeypatch.setattr(g, "_ESSAIS_FICHIER", tmp_path / "essais.json")
    g._essai_noter("docA", "EcranX")
    assert "EcranX" in g._essais_lire("docA") and g._essais_lire("docB") == {}


def test_l_apparence_se_regle_dans_coder_et_suit_l_ecran():
    w = Path("widget.html").read_text(encoding="utf-8")
    assert 'id="apBtn"' not in w and ".ap-btn" not in w          # aucun bouton dans une page d'app en service
    assert "'UpdateRecord', 'Artefacts', art.id, { Reglages:" in w  # réglages gardés avec l'écran
    assert "{id:'Reglages'," in w and '"id": "Reglages"' in Path("grist_coder.py").read_text(encoding="utf-8")


def test_un_bouton_repete_ne_se_devine_pas():
    w = Path("widget.html").read_text(encoding="utf-8")
    assert "préciser dans:" in w and "function dansBloc" in w
    outil = next(t for t in g.TOOLS if t["name"] == "app_essai")
    assert "dans" in outil["inputSchema"]["properties"]["etapes"]["items"]["properties"]
    assert "sur la ligne" in Path("harness/agent-loop.js").read_text(encoding="utf-8")


def test_le_pont_connait_grist_on():
    w = Path("widget.html").read_text(encoding="utf-8")
    assert "\"on:function(ev,cb){var o=window.__gristOn" in w and "grist-bridge-event" in w


def test_la_page_d_app_ne_garde_pas_la_rangee_de_la_barre():
    assert "_fenL.style.gridTemplateRows = '0 minmax(0,1fr)'" in Path("widget.html").read_text(encoding="utf-8")


def test_les_comptes_d_outils_ecrits_suivent_le_code():
    import re
    n = len(g.TOOLS)
    assert re.search(rf"= {n}\n", g.__doc__ or ""), "en-tête de grist_coder.py"
    assert f"MCP tool definitions ({n} tools)" in Path("CLAUDE.md").read_text(encoding="utf-8")
    archi = Path("ARCHITECTURE.md").read_text(encoding="utf-8")
    assert f"{n} tools" in archi and f"{len(g.STATIC_RESOURCES) + len(g.RESOURCE_TEMPLATES)} resources" in archi
