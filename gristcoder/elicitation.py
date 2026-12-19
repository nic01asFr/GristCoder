"""Une carte du wizard posee dans le client MCP (elicitation), en tours successifs.

Une elicitation est un formulaire PLAT : ni conditions, ni sections. Une carte qui
porte des champs conditionnels est donc posee en plusieurs tours : d'abord les
champs dont la visibilite est connue, puis ceux que les reponses ont rendus
visibles. Le resultat final a exactement la forme que produirait le widget, et il
est type par le meme contrat (gristcoder.contrats).

Ce module ne connait ni le transport ni le SDK : il calcule ce qu'il faut demander
et ce qu'il faut rendre. gristcoder.protocole s'occupe des allers-retours.
"""
from gristcoder.contrats import (
    _wz_evaluer, _wz_typer, _wz_valider_champs)

# Types de carte que l'on sait poser hors widget, et ce qu'ils deviennent.
ELICITABLES = ("form", "choice", "confirm", "input")


def champs_de_la_carte(step: dict):
    """Champs canoniques d'une carte interactive, ou None si elle exige le widget
    (apercu de code, import de donnees, plan...)."""
    t = step.get("type", "info")
    if t == "form" or (t not in ELICITABLES and step.get("fields")):
        if t not in ("form", "info"):
            return None
        controle = _wz_valider_champs(step.get("fields") or [])
        if controle["erreurs"]:
            return None
        return controle["champs"]
    if t == "choice":
        opts = [{"id": str(c.get("id", c.get("label"))), "label": str(c.get("label", c.get("id")))}
                if isinstance(c, dict) else {"id": str(c), "label": str(c)}
                for c in step.get("choices") or []]
        if not opts:
            return None
        return [{"colId": "selected", "label": step.get("title") or "Choix",
                 "widget": "multiselect" if step.get("multi") else "radio",
                 "required": True, "options": opts}]
    if t == "confirm":
        actions = step.get("actions") or [{"id": "ok", "label": "OK"}, {"id": "cancel", "label": "Annuler"}]
        return [{"colId": "action", "label": "Reponse", "widget": "radio", "required": True,
                 "options": [{"id": str(a.get("id")), "label": str(a.get("label", a.get("id")))}
                             for a in actions]}]
    if t == "input":
        return [{"colId": "text", "label": step.get("placeholder") or "Reponse",
                 "widget": "textarea", "required": True}]
    return None


def _references(cond) -> set:
    """Champs dont depend une condition."""
    if not isinstance(cond, dict):
        return set()
    if "op" in cond or "rules" in cond:
        out = set()
        for r in cond.get("rules") or []:
            out |= _references(r)
        return out
    cible = cond.get("field") if cond.get("field") is not None else cond.get("path")
    return {str(cible)} if cible else set()


def tour_suivant(champs: list, connus: dict) -> list:
    """Champs a poser maintenant : pas encore repondus, et dont la condition ne
    depend que de champs deja connus et s'evalue a vrai. Un champ dont la
    condition est fausse n'est jamais pose ; un champ qui depend d'un champ non
    encore repondu attend le tour suivant."""
    a_poser = []
    for c in champs:
        col = c["colId"]
        if col in connus:
            continue
        deps = _references(c.get("condition"))
        if deps - set(connus):
            continue
        if c.get("condition") and not _wz_evaluer(c["condition"], connus):
            continue
        a_poser.append(c)
    return a_poser


def _propriete(c: dict) -> dict:
    p = {"title": c.get("label") or c["colId"]}
    if c.get("description"):
        p["description"] = c["description"]
    w = c["widget"]
    if w in ("number", "integer"):
        p["type"] = w
        if c.get("min") is not None: p["minimum"] = c["min"]
        if c.get("max") is not None: p["maximum"] = c["max"]
    elif w == "checkbox":
        p["type"] = "boolean"
    elif w in ("select", "radio"):
        p["type"] = "string"
        p["oneOf"] = [{"const": o["id"], "title": o["label"]} for o in c.get("options") or []]
    elif w == "multiselect":
        p["type"] = "array"
        p["items"] = {"anyOf": [{"const": o["id"], "title": o["label"]} for o in c.get("options") or []]}
        if c.get("required"):
            p["minItems"] = 1
    else:
        p["type"] = "string"
        fmt = {"email": "email", "url": "uri", "date": "date"}.get(w)
        if fmt:
            p["format"] = fmt
        if c.get("required"):
            p["minLength"] = 1
    d = c.get("default")
    if d is not None and not isinstance(d, dict):
        p["default"] = d
    return p


def schema(champs: list) -> dict:
    """Schema plat d'elicitation (sous-ensemble autorise par la specification)."""
    return {"type": "object",
            "properties": {c["colId"]: _propriete(c) for c in champs},
            # Un booleen n'est jamais « requis » : Claude ne le traite pas pareil
            # partout ; une case non cochee vaut non.
            "required": [c["colId"] for c in champs if c.get("required") and c["widget"] != "checkbox"]}


def message(step: dict, tour: int) -> str:
    """Texte affiche au-dessus du formulaire (une ligne de paragraphe, en clair)."""
    parts = [step.get("title") or "Question"]
    if step.get("subtitle"):
        parts.append(step["subtitle"])
    if step.get("type") == "confirm" and step.get("content"):
        parts.append(str(step["content"]))
    if tour > 0:
        parts.append("(suite)")
    return " — ".join(p for p in parts if p)[:3900]


def integrer(champs_du_tour: list, connus: dict, contenu: dict) -> dict:
    """Ajoute les reponses d'un tour aux reponses connues. Un champ du tour laisse
    vide est note comme vide : il ne sera pas repose."""
    out = dict(connus)
    contenu = contenu or {}
    for c in champs_du_tour:
        col = c["colId"]
        if col in contenu:
            out[col] = contenu[col]
        elif c["widget"] == "checkbox":
            out[col] = False
        elif c["widget"] == "multiselect":
            out[col] = []
        else:
            out[col] = ""
    return out


def reponse_finale(step: dict, champs: list, connus: dict) -> dict:
    """Reponse au format du widget, typee par le contrat. Renvoie aussi les fautes
    eventuelles (une valeur qui contredit le contrat malgre le formulaire)."""
    typage = _wz_typer(champs, connus)
    t = step.get("type", "form")
    v = typage["values"]
    if t == "choice":
        valeurs = {"selected": v.get("selected")}
    elif t == "confirm":
        valeurs = {"action": v.get("action")}
    elif t == "input":
        valeurs = {"text": v.get("text")}
    else:
        t = "form"
        valeurs = v
    return {"step_id": step.get("id"), "type": t, "values": valeurs,
            "source": "elicitation", "erreurs": typage["erreurs"]}


__all__ = ["ELICITABLES", "champs_de_la_carte", "tour_suivant", "schema", "message",
           "integrer", "reponse_finale"]
