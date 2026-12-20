/*
 * harness/config-panel.js — window.HarnessConfig
 * ------------------------------------------------------------------
 * ROLE : configuration LLM (localStorage) + panneau UI + bouton "Lancer".
 *
 * Le harness fait vivre un agent LLM DANS le navigateur (widget.html).
 * Ce module ne fait AUCUN appel LLM : il gere uniquement la config
 * (provider / base / modele / cle / max_tokens) persistee dans
 * localStorage sous la cle 'gcHarnessLLM', injecte un bouton robot dans
 * #navbar, et cable le bouton "Lancer" -> HarnessAgent.start(cfg).
 *
 * CONTRAT PROXY (grist_coder.py /llm-proxy/{path}) : le navigateur POST
 * sur BASE+'/llm-proxy/<path>' avec 'X-LLM-Base: <base>' et
 * 'Authorization: Bearer <cle>'. Le proxy ne relaie QUE Authorization
 * (pas anthropic-version / x-api-key) et exige que l'hote de X-LLM-Base
 * figure dans LLM_PROXY_ALLOWED_HOSTS (sinon 403). Consequence :
 * seule une API OpenAI-compatible a auth Bearer (Albert / etalab) est
 * pleinement fonctionnelle. Le preset Anthropic est donc marque
 * EXPERIMENTAL et affiche un avertissement (il 401/400 tant que le core
 * ne relaie pas anthropic-version).
 *
 * SECURITE : la cle LLM n'est JAMAIS en dur, elle est saisie par
 * l'utilisateur, jamais loggee (console) et est scrubbee des messages
 * d'erreur affiches. Elle reste stockee en clair dans localStorage
 * (acceptable pour un outil local, lisible par tout script de l'origine).
 *
 * Vanilla JS autonome. Aucune dependance de build. Expose window.HarnessConfig.
 */
(function () {
  'use strict';

  var LS_KEY = 'gcHarnessLLM';

  // Ce que le pod sait deja (GET /llm-config) : base, modele, et surtout s il
  // dispose lui-meme d une cle. Tant que ce n etait pas demande, chaque poste
  // devait ressaisir une cle qui finissait dans le localStorage du navigateur.
  var SERVEUR = { base: '', modele: '', cle_serveur: false, charge: false };

  function _origine() {
    return (typeof window !== 'undefined' && window.BASE)
      || (typeof window !== 'undefined' && window.location && window.location.origin)
      || '';
  }

  function chargerServeur() {
    if (SERVEUR.charge) return Promise.resolve(SERVEUR);
    var h = {};
    if (typeof window !== 'undefined' && window.__APP_TOKEN__) {
      h['X-App-Token'] = window.__APP_TOKEN__;
    }
    return fetch(_origine() + '/llm-config', { headers: h })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        SERVEUR.charge = true;
        if (d) {
          SERVEUR.base = d.base || '';
          SERVEUR.modele = d.modele || '';
          SERVEUR.cle_serveur = !!d.cle_serveur;
        }
        return SERVEUR;
      })
      .catch(function () { SERVEUR.charge = true; return SERVEUR; });
  }

  var DEFAULTS = {
    provider: 'openai',   // 'openai' (Albert / etalab) | 'anthropic' (experimental)
    baseUrl: '',          // hote+prefixe passe en X-LLM-Base (sans le path adaptateur)
    model: '',
    apiKey: '',
    maxTokens: 4096,
    temperature: 0.25     // bas par defaut : le tool-calling gagne en determinisme
  };

  // Presets. Seul 'openai' (Albert) est pleinement fonctionnel via le proxy.
  var PRESETS = {
    albert: {
      label: 'Albert (Etalab)',
      provider: 'openai',
      baseUrl: 'https://albert.api.etalab.gouv.fr',
      model: 'albert-large',
      maxTokens: 4096,
      experimental: false,
      note: ''
    },
    sspcloud: {
      label: 'SSPCloud',
      provider: 'openai',
      baseUrl: 'https://llm.lab.sspcloud.fr/api',
      model: '',
      maxTokens: 4096,
      experimental: false,
      note: 'API OpenAI-compatible (Bearer). Renseigner le MODELE (voir la plateforme '
          + 'SSPCloud, ex. via /api/v1/models) et votre token SSPCloud dans CLE LLM.'
    },
    anthropic: {
      label: 'Anthropic (experimental)',
      provider: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
      maxTokens: 4096,
      experimental: true,
      note: 'Le proxy ne relaie que Authorization (pas anthropic-version). '
          + 'Cible probablement 401/400 tant que le core n\'ajoute pas le relais. '
          + 'Preferer un endpoint OpenAI-compatible (Albert / SSPCloud).'
    }
  };

  // ---- helpers ------------------------------------------------------

  function _cloneDefaults() {
    return {
      provider: DEFAULTS.provider,
      baseUrl: DEFAULTS.baseUrl,
      model: DEFAULTS.model,
      apiKey: DEFAULTS.apiKey,
      maxTokens: DEFAULTS.maxTokens
    };
  }

  // Scrub la cle LLM d'une chaine (sécurité : jamais afficher/logger la clé)
  function _scrub(text, key) {
    var s = String(text == null ? '' : text);
    if (key && key.length >= 6) {
      // remplace toute occurrence litterale de la cle
      var esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      try { s = s.replace(new RegExp(esc, 'g'), '***'); } catch (e) { /* noop */ }
    }
    // scrub generique des tokens type "Bearer xxxx"
    s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/g, 'Bearer ***');
    return s;
  }

  function _isHttpUrl(u) {
    if (!u) return false;
    try {
      var url = new URL(u);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (e) { return false; }
  }

  // ---- persistence --------------------------------------------------

  function get() {
    var cfg = _cloneDefaults();
    try {
      var raw = window.localStorage.getItem(LS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.provider === 'openai' || parsed.provider === 'anthropic') cfg.provider = parsed.provider;
          if (typeof parsed.baseUrl === 'string') cfg.baseUrl = parsed.baseUrl.trim();
          if (typeof parsed.model === 'string') cfg.model = parsed.model.trim();
          if (typeof parsed.apiKey === 'string') cfg.apiKey = parsed.apiKey;
          var mt = parseInt(parsed.maxTokens, 10);
          if (isFinite(mt) && mt > 0) cfg.maxTokens = mt;
          if (parsed.temperature != null) {
            var tp = parseFloat(parsed.temperature);
            if (isFinite(tp) && tp >= 0 && tp <= 2) cfg.temperature = tp;
          }
        }
      }
    } catch (e) {
      // localStorage corrompu / indisponible -> defaults, ne pas crasher
    }
    // Ce que l utilisateur n a pas saisi, le pod le sait souvent : base et modele
    // sont deja dans son environnement. Les redemander n apportait rien.
    if (!cfg.baseUrl && SERVEUR.base) cfg.baseUrl = SERVEUR.base;
    if (!cfg.model && SERVEUR.modele) cfg.model = SERVEUR.modele;
    return cfg;
  }

  function set(cfg) {
    var cur = get();
    var next = {
      provider: (cfg && (cfg.provider === 'openai' || cfg.provider === 'anthropic')) ? cfg.provider : cur.provider,
      baseUrl: (cfg && typeof cfg.baseUrl === 'string') ? cfg.baseUrl.trim() : cur.baseUrl,
      model: (cfg && typeof cfg.model === 'string') ? cfg.model.trim() : cur.model,
      apiKey: (cfg && typeof cfg.apiKey === 'string') ? cfg.apiKey : cur.apiKey,
      maxTokens: cur.maxTokens,
      temperature: cur.temperature
    };
    if (cfg && cfg.maxTokens != null) {
      var mt = parseInt(cfg.maxTokens, 10);
      if (isFinite(mt) && mt > 0) next.maxTokens = mt;
    }
    if (cfg && cfg.temperature != null) {
      var tp = parseFloat(cfg.temperature);
      if (isFinite(tp) && tp >= 0 && tp <= 2) next.temperature = tp;
    }
    try {
      window.localStorage.setItem(LS_KEY, JSON.stringify(next));
    } catch (e) {
      // quota / mode prive : on retourne quand meme la config en memoire
    }
    return next;
  }

  function validate(cfg) {
    cfg = cfg || {};
    if (cfg.provider !== 'openai' && cfg.provider !== 'anthropic') {
      return { ok: false, field: 'provider', error: 'Provider invalide (openai | anthropic).' };
    }
    if (!_isHttpUrl(cfg.baseUrl)) {
      return { ok: false, field: 'baseUrl', error: 'Base URL invalide : attendu une URL http(s), ex. https://albert.api.etalab.gouv.fr' };
    }
    if (!cfg.model || !String(cfg.model).trim()) {
      return { ok: false, field: 'model', error: 'Modele requis.' };
    }
    // Cle exigee seulement si le pod n en a pas. Quand il en a une, la laisser
    // vide est le bon choix : elle reste cote serveur au lieu de dormir dans le
    // localStorage de chaque navigateur.
    if ((!cfg.apiKey || !String(cfg.apiKey).trim()) && !SERVEUR.cle_serveur) {
      return { ok: false, field: 'apiKey',
               error: 'Il faut une clé pour ce fournisseur : ce serveur n\'en fournit pas. Colle la tienne ci-dessus.' };
    }
    var mt = parseInt(cfg.maxTokens, 10);
    if (!isFinite(mt) || mt <= 0) {
      return { ok: false, field: 'maxTokens', error: 'max_tokens doit etre un entier positif.' };
    }
    return { ok: true };
  }

  // ---- UI -----------------------------------------------------------

  var _injected = false;

  // Couleurs et tailles du design system (variables --kit-* posées par /theme/maison.css, via celles du widget).
  var STYLE = [
    '#hcLLMBtn{display:flex;align-items:center;justify-content:center;',
    '  width:var(--gc-cible,32px);height:var(--gc-cible,32px);border-radius:var(--rayon-moyen,3px);border:1px solid var(--border);',
    '  background:var(--bg);color:var(--text2);cursor:pointer;transition:all .15s;flex-shrink:0}',
    '#hcLLMBtn:hover{background:var(--bg3);color:var(--text)}',
    '#hcLLMBtn.on{background:var(--gc-action);color:var(--gc-action-texte);border-color:var(--gc-action)}',
    '#hcPanel{position:fixed;top:64px;right:12px;z-index:9999;width:360px;max-width:calc(100vw - 24px);max-height:calc(100vh - 76px);overflow:auto;box-sizing:border-box;',
    '  background:var(--bg);border:1px solid var(--border);border-radius:var(--rayon-grand,4px);',
    '  box-shadow:0 8px 30px var(--kit-ombre,rgba(15,23,42,.18));padding:14px;font-size:14px;',
    '  color:var(--text);font-family:inherit}',
    '#hcPanel[hidden]{display:none}',
    '#hcPanel h4{margin:0;font-size:18px;font-weight:700;color:var(--text);font-family:var(--ff-titre,inherit);flex:1}',
    '.hc-tete{display:flex;align-items:center;gap:8px;margin-bottom:4px}',
    '.hc-x{min-width:36px;min-height:36px;border:0;background:none;color:var(--text2);font-size:22px;cursor:pointer;border-radius:var(--rayon-moyen,3px)}',
    '.hc-x:hover{background:var(--bg3);color:var(--text)}',
    '.hc-aide{margin:0 0 12px;color:var(--text2);line-height:1.45}',
    '.hc-avance{margin-top:12px;border-top:1px solid var(--border);padding-top:8px}',
    '.hc-avance summary{cursor:pointer;font-weight:700;min-height:36px;display:flex;align-items:center;gap:6px;color:var(--text);list-style:none}',
    '.hc-avance summary::-webkit-details-marker{display:none}',
    '.hc-avance summary::before{content:"▸";transition:transform .15s}',
    '.hc-avance[open] summary::before{transform:rotate(90deg)}',
    '#hcPanel label{display:block;font-size:14px;font-weight:700;color:var(--text2);margin:10px 0 4px}',
    '#hcPanel input,#hcPanel select{width:100%;box-sizing:border-box;min-height:36px;padding:6px 8px;',
    '  border:1.5px solid var(--kit-bord-champ,var(--border));border-radius:var(--rayon-petit,2px);background:var(--bg);',
    '  color:var(--text);font-size:14px;font-family:inherit}',
    '#hcPanel input:focus-visible,#hcPanel select:focus-visible{outline:2px solid var(--kit-focus,var(--accent));outline-offset:1px}',
    '.hc-presets{display:flex;gap:6px;margin-bottom:8px}',
    '.hc-preset{flex:1;min-height:36px;padding:5px 6px;border:1px solid var(--border);border-radius:var(--rayon-moyen,3px);',
    '  background:var(--bg);color:var(--text2);font-size:14px;font-weight:700;cursor:pointer}',
    '.hc-preset:hover{background:var(--bg3);color:var(--text)}',
    '.hc-preset.active{background:var(--gc-accent-fond);border-color:var(--accent);color:var(--accent)}',
    '.hc-actions{display:flex;gap:8px;margin-top:12px}',
    '.hc-actions button{flex:1;min-height:40px;padding:7px;border-radius:var(--rayon-moyen,3px);border:1px solid transparent;',
    '  font-size:14px;font-weight:700;cursor:pointer;font-family:inherit}',
    '#hcSave{background:var(--bg);border-color:var(--kit-bord-champ,var(--border));color:var(--text)}',
    '#hcSave:hover{background:var(--bg3)}',
    '#hcLaunch{background:var(--gc-action);color:var(--gc-action-texte)}',
    '#hcLaunch:hover{background:var(--gc-action-survol)}',
    '#hcLaunch:disabled{opacity:.55;cursor:not-allowed}',
    '.hc-msg{margin-top:10px;padding:7px 9px;border-radius:var(--rayon-moyen,3px);font-size:14px;line-height:1.4;',
    '  white-space:pre-wrap;word-break:break-word;border-left:4px solid}',
    '.hc-msg[hidden]{display:none}',
    '.hc-msg.err{background:var(--kit-alerte-fond);color:var(--kit-alerte)}',
    '.hc-msg.warn{background:var(--kit-attention-fond);color:var(--kit-attention)}',
    '.hc-msg.ok{background:var(--kit-ok-fond);color:var(--kit-ok)}'
  ].join('');

  var BOT_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
    + 'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    + '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/>'
    + '<path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>';

  function _ensureStyle() {
    if (document.getElementById('hcConfigStyles')) return;
    var st = document.createElement('style');
    st.id = 'hcConfigStyles';
    st.textContent = STYLE;
    document.head.appendChild(st);
  }

  function _panelHTML() {
    return ''
      + '<div class="hc-tete"><h4 id="hcTitre">Agent intégré</h4>'
      + '<button type="button" id="hcFermer" class="hc-x" aria-label="Fermer les réglages">×</button></div>'
      + '<p class="hc-aide">L\'agent tourne dans ce widget, avec le modèle de ton choix.</p>'
      + '<div class="hc-presets" role="group" aria-label="Fournisseur">'
      + '  <button type="button" class="hc-preset" data-preset="albert">Albert</button>'
      + '  <button type="button" class="hc-preset" data-preset="sspcloud">SSPCloud</button>'
      + '  <button type="button" class="hc-preset" data-preset="anthropic">Anthropic</button>'
      + '</div>'
      + '<label for="hcModel">Modèle</label>'
      + '<input id="hcModel" type="text" placeholder="albert-large" autocomplete="off" spellcheck="false">'
      + '<label for="hcKey">Clé du fournisseur</label>'
      + '<input id="hcKey" type="password" placeholder="jamais enregistrée dans les journaux" autocomplete="off" spellcheck="false">'
      + '<details class="hc-avance"><summary>Réglages avancés</summary>'
      + '<label for="hcProvider">Protocole</label>'
      + '<select id="hcProvider">'
      + '  <option value="openai">compatible OpenAI (Albert, SSPCloud)</option>'
      + '  <option value="anthropic">Anthropic (expérimental)</option>'
      + '</select>'
      + '<label for="hcBase">Adresse de l\'API</label>'
      + '<input id="hcBase" type="text" placeholder="https://albert.api.etalab.gouv.fr" autocomplete="off" spellcheck="false">'
      + '<label for="hcMaxTokens">Longueur maximale d\'une réponse (jetons)</label>'
      + '<input id="hcMaxTokens" type="number" min="1" step="1" placeholder="4096">'
      + '<label for="hcTemp">Température (bas = plus fiable avec les outils)</label>'
      + '<input id="hcTemp" type="number" min="0" max="2" step="0.05" placeholder="0.25">'
      + '</details>'
      + '<div id="hcMsg" class="hc-msg" role="alert" hidden></div>'
      + '<div class="hc-actions">'
      + '  <button type="button" id="hcSave">Enregistrer</button>'
      + '  <button type="button" id="hcStop" hidden>Arrêter l\'agent</button>'
      + '  <button type="button" id="hcLaunch">Lancer l\'agent</button>'
      + '</div>';
  }

  function _q(id) { return document.getElementById(id); }

  function _readForm() {
    return {
      provider: _q('hcProvider') ? _q('hcProvider').value : DEFAULTS.provider,
      baseUrl: _q('hcBase') ? _q('hcBase').value.trim() : '',
      model: _q('hcModel') ? _q('hcModel').value.trim() : '',
      apiKey: _q('hcKey') ? _q('hcKey').value : '',
      maxTokens: _q('hcMaxTokens') ? parseInt(_q('hcMaxTokens').value, 10) : DEFAULTS.maxTokens,
      temperature: _q('hcTemp') && _q('hcTemp').value !== '' ? parseFloat(_q('hcTemp').value) : DEFAULTS.temperature
    };
  }

  function _fillForm(cfg) {
    if (_q('hcProvider')) _q('hcProvider').value = cfg.provider || 'openai';
    if (_q('hcBase')) _q('hcBase').value = cfg.baseUrl || '';
    if (_q('hcModel')) _q('hcModel').value = cfg.model || '';
    if (_q('hcKey')) _q('hcKey').value = cfg.apiKey || '';
    if (_q('hcMaxTokens')) _q('hcMaxTokens').value = cfg.maxTokens || DEFAULTS.maxTokens;
    if (_q('hcTemp')) _q('hcTemp').value = (cfg.temperature != null ? cfg.temperature : DEFAULTS.temperature);
    _syncPresetHighlight();
    _syncProviderWarning();
  }

  function _msg(kind, text) {
    var el = _q('hcMsg');
    if (!el) return;
    if (!text) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.className = 'hc-msg ' + kind;
    el.textContent = text;
  }

  function _syncPresetHighlight() {
    var base = _q('hcBase') ? _q('hcBase').value.trim() : '';
    var prov = _q('hcProvider') ? _q('hcProvider').value : '';
    var btns = document.querySelectorAll('.hc-preset');
    for (var i = 0; i < btns.length; i++) {
      var p = PRESETS[btns[i].getAttribute('data-preset')];
      var active = p && p.baseUrl === base && p.provider === prov;
      btns[i].classList.toggle('active', !!active);
    }
  }

  // Avertit si provider anthropic (mort a travers le proxy actuel)
  function _syncProviderWarning() {
    var prov = _q('hcProvider') ? _q('hcProvider').value : '';
    if (prov === 'anthropic') {
      _msg('warn', PRESETS.anthropic.note);
    } else {
      var el = _q('hcMsg');
      // n'efface que si le message courant est l'avertissement anthropic
      if (el && !el.hidden && el.classList.contains('warn')) _msg(null, '');
    }
  }

  function applyPreset(name) {
    var p = PRESETS[name];
    if (!p) return null;
    var cur = get();
    var cfg = {
      provider: p.provider,
      baseUrl: p.baseUrl,
      model: p.model,
      apiKey: cur.apiKey,          // on ne remplace jamais la cle par un preset
      maxTokens: p.maxTokens
    };
    _fillForm(cfg);
    return cfg;
  }

  // Etat des boutons Lancer / Arreter selon que l agent tourne ou non.
  function _refletAgent() {
    var lch = _q('hcLaunch');
    var stp = _q('hcStop');
    var actif = !!(window.HarnessAgent
                   && typeof window.HarnessAgent.isStarted === 'function'
                   && window.HarnessAgent.isStarted());
    if (lch) lch.hidden = actif;
    if (stp) stp.hidden = !actif;
  }

  function stopAgent() {
    _noterActif(false);
    if (window.HarnessAgent && typeof window.HarnessAgent.stop === 'function') {
      try { window.HarnessAgent.stop(); } catch (e) { showError(e); }
    }
    if (window.HarnessRender && typeof window.HarnessRender.setDriver === 'function') {
      window.HarnessRender.setDriver('sse');   // le rendu repasse au pilote serveur
    }
    _refletAgent();
    if (typeof window._refletNote === 'function') window._refletNote();
    _msg('ok', 'Agent arrete. Le rendu repasse au pilote serveur (SSE).');
  }

  function _refletServeur() {
    var k = _q('hcKey');
    if (!k) return;
    k.placeholder = SERVEUR.cle_serveur
      ? 'Fournie par le serveur — laisser vide'
      : 'Colle ta clé (le serveur n\'en fournit pas)';
  }

  function openPanel() {
    _ensureStyle();
    var panel = _q('hcPanel');
    if (!panel) return;
    _fillForm(get());
    // Le panneau s ouvre tout de suite ; ce que le pod sait arrive juste apres et
    // vient completer les champs restes vides.
    chargerServeur().then(function () { _fillForm(get()); _refletServeur(); });
    _refletAgent();
    panel.hidden = false;
    var btn = _q('hcLLMBtn');
    if (btn) btn.classList.add('on');
    var prem = _q('hcModel');
    if (prem) setTimeout(function () { prem.focus(); }, 0);
  }

  function closePanel() {
    var panel = _q('hcPanel');
    if (panel) panel.hidden = true;
    var btn = _q('hcLLMBtn');
    if (btn) btn.classList.remove('on');
  }

  function togglePanel() {
    var panel = _q('hcPanel');
    if (!panel || panel.hidden) openPanel();
    else closePanel();
  }

  function _saveFromForm() {
    var cfg = _readForm();
    var v = validate(cfg);
    if (!v.ok) { _msg('err', v.error); return null; }
    var saved = set(cfg);
    _msg('ok', 'Configuration enregistree.');
    _syncPresetHighlight();
    return saved;
  }

  // Traduit une erreur (status ou message) en texte lisible + scrub cle.
  // Public : appelable par agent-loop/llm-client quand un appel LLM echoue.
  function showError(err) {
    var status = 0;
    var raw = '';
    if (err && typeof err === 'object') {
      status = err.status || err.code || 0;
      raw = err.message || err.error || err.detail || '';
      if (!raw) { try { raw = JSON.stringify(err); } catch (e) { raw = String(err); } }
    } else {
      raw = String(err == null ? '' : err);
      var m = raw.match(/\b(40[013]|4\d\d|5\d\d)\b/);
      if (m) status = parseInt(m[1], 10);
    }
    var key = get().apiKey;
    raw = _scrub(raw, key);

    var text;
    if (status === 403) {
      text = 'Erreur 403 — hote LLM non autorise par le proxy.\n'
           + 'L\'hote de la Base API doit figurer dans LLM_PROXY_ALLOWED_HOSTS cote serveur. '
           + '(config serveur, non geree par le harness)';
    } else if (status === 401) {
      text = 'Erreur 401 — cle LLM refusee. Verifie la cle saisie.';
    } else if (status === 400) {
      text = 'Erreur 400 — requete refusee par l\'API LLM.\n'
           + (get().provider === 'anthropic'
              ? 'Le proxy ne relaie pas anthropic-version : provider anthropic non fonctionnel en l\'etat.'
              : raw);
    } else if (status >= 500) {
      text = 'Erreur ' + status + ' — panne cote proxy/LLM. Reessaie.';
    } else {
      text = raw || 'Erreur inconnue lors de l\'appel LLM.';
    }
    // s'assure que le panneau est visible pour montrer l'erreur
    var panel = _q('hcPanel');
    if (panel && panel.hidden) openPanel();
    _msg('err', text);
    return text;
  }

  // La cle du « dernier pilote » : l'agent integre etait actif sur ce document, on le relance au retour.
  function _cleActif() { return 'gcHarnessActif:' + (window._gcDocId || '_'); }
  function _noterActif(oui) {
    try { if (oui) localStorage.setItem(_cleActif(), '1'); else localStorage.removeItem(_cleActif()); } catch (e) {}
  }
  function etaitActif() { try { return localStorage.getItem(_cleActif()) === '1'; } catch (e) { return false; } }

  // launch(opts) -> Promise<boolean> : demarre l'agent integre avec la configuration enregistree (ou celle
  // du pod). S'il manque quelque chose, ouvre les reglages avec le message (sauf opts.silencieux) et rend false.
  function launch(opts) {
    opts = opts || {};
    // Sans session (widget pas encore inscrit aupres du serveur), l'agent n'a ni outils ni document.
    if (!window._token) {
      if (typeof window._refletNote === 'function') window._refletNote();
      return Promise.resolve(false);
    }
    var cfg = _saveFromForm();
    if (!cfg) {
      var pn = _q('hcPanel');
      if (!opts.silencieux && pn && pn.hidden) { openPanel(); _saveFromForm(); }
      return Promise.resolve(false);
    }
    if (!window.HarnessAgent || typeof window.HarnessAgent.start !== 'function') {
      _msg('err', 'Agent integre indisponible (module agent-loop.js non charge).');
      return Promise.resolve(false);
    }
    if (window.HarnessAgent.isStarted && window.HarnessAgent.isStarted()) return Promise.resolve(true);
    var btn = _q('hcLaunch');
    if (btn) btn.disabled = true;
    try {
      if (window.HarnessRender && typeof window.HarnessRender.setDriver === 'function') {
        window.HarnessRender.setDriver('local');
      }
      var ret = Promise.resolve(window.HarnessAgent.start(cfg));
      _refletAgent();
      closePanel();
      if (!opts.silencieux && typeof window.ouvrirAgent === 'function') window.ouvrirAgent(true);
      return ret.then(function () {
        _noterActif(true);
        _refletAgent();
        if (typeof window._refletPilote === 'function') window._refletPilote();
        return true;
      }).catch(function (e) {
        if (window.HarnessRender && window.HarnessRender.setDriver) window.HarnessRender.setDriver('sse');
        if (!opts.silencieux) showError(e);
        return false;
      }).finally(function () { if (btn) btn.disabled = false; });
    } catch (e) {
      if (btn) btn.disabled = false;
      if (!opts.silencieux) showError(e);
      return Promise.resolve(false);
    }
  }
  // demarrer() : ce que la saisie appelle quand personne ne pilote. La config du pod arrive peut-etre
  // encore : on l'attend avant de juger qu'il manque la cle.
  function demarrer(opts) {
    return chargerServeur().catch(function () {}).then(function () {
      _fillForm(get()); _refletServeur();
      return launch(opts);
    });
  }

  function _wire(panel) {
    var save = _q('hcSave');
    var lch = _q('hcLaunch');
    if (save) save.addEventListener('click', function () { _saveFromForm(); });
    if (lch) lch.addEventListener('click', function () { launch(); });

    // HarnessAgent.stop() existait mais rien ne l appelait : un agent lance ne
    // pouvait plus etre interrompu autrement qu en rechargeant la page.
    var stp = _q('hcStop');
    if (stp) stp.addEventListener('click', function () { stopAgent(); });
    var frm = _q('hcFermer');
    if (frm) frm.addEventListener('click', function () { closePanel(); });

    var presets = panel.querySelectorAll('.hc-preset');
    for (var i = 0; i < presets.length; i++) {
      (function (b) {
        b.addEventListener('click', function () { applyPreset(b.getAttribute('data-preset')); });
      })(presets[i]);
    }

    var prov = _q('hcProvider');
    if (prov) prov.addEventListener('change', function () { _syncPresetHighlight(); _syncProviderWarning(); });
    var base = _q('hcBase');
    if (base) base.addEventListener('input', function () { _syncPresetHighlight(); });

    // Fermeture au clic hors panneau
    document.addEventListener('mousedown', function (ev) {
      var p = _q('hcPanel');
      if (!p || p.hidden) return;
      var btn = _q('hcLLMBtn');
      if (p.contains(ev.target)) return;
      if (btn && btn.contains(ev.target)) return;
      if (ev.target.closest && ev.target.closest('.gc-menu')) return;
      closePanel();
    });
    // Fermeture a Echap
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') closePanel();
    });
  }

  function injectUI() {
    if (_injected) return;
    var navbar = document.getElementById('navbar');
    if (!navbar) return;   // pas encore de DOM : reessaye plus tard
    _injected = true;
    _ensureStyle();

    var btn = document.createElement('button');
    // Le widget a un menu « Plus d'actions » qui ouvre ces réglages : pas de bouton à part.
    var parMenu = !!document.getElementById('menuBtn');
    btn.id = 'hcLLMBtn';
    btn.type = 'button';
    btn.title = 'Agent LLM (config + lancer)';
    btn.innerHTML = BOT_SVG;
    btn.addEventListener('click', function (e) { e.stopPropagation(); togglePanel(); });

    var toggle = document.getElementById('panelToggle');
    if (parMenu) { /* rien : le menu du widget ouvre le panneau */ }
    else if (toggle && toggle.parentNode === navbar) navbar.insertBefore(btn, toggle);
    else navbar.appendChild(btn);

    var panel = document.createElement('div');
    panel.id = 'hcPanel';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-labelledby', 'hcTitre');
    panel.innerHTML = _panelHTML();
    document.body.appendChild(panel);

    _wire(panel);
    _fillForm(get());
  }

  function _autoInject() {
    injectUI();
    // Interroger le pod des le depart : le bouton « Lancer » doit pouvoir marcher
    // sans passer par le panneau quand la configuration vient deja du serveur.
    chargerServeur().then(_refletServeur);
    // Si #navbar n'existait pas encore, retente brievement (widget async).
    if (!_injected) {
      var tries = 0;
      var iv = setInterval(function () {
        tries++;
        injectUI();
        if (_injected || tries > 40) clearInterval(iv);  // ~10s max
      }, 250);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _autoInject);
  } else {
    _autoInject();
  }

  // ---- API publique -------------------------------------------------
  window.HarnessConfig = {
    LS_KEY: LS_KEY,
    DEFAULTS: DEFAULTS,
    presets: PRESETS,
    get: get,
    set: set,
    validate: validate,
    serveur: SERVEUR,
    chargerServeur: chargerServeur,
    applyPreset: applyPreset,
    injectUI: injectUI,
    openPanel: openPanel,
    closePanel: closePanel,
    togglePanel: togglePanel,
    launch: launch,
    demarrer: demarrer,
    etaitActif: etaitActif,
    stopAgent: stopAgent,
    showError: showError
  };
})();
