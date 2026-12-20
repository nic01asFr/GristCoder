/*
 * harness/agent-memory.js — HarnessMemory
 *
 * ROLE : etat de conversation + plan + snapshot doc, compaction.
 *
 * Store neutre au pilote et a l'adaptateur LLM. Aucune dependance : ni reseau,
 * ni DOM, ni framework. Les messages sont au format NEUTRE :
 *     { role, content }                      (system / user / assistant texte)
 *     { role:'assistant', toolCalls:[...] }  (tour assistant porteur de tool_calls)
 *     { role:'tool', toolResults:[...] }     (resultats d'outils, un tour groupe)
 * L'adaptateur (llm-client.js) convertit ce format neutre vers OpenAI/Anthropic.
 *
 * Fabrique un store PAR DOCUMENT : HarnessMemory.create(docKey).
 *
 * NE FAIT JAMAIS D'APPEL RESEAU. La compaction recoit une summarizeFn (fournie
 * par agent-loop) qui, elle, fera l'appel LLM. Si summarizeFn echoue, on degrade
 * proprement (on saute la compaction) sans casser le tour courant.
 */
(function (global) {
  'use strict';

  // ---- Constantes de reglage -------------------------------------------------
  var CHARS_PER_TOKEN = 4;          // heuristique grossiere ~4 char/token
  var DEFAULT_TOKEN_THRESHOLD = 12000;
  var KEEP_RECENT_TURNS = 6;        // nb de messages recents preserves a la compaction
  var LS_PREFIX = 'gcHarnessConv:';
  var LS_MAX_CHARS = 200000;        // troncature de la persistance localStorage

  // ---- Helpers securises -----------------------------------------------------

  function safeStringify(v) {
    if (v == null) return '';
    if (typeof v === 'string') return v;
    try {
      return JSON.stringify(v);
    } catch (e) {
      try { return String(v); } catch (e2) { return ''; }
    }
  }

  function hasLocalStorage() {
    try {
      return typeof global.localStorage !== 'undefined' && global.localStorage !== null;
    } catch (e) {
      return false;
    }
  }

  // Estimation du poids d'un message en "tokens" (heuristique char/token).
  function messageChars(msg) {
    if (!msg || typeof msg !== 'object') return 0;
    var n = 0;
    if (typeof msg.role === 'string') n += msg.role.length;
    if (msg.content != null) n += safeStringify(msg.content).length;
    if (msg.toolCalls != null) n += safeStringify(msg.toolCalls).length;
    if (msg.toolResults != null) n += safeStringify(msg.toolResults).length;
    // petit overhead structurel par message
    return n + 8;
  }

  function isSystem(msg) {
    return msg && msg.role === 'system';
  }

  // ---- Fabrique de store -----------------------------------------------------

  function create(docKey) {
    var key = (docKey == null || docKey === '') ? '_default' : String(docKey);
    var lsKey = LS_PREFIX + key;

    var state = {
      messages: [],       // format neutre
      plan: null,         // dernier plan connu (objet libre)
      docSnapshot: null,  // snapshot schema Grist courant (objet libre)
      tokenThreshold: DEFAULT_TOKEN_THRESHOLD
    };

    // -- Persistance legere (best-effort) --------------------------------------

    // Ce qu'on garde d'une conversation entre deux visites : les tours (pas les consignes ni le schema, resemes
    // a chaque demarrage), et les resultats d'outils ecourtes. Avant, tout etait garde puis rogne par le debut :
    // les gros resultats (ecran ecrit, capture) faisaient sortir en premier... la demande de la personne.
    var LS_MAX_OUTIL = 1500;
    function pourStockage(msgs) {
      return msgs.filter(function (m) { return !isSystem(m); }).map(function (m) {
        if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > LS_MAX_OUTIL) {
          var c = {}; for (var k in m) if (Object.prototype.hasOwnProperty.call(m, k)) c[k] = m[k];
          c.content = m.content.slice(0, LS_MAX_OUTIL) + ' …[ecourte a la sauvegarde]';
          return c;
        }
        // Les arguments d'un appel peuvent porter un ecran entier (canvas_write) : un seul tour suffisait a
        // depasser la limite, et plus rien n'etait sauve. L'agent relit l'ecran s'il en a besoin.
        if (m.role === 'assistant' && Array.isArray(m.toolCalls) && safeStringify(m.toolCalls).length > LS_MAX_OUTIL) {
          var a = {}; for (var j in m) if (Object.prototype.hasOwnProperty.call(m, j)) a[j] = m[j];
          a.toolCalls = m.toolCalls.map(function (tc) {
            var args = tc && tc.args, court = {};
            if (args && typeof args === 'object') {
              for (var n in args) if (Object.prototype.hasOwnProperty.call(args, n)) {
                var v = args[n], t = typeof v === 'string' ? v : safeStringify(v);
                court[n] = t.length > LS_MAX_OUTIL ? (typeof v === 'string' ? v.slice(0, 300) + ' …[ecourte a la sauvegarde]' : '[ecourte a la sauvegarde]') : v;
              }
            } else court = args;
            var o = {}; for (var q in tc) if (Object.prototype.hasOwnProperty.call(tc, q)) o[q] = tc[q];
            o.args = court; return o;
          });
          return a;
        }
        return m;
      });
    }

    var suspendu = false;
    function suspendre(oui) { suspendu = !!oui; if (!suspendu) persist(); return store; }
    function persist() {
      if (suspendu || !hasLocalStorage()) return;
      try {
        var payload = { v: 2, docKey: key, messages: pourStockage(state.messages), plan: state.plan };
        var s = safeStringify(payload);
        if (s.length > LS_MAX_CHARS) {
          s = safeStringify(trimForStorage(payload));
          if (s.length > LS_MAX_CHARS) return;
        }
        try { global.localStorage.setItem(lsKey, s); }
        catch (e1) {
          // Stockage plein (autres documents) : on garde au moins la fin de la conversation.
          var moitie = { v: 2, docKey: key, messages: pourStockage(state.messages).slice(-40), plan: state.plan };
          global.localStorage.setItem(lsKey, safeStringify(moitie));
        }
      } catch (e) {
        // storage indispo -> ignorer
      }
    }

    // Trop gros quand meme : on retire d'abord les plus vieux resultats d'outils (l'agent sait relire le
    // document), puis seulement les plus vieux messages.
    function trimForStorage(payload) {
      var msgs = payload.messages.slice();
      function taille() { return safeStringify({ messages: msgs }).length; }
      while (taille() > LS_MAX_CHARS) {
        var idx = -1;
        for (var i = 0; i < msgs.length; i++) { if (msgs[i].role === 'tool') { idx = i; break; } }
        if (idx === -1) break;
        msgs.splice(idx, 1);
      }
      while (taille() > LS_MAX_CHARS && msgs.length > 1) msgs.splice(0, 1);
      return { v: payload.v, docKey: payload.docKey, messages: msgs, plan: payload.plan };
    }

    function restore() {
      if (!hasLocalStorage()) return;
      try {
        var raw = global.localStorage.getItem(lsKey);
        if (!raw) return;
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.messages)) {
          state.messages = parsed.messages;
          state.plan = (typeof parsed.plan !== 'undefined') ? parsed.plan : null;
          state.docSnapshot = (typeof parsed.docSnapshot !== 'undefined') ? parsed.docSnapshot : null;
        }
      } catch (e) {
        // JSON corrompu -> repartir vide
      }
    }

    // -- API publique du store -------------------------------------------------

    function add(msg) {
      if (!msg || typeof msg !== 'object' || typeof msg.role !== 'string') {
        return store; // ignorer les messages malformes
      }
      // Copie superficielle defensive pour ne conserver que les champs connus.
      var m = { role: msg.role };
      if (typeof msg.content !== 'undefined') m.content = msg.content;
      if (typeof msg.toolCalls !== 'undefined') m.toolCalls = msg.toolCalls;
      if (typeof msg.toolResults !== 'undefined') m.toolResults = msg.toolResults;
      // preserver d'eventuels champs additionnels utiles (ex: name, tool_call_id)
      for (var k in msg) {
        if (Object.prototype.hasOwnProperty.call(msg, k) &&
            k !== 'role' && k !== 'content' && k !== 'toolCalls' && k !== 'toolResults') {
          m[k] = msg[k];
        }
      }
      state.messages.push(m);
      persist();
      return store;
    }

    function all() {
      return state.messages.slice();
    }

    function setPlan(p) {
      state.plan = (typeof p === 'undefined') ? null : p;
      persist();
      return store;
    }

    function getPlan() {
      return state.plan;
    }

    function setDoc(s) {
      state.docSnapshot = (typeof s === 'undefined') ? null : s;
      persist();
      return store;
    }

    function getDoc() {
      return state.docSnapshot;
    }

    // reset({garder:true}) : on repart d'un etat vide en memoire SANS effacer la copie sauvegardee. Le
    // demarrage s'en sert pour resemer consignes et schema : effacer la copie ici la perdait des qu'une
    // sauvegarde suivante echouait, et le rechargement suivant ne retrouvait plus rien.
    function reset(opts) {
      state.messages = [];
      state.plan = null;
      state.docSnapshot = null;
      if (opts && opts.garder) return store;
      if (hasLocalStorage()) {
        try { global.localStorage.removeItem(lsKey); } catch (e) { /* ignore */ }
      }
      return store;
    }

    function setThreshold(n) {
      var v = Number(n);
      if (isFinite(v) && v > 0) state.tokenThreshold = v;
      return store;
    }

    function estimateTokens() {
      var chars = 0;
      for (var i = 0; i < state.messages.length; i++) {
        chars += messageChars(state.messages[i]);
      }
      // Le plan courant compte aussi (il est reinjecte dans le contexte).
      if (state.plan != null) chars += safeStringify(state.plan).length;
      return Math.ceil(chars / CHARS_PER_TOKEN);
    }

    /*
     * compactIfNeeded(summarizeFn) -> Promise<boolean>
     *
     * Si estimateTokens() depasse le seuil, remplace les plus vieux tours par un
     * unique message system 'resume' produit via summarizeFn, tout en conservant :
     *   - TOUS les messages system existants (dont le system prompt),
     *   - les KEEP_RECENT_TURNS derniers messages,
     *   - le plan courant (state.plan reste intact, il n'est jamais compacte).
     *
     * summarizeFn(messagesNeutres) -> Promise<string> | string : un appel LLM
     * court FOURNI par agent-loop. HarnessMemory ne fait aucun reseau lui-meme.
     *
     * Robustesse : tout echec de summarizeFn (ou absence) => on saute la
     * compaction et on renvoie false, sans jeter (degrader != casser le tour).
     */
    function compactIfNeeded(summarizeFn) {
      var below = estimateTokens() <= state.tokenThreshold;
      if (below) return Promise.resolve(false);
      if (typeof summarizeFn !== 'function') return Promise.resolve(false);

      // Separer system (toujours conserves, en tete) du reste.
      var systems = [];
      var conversational = [];
      for (var i = 0; i < state.messages.length; i++) {
        if (isSystem(state.messages[i])) systems.push(state.messages[i]);
        else conversational.push(state.messages[i]);
      }

      // Rien a compacter si trop peu de tours conversationnels.
      if (conversational.length <= KEEP_RECENT_TURNS + 1) {
        return Promise.resolve(false);
      }

      var recent = conversational.slice(conversational.length - KEEP_RECENT_TURNS);
      var toSummarize = conversational.slice(0, conversational.length - KEEP_RECENT_TURNS);

      var result;
      try {
        result = summarizeFn(toSummarize.slice());
      } catch (e) {
        return Promise.resolve(false); // echec synchrone -> pas de compaction
      }

      return Promise.resolve(result).then(function (summaryText) {
        var text = safeStringify(summaryText).trim();
        if (!text) return false; // resume vide -> ne pas degrader la memoire

        var summaryMsg = {
          role: 'system',
          content: '[Resume des tours precedents]\n' + text,
          _compacted: true
        };

        // Reconstruire : system d'origine + message resume + tours recents.
        state.messages = systems.concat([summaryMsg], recent);
        persist();
        return true;
      }, function () {
        return false; // rejet de summarizeFn -> saut de compaction
      });
    }

    // Objet store expose.
    var store = {
      docKey: key,
      get messages() { return state.messages; }, // ref vive ; utiliser all() pour une copie
      get plan() { return state.plan; },
      get docSnapshot() { return state.docSnapshot; },
      add: add,
      all: all,
      setPlan: setPlan,
      getPlan: getPlan,
      setDoc: setDoc,
      getDoc: getDoc,
      reset: reset,
      suspendre: suspendre,
      setThreshold: setThreshold,
      estimateTokens: estimateTokens,
      compactIfNeeded: compactIfNeeded
    };

    // Charger une eventuelle conversation persistee pour ce doc.
    restore();

    return store;
  }

  var HarnessMemory = {
    create: create,
    // Constantes exposees pour introspection / tests.
    CHARS_PER_TOKEN: CHARS_PER_TOKEN,
    DEFAULT_TOKEN_THRESHOLD: DEFAULT_TOKEN_THRESHOLD,
    KEEP_RECENT_TURNS: KEEP_RECENT_TURNS
  };

  global.HarnessMemory = HarnessMemory;

})(typeof window !== 'undefined' ? window : this);
