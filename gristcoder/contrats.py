"""Contrat des champs du wizard — miroir Python de harness/wizard-contrat.js.

Un champ est un sous-ensemble de FormDef 1.0, une condition suit la grammaire
fermee de conditions.js. tests/test_wizard_contrat.py passe les memes cas dans
les deux implementations (Node + Python) : toute divergence casse le test.
"""
import re

# Miroir Python de harness/wizard-contrat.js, qui est la reference : un champ est
# un sous-ensemble de FormDef 1.0, les conditions suivent la grammaire fermee de
# conditions.js. tests/test_wizard_contrat.py passe les memes cas dans les deux
# implementations (Node + Python) : toute divergence casse le test.
# Pourquoi cote serveur aussi : une carte invalide est refusee AVANT d'etre
# affichee (l'agent recoit la faute), et une reponse est typee et controlee meme
# si le widget qui l'envoie est ancien ou bricole.
_WZ_WIDGETS = ["text", "textarea", "number", "integer", "checkbox", "date",
               "select", "radio", "multiselect", "email", "url"]
_WZ_ALIAS_WIDGETS = {"toggle": "checkbox", "bool": "checkbox", "boolean": "checkbox",
                     "ouinon": "checkbox", "int": "integer", "entier": "integer",
                     "decimal": "number", "nombre": "number", "choice": "select",
                     "liste": "multiselect", "choicelist": "multiselect"}
_WZ_WIDGET_DU_TYPE = {"Text": "text", "Numeric": "number", "Int": "integer", "Bool": "checkbox",
                      "Date": "date", "Choice": "select", "ChoiceList": "multiselect"}
_WZ_AVEC_OPTIONS = {"select", "radio", "multiselect"}
_WZ_OPERATEURS = ["==", "!=", ">", ">=", "<", "<=",
                  "contains", "in", "notIn", "truthy", "empty", "notEmpty"]
_WZ_COMPOSES = ["and", "or", "not"]
_WZ_ALIAS_OPERATEURS = {
    "=": "==", "===": "==", "eq": "==", "equals": "==",
    "<>": "!=", "!==": "!=", "ne": "!=", "neq": "!=",
    "gt": ">", "gte": ">=", "lt": "<", "lte": "<=",
    "includes": "contains", "not_in": "notIn", "notin": "notIn",
    "is_empty": "empty", "not_empty": "notEmpty", "notempty": "notEmpty"}
_WZ_RE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_WZ_RE_EMAIL = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
_WZ_RE_URL = re.compile(r"^https?://\S+$")


def _wz_vide(v) -> bool:
    return v is None or v == "" or (isinstance(v, list) and not v)


def _wz_txt(v) -> str:
    """String(v) facon JavaScript : True -> 'true', 3.0 -> '3'."""
    if v is True: return "true"
    if v is False: return "false"
    if v is None: return "null"
    if isinstance(v, float) and v.is_integer(): return str(int(v))
    return str(v)


def _wz_options(opts) -> list:
    if not isinstance(opts, list):
        return []
    out = []
    for o in opts:
        if isinstance(o, dict):
            i = o.get("id") if o.get("id") is not None else (
                o.get("value") if o.get("value") is not None else o.get("label"))
            out.append({"id": _wz_txt(i), "label": _wz_txt(o.get("label") if o.get("label") is not None else i)})
        else:
            out.append({"id": _wz_txt(o), "label": _wz_txt(o)})
    return out


def _wz_normaliser_champ(f) -> dict:
    f = f if isinstance(f, dict) else {}
    brut = f.get("widget") or f.get("type") or "text"
    w = _WZ_WIDGET_DU_TYPE.get(brut) or str(brut).lower()
    w = _WZ_ALIAS_WIDGETS.get(w, w)
    col = f.get("colId") if f.get("colId") is not None else f.get("id")
    c = {"colId": "" if col is None else _wz_txt(col),
         "label": _wz_txt(f["label"]) if f.get("label") is not None else (_wz_txt(f.get("colId") or f.get("id") or "")),
         "widget": w, "required": bool(f.get("required"))}
    opts = f.get("options")
    if isinstance(opts, dict):
        for k in ("min", "max", "step", "placeholder"):
            if opts.get(k) is not None and f.get(k) is None:
                c[k] = opts[k]
        opts = opts.get("choices") or opts.get("choix")
    if w in _WZ_AVEC_OPTIONS:
        c["options"] = _wz_options(opts or f.get("choices"))
    for k in ("placeholder", "min", "max", "step"):
        if f.get(k) is not None:
            c[k] = f[k]
    if f.get("description") is not None or f.get("hint") is not None:
        c["description"] = _wz_txt(f["description"] if f.get("description") is not None else f["hint"])
    if "default" in f:
        c["default"] = f["default"]
    if f.get("condition") is not None:
        c["condition"] = f["condition"]
    return c


def _wz_valider_condition(cond, chemin, ids, erreurs) -> None:
    if cond is None:
        return
    if not isinstance(cond, dict):
        erreurs.append(f"{chemin} : une condition est un objet {{ field, operator, value }} ou {{ op, rules }}.")
        return
    if "op" in cond or "rules" in cond:
        if cond.get("op") not in _WZ_COMPOSES:
            erreurs.append(f"{chemin}/op : « {_wz_txt(cond.get('op'))} » inconnu, ecrire and, or ou not.")
            return
        if not isinstance(cond.get("rules"), list):
            erreurs.append(f"{chemin}/rules : liste attendue.")
            return
        if cond["op"] == "not" and len(cond["rules"]) != 1:
            erreurs.append(f"{chemin} : not porte exactement une regle.")
        for i, r in enumerate(cond["rules"]):
            _wz_valider_condition(r, f"{chemin}/rules/{i}", ids, erreurs)
        return
    if cond.get("source") and cond.get("source") != "field":
        erreurs.append(f"{chemin}/source : seul « field » est disponible dans le wizard.")
    op = "==" if cond.get("operator") is None else cond.get("operator")
    if op not in _WZ_OPERATEURS:
        p = _WZ_ALIAS_OPERATEURS.get(_wz_txt(op).lower())
        erreurs.append(f"{chemin}/operator : « {_wz_txt(op)} » inconnu"
                       + (f", vouliez-vous dire « {p} » ?" if p else "")
                       + " Ecrire l'un de " + ", ".join(_WZ_OPERATEURS) + ".")
    cible = cond.get("field") if cond.get("field") is not None else cond.get("path")
    if not cible:
        erreurs.append(f"{chemin}/field : champ cible manquant.")
    elif _wz_txt(cible) not in ids:
        erreurs.append(f"{chemin}/field : « {_wz_txt(cible)} » n'est pas un champ de ce formulaire.")


def _wz_valider_champs(fields) -> dict:
    if not isinstance(fields, list) or not fields:
        return {"champs": [], "erreurs": ["fields : liste non vide attendue."]}
    champs = [_wz_normaliser_champ(f) for f in fields]
    erreurs, ids = [], []
    for i, c in enumerate(champs):
        ch = f"fields/{i}"
        if not c["colId"]:
            erreurs.append(f"{ch} : colId (ou id) manquant.")
        elif c["colId"] in ids:
            erreurs.append(f"{ch} : colId « {c['colId']} » en double.")
        ids.append(c["colId"])
        if c["widget"] not in _WZ_WIDGETS:
            erreurs.append(f"{ch}/widget : « {c['widget']} » inconnu, ecrire l'un de " + ", ".join(_WZ_WIDGETS) + ".")
        if c["widget"] in _WZ_AVEC_OPTIONS and not c.get("options"):
            erreurs.append(f"{ch}/options : {c['widget']} demande au moins une option.")
    for i, c in enumerate(champs):
        _wz_valider_condition(c.get("condition"), f"fields/{i}/condition", ids, erreurs)
    return {"champs": champs, "erreurs": erreurs}


def _wz_num(v):
    try:
        if isinstance(v, bool): return 1.0 if v else 0.0
        if v is None or v == "": return 0.0
        return float(str(v).strip().replace(",", ".")) if isinstance(v, str) else float(v)
    except (TypeError, ValueError):
        return float("nan")


def _wz_egal_lache(a, b) -> bool:
    """Egalite lache de JavaScript, sur les types que produit un formulaire."""
    if a is None or b is None:
        return a is None and b is None
    # Deux listes : comparaison par reference en JS, donc jamais egales ici.
    # Une liste face a une valeur : JS la convertit en chaine « a,b ».
    if isinstance(a, list) and isinstance(b, list):
        return False
    if isinstance(a, list): a = ",".join(_wz_txt(x) for x in a)
    if isinstance(b, list): b = ",".join(_wz_txt(x) for x in b)
    if isinstance(a, dict) or isinstance(b, dict):
        return False
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    na, nb = _wz_num(a), _wz_num(b)
    return na == nb


def _wz_comparer(a, op, b) -> bool:
    if op == "==": return _wz_egal_lache(a, b)
    if op == "!=": return not _wz_egal_lache(a, b)
    if op in (">", ">=", "<", "<="):
        na, nb = _wz_num(a), _wz_num(b)
        if na != na or nb != nb: return False
        return {">": na > nb, ">=": na >= nb, "<": na < nb, "<=": na <= nb}[op]
    if op == "contains":
        if isinstance(a, list): return b in a
        return a is not None and _wz_txt(b) in _wz_txt(a)
    if op in ("in", "notIn"):
        liste = b if isinstance(b, list) else [b]
        dedans = _wz_txt(a) in [_wz_txt(x) for x in liste]
        return dedans if op == "in" else not dedans
    if op == "truthy":
        return bool(a) or (isinstance(a, list))  # une liste vide est vraie en JS
    if op == "empty": return _wz_vide(a)
    if op == "notEmpty": return not _wz_vide(a)
    raise ValueError(f"operateur inconnu : {op}")


def _wz_evaluer(cond, values) -> bool:
    if not cond:
        return True
    if "op" in cond or "rules" in cond:
        r = cond.get("rules") or []
        if cond.get("op") == "not": return not _wz_evaluer(r[0], values)
        if not r: return True
        if cond.get("op") == "or": return any(_wz_evaluer(x, values) for x in r)
        return all(_wz_evaluer(x, values) for x in r)
    cible = cond.get("field") if cond.get("field") is not None else cond.get("path")
    if not cible:
        return True
    return _wz_comparer((values or {}).get(cible), cond.get("operator") or "==", cond.get("value"))


def _wz_typer(champs, brut) -> dict:
    """Valeurs lues dans le formulaire -> valeurs typees + fautes par champ."""
    brut = brut or {}
    values, erreurs = {}, {}
    for c in champs:
        if not _wz_evaluer(c.get("condition"), brut):
            continue
        col, w = c["colId"], c["widget"]
        v = brut.get(col)
        if w == "checkbox":
            values[col] = v is True or v in ("true", "on")
            continue
        if w == "multiselect":
            v = v if isinstance(v, list) else ([] if _wz_vide(v) else [v])
        elif isinstance(v, str):
            v = v.strip()
        if _wz_vide(v):
            if c.get("required"):
                erreurs[col] = "Champ requis."
            values[col] = [] if w == "multiselect" else None
            continue
        if w in ("number", "integer"):
            n = _wz_num(v) if not isinstance(v, bool) else float("nan")
            if n != n or n in (float("inf"), float("-inf")):
                erreurs[col] = "Nombre attendu."; continue
            if w == "integer" and not n.is_integer():
                erreurs[col] = "Nombre entier attendu."; continue
            if c.get("min") is not None and n < _wz_num(c["min"]):
                erreurs[col] = f"Minimum : {_wz_txt(c['min'])}."; continue
            if c.get("max") is not None and n > _wz_num(c["max"]):
                erreurs[col] = f"Maximum : {_wz_txt(c['max'])}."; continue
            values[col] = int(n) if n.is_integer() else n
            continue
        if w == "date" and not _WZ_RE_DATE.match(_wz_txt(v)):
            erreurs[col] = "Date attendue (AAAA-MM-JJ)."; continue
        if w == "email" and not _WZ_RE_EMAIL.match(_wz_txt(v)):
            erreurs[col] = "Adresse e-mail invalide."; continue
        if w == "url" and not _WZ_RE_URL.match(_wz_txt(v)):
            erreurs[col] = "URL http(s) attendue."; continue
        if w in _WZ_AVEC_OPTIONS:
            ids = [o["id"] for o in c.get("options") or []]
            liste = v if isinstance(v, list) else [v]
            inconnue = next((x for x in liste if _wz_txt(x) not in ids), None)
            if inconnue is not None:
                erreurs[col] = f"Option inconnue : {_wz_txt(inconnue)}."; continue
            values[col] = [_wz_txt(x) for x in liste] if isinstance(v, list) else _wz_txt(v)
            continue
        values[col] = _wz_txt(v)
    return {"values": values, "erreurs": erreurs}


