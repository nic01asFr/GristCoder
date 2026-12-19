/*
 * wizard-contrat.js — contrat UNIQUE des champs de formulaire du wizard.
 *
 * Un champ est un sous-ensemble de FormDef 1.0 (Widgets-Grist, published/schemas) :
 *   { colId, label, widget, required, options, condition, description }
 * L'ancienne forme du wizard reste acceptee et se traduit a l'entree :
 *   id -> colId, type (nom de widget) -> widget, hint -> description,
 *   toggle -> checkbox.
 * Les conditions suivent la grammaire FERMEE de conditions.js (FormConditions) :
 *   regle   { field, operator, value }      (source 'field' seulement ici)
 *   compose { op: 'and' | 'or' | 'not', rules: [...] }   (not : une seule regle)
 * Un operateur inconnu est une faute, jamais « vrai ».
 *
 * Le serveur (grist_coder.py, _wz_*) applique les memes regles ; un test passe
 * les memes cas dans les deux implementations (tests/test_wizard_contrat.py).
 * Toute modification ici doit s'y refleter, sinon ce test casse.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WizardContrat = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var WIDGETS = ['text', 'textarea', 'number', 'integer', 'checkbox', 'date',
                 'select', 'radio', 'multiselect', 'email', 'url'];
  var ALIAS_WIDGETS = { toggle: 'checkbox', bool: 'checkbox', boolean: 'checkbox',
                        ouinon: 'checkbox', int: 'integer', entier: 'integer',
                        decimal: 'number', nombre: 'number', choice: 'select',
                        liste: 'multiselect', choicelist: 'multiselect' };
  // Type Grist (FormDef `type`) -> widget par defaut quand `widget` est absent.
  var WIDGET_DU_TYPE = { Text: 'text', Numeric: 'number', Int: 'integer', Bool: 'checkbox',
                         Date: 'date', Choice: 'select', ChoiceList: 'multiselect' };
  var AVEC_OPTIONS = { select: 1, radio: 1, multiselect: 1 };

  var OPERATEURS = ['==', '!=', '>', '>=', '<', '<=',
                    'contains', 'in', 'notIn', 'truthy', 'empty', 'notEmpty'];
  var COMPOSES = ['and', 'or', 'not'];
  var ALIAS_OPERATEURS = {
    '=': '==', '===': '==', 'eq': '==', 'equals': '==',
    '<>': '!=', '!==': '!=', 'ne': '!=', 'neq': '!=',
    'gt': '>', 'gte': '>=', 'lt': '<', 'lte': '<=',
    'includes': 'contains', 'not_in': 'notIn', 'notin': 'notIn',
    'is_empty': 'empty', 'not_empty': 'notEmpty', 'notempty': 'notEmpty'
  };

  function estVide(v) {
    return v === undefined || v === null || v === '' ||
      (Array.isArray(v) && v.length === 0);
  }

  // ── Normalisation d'un champ ────────────────────────────────────────────
  function normaliserOptions(opts) {
    if (!Array.isArray(opts)) return [];
    return opts.map(function (o) {
      if (o && typeof o === 'object') {
        var id = o.id != null ? o.id : (o.value != null ? o.value : o.label);
        return { id: String(id), label: String(o.label != null ? o.label : id) };
      }
      return { id: String(o), label: String(o) };
    });
  }

  function normaliserChamp(f) {
    f = f || {};
    var brut = f.widget || f.type || 'text';
    var w = WIDGET_DU_TYPE[brut] || String(brut).toLowerCase();
    if (ALIAS_WIDGETS[w]) w = ALIAS_WIDGETS[w];
    var c = {
      colId: String(f.colId != null ? f.colId : (f.id != null ? f.id : '')),
      label: String(f.label != null ? f.label : (f.colId || f.id || '')),
      widget: w,
      required: !!f.required
    };
    var opts = f.options;
    // FormDef range les reglages dans `options` (objet) et les choix dans options.choices.
    if (opts && !Array.isArray(opts) && typeof opts === 'object') {
      ['min', 'max', 'step', 'placeholder'].forEach(function (k) {
        if (opts[k] != null && f[k] == null) c[k] = opts[k];
      });
      opts = opts.choices || opts.choix;
    }
    if (AVEC_OPTIONS[w]) c.options = normaliserOptions(opts || f.choices);
    ['placeholder', 'min', 'max', 'step'].forEach(function (k) {
      if (f[k] != null) c[k] = f[k];
    });
    if (f.description != null || f.hint != null) c.description = String(f.description != null ? f.description : f.hint);
    if (f['default'] !== undefined) c['default'] = f['default'];
    if (f.condition != null) c.condition = f.condition;
    return c;
  }

  // ── Validation ──────────────────────────────────────────────────────────
  function validerCondition(cond, chemin, ids, erreurs) {
    if (cond == null) return;
    if (typeof cond !== 'object' || Array.isArray(cond)) {
      erreurs.push(chemin + ' : une condition est un objet { field, operator, value } ou { op, rules }.');
      return;
    }
    if ('op' in cond || 'rules' in cond) {
      if (COMPOSES.indexOf(cond.op) === -1) {
        erreurs.push(chemin + '/op : « ' + cond.op + ' » inconnu, ecrire and, or ou not.');
        return;
      }
      if (!Array.isArray(cond.rules)) {
        erreurs.push(chemin + '/rules : liste attendue.');
        return;
      }
      if (cond.op === 'not' && cond.rules.length !== 1) {
        erreurs.push(chemin + ' : not porte exactement une regle.');
      }
      cond.rules.forEach(function (r, i) { validerCondition(r, chemin + '/rules/' + i, ids, erreurs); });
      return;
    }
    if (cond.source && cond.source !== 'field') {
      erreurs.push(chemin + '/source : seul « field » est disponible dans le wizard.');
    }
    var op = cond.operator == null ? '==' : cond.operator;
    if (OPERATEURS.indexOf(op) === -1) {
      var p = ALIAS_OPERATEURS[String(op).toLowerCase()];
      erreurs.push(chemin + '/operator : « ' + op + ' » inconnu' + (p ? ', vouliez-vous dire « ' + p + ' » ?' : '') +
        ' Ecrire l\'un de ' + OPERATEURS.join(', ') + '.');
    }
    var cible = cond.field != null ? cond.field : cond.path;
    if (!cible) erreurs.push(chemin + '/field : champ cible manquant.');
    else if (ids.indexOf(String(cible)) === -1) erreurs.push(chemin + '/field : « ' + cible + ' » n\'est pas un champ de ce formulaire.');
  }

  // Renvoie { champs, erreurs } ; champs est la forme canonique a rendre.
  function validerChamps(fields) {
    var erreurs = [];
    if (!Array.isArray(fields) || !fields.length) {
      return { champs: [], erreurs: ['fields : liste non vide attendue.'] };
    }
    var champs = fields.map(normaliserChamp);
    var ids = [];
    champs.forEach(function (c, i) {
      var ch = 'fields/' + i;
      if (!c.colId) erreurs.push(ch + ' : colId (ou id) manquant.');
      else if (ids.indexOf(c.colId) !== -1) erreurs.push(ch + ' : colId « ' + c.colId + ' » en double.');
      ids.push(c.colId);
      if (WIDGETS.indexOf(c.widget) === -1) {
        erreurs.push(ch + '/widget : « ' + c.widget + ' » inconnu, ecrire l\'un de ' + WIDGETS.join(', ') + '.');
      }
      if (AVEC_OPTIONS[c.widget] && !(c.options && c.options.length)) {
        erreurs.push(ch + '/options : ' + c.widget + ' demande au moins une option.');
      }
    });
    champs.forEach(function (c, i) {
      validerCondition(c.condition, 'fields/' + i + '/condition', ids, erreurs);
    });
    return { champs: champs, erreurs: erreurs };
  }

  // ── Evaluation des conditions (memes semantiques que conditions.js) ────
  function parmi(v, liste) {
    var s = String(v);
    for (var i = 0; i < liste.length; i++) if (String(liste[i]) === s) return true;
    return false;
  }
  function comparer(a, op, b) {
    switch (op) {
      case '==': return a == b; // eslint-disable-line eqeqeq
      case '!=': return a != b; // eslint-disable-line eqeqeq
      case '>': return Number(a) > Number(b);
      case '>=': return Number(a) >= Number(b);
      case '<': return Number(a) < Number(b);
      case '<=': return Number(a) <= Number(b);
      case 'contains':
        if (Array.isArray(a)) return a.indexOf(b) !== -1;
        return a != null && String(a).indexOf(String(b)) !== -1;
      case 'in': return parmi(a, Array.isArray(b) ? b : [b]);
      case 'notIn': return !parmi(a, Array.isArray(b) ? b : [b]);
      case 'truthy': return !!a;
      case 'empty': return estVide(a);
      case 'notEmpty': return !estVide(a);
    }
    throw new Error('operateur inconnu : ' + op);
  }
  function evaluer(cond, values) {
    if (cond == null || !Object.keys(cond).length) return true;
    if ('op' in cond || 'rules' in cond) {
      var r = cond.rules || [];
      if (cond.op === 'not') return !evaluer(r[0], values);
      if (!r.length) return true;
      if (cond.op === 'or') { for (var i = 0; i < r.length; i++) if (evaluer(r[i], values)) return true; return false; }
      for (var j = 0; j < r.length; j++) if (!evaluer(r[j], values)) return false;
      return true;
    }
    var cible = cond.field != null ? cond.field : cond.path;
    if (!cible) return true;
    return comparer((values || {})[cible], cond.operator || '==', cond.value);
  }

  // ── Typage des reponses ─────────────────────────────────────────────────
  // brut : valeurs telles que lues dans le DOM (chaines, booleens, listes).
  // Renvoie { values, erreurs } — erreurs est un objet { colId: message }.
  // Un champ masque par sa condition n'est ni requis ni rendu.
  var RE_DATE = /^\d{4}-\d{2}-\d{2}$/;
  var RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  function typer(champs, brut) {
    brut = brut || {};
    var values = {}, erreurs = {};
    // Visibilite evaluee sur les valeurs brutes, comme a l'ecran.
    champs.forEach(function (c) {
      if (!evaluer(c.condition, brut)) return;
      var v = brut[c.colId];
      if (c.widget === 'checkbox') { values[c.colId] = v === true || v === 'true' || v === 'on'; return; }
      if (c.widget === 'multiselect') {
        v = Array.isArray(v) ? v : (estVide(v) ? [] : [v]);
      } else if (typeof v === 'string') {
        v = v.trim();
      }
      if (estVide(v)) {
        if (c.required) erreurs[c.colId] = 'Champ requis.';
        values[c.colId] = c.widget === 'multiselect' ? [] : null;
        return;
      }
      if (c.widget === 'number' || c.widget === 'integer') {
        var n = Number(String(v).replace(',', '.'));
        if (!isFinite(n)) { erreurs[c.colId] = 'Nombre attendu.'; return; }
        if (c.widget === 'integer' && Math.floor(n) !== n) { erreurs[c.colId] = 'Nombre entier attendu.'; return; }
        if (c.min != null && n < Number(c.min)) { erreurs[c.colId] = 'Minimum : ' + c.min + '.'; return; }
        if (c.max != null && n > Number(c.max)) { erreurs[c.colId] = 'Maximum : ' + c.max + '.'; return; }
        values[c.colId] = n;
        return;
      }
      if (c.widget === 'date' && !RE_DATE.test(String(v))) { erreurs[c.colId] = 'Date attendue (AAAA-MM-JJ).'; return; }
      if (c.widget === 'email' && !RE_EMAIL.test(String(v))) { erreurs[c.colId] = 'Adresse e-mail invalide.'; return; }
      if (c.widget === 'url' && !/^https?:\/\/\S+$/.test(String(v))) { erreurs[c.colId] = 'URL http(s) attendue.'; return; }
      if (AVEC_OPTIONS[c.widget]) {
        var ids = (c.options || []).map(function (o) { return o.id; });
        var liste = Array.isArray(v) ? v : [v];
        for (var i = 0; i < liste.length; i++) {
          if (ids.indexOf(String(liste[i])) === -1) { erreurs[c.colId] = 'Option inconnue : ' + liste[i] + '.'; return; }
        }
        values[c.colId] = Array.isArray(v) ? liste.map(String) : String(v);
        return;
      }
      values[c.colId] = String(v);
    });
    return { values: values, erreurs: erreurs };
  }

  return {
    version: '1.0',
    WIDGETS: WIDGETS, ALIAS_WIDGETS: ALIAS_WIDGETS, OPERATEURS: OPERATEURS, COMPOSES: COMPOSES,
    normaliserChamp: normaliserChamp, validerChamps: validerChamps,
    evaluer: evaluer, typer: typer, estVide: estVide
  };
}));
