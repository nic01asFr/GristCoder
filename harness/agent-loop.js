// harness/agent-loop.js — window.HarnessAgent
// ---------------------------------------------------------------------------
// ROLE : boucle d'agent LLM cote navigateur.
//   - installe le pilote local (HarnessRender.setDriver('local'))
//   - charge les outils MCP (HarnessTools.load)
//   - seed le system prompt "construire une app Grist" + schema Grist courant
//   - orchestre les tours : user -> LLM -> tool-calls -> resultats -> LLM ...
//   - garde-fous : budget d'iterations, timeout par appel LLM (< 120s proxy),
//     etat 'busy' anti-concurrence, scrub de la cle LLM dans les erreurs.
//
// DEPENDANCES (autres modules du harness, memes namespaces window.*) :
//   HarnessRender  : setDriver(mode), say(text)                      [render-bridge.js]
//   HarnessTools   : load(), definitions()->[{name,description,inputSchema}], execute(name,args)  [mcp-tools.js]
//   HarnessMemory  : create()->mem ; mem.add(msg), mem.messages()->[],
//                    mem.setSystem(text), mem.setDoc(schema), mem.compactIfNeeded(summarizeFn)  [agent-memory.js]
//   HarnessLLM     : complete({provider, baseUrl, model, apiKey, maxTokens, system, messages, tools, signal})
//                    -> {text, toolCalls:[{id,name,args}], assistantMessage, stopReason}   [llm-client.js]
//                    ATTEND des messages NATIFS (openai/anthropic) ; c'est _toNative()
//                    ci-dessous qui convertit la memoire neutre -> natif au moment de l'appel.
//   HarnessConfig  : source de la cfg {provider, baseUrl, model, apiKey, maxTokens}  [config-panel.js]
//
// CONTRAT MEMOIRE (neutre) — l'agent n'ecrit que des messages normalises ;
// _toNative() traduit vers openai / anthropic juste avant l'appel LLM :
//   {role:'system',    content}
//   {role:'user',      content}
//   {role:'assistant', content, toolCalls:[{id,name,args}]}   // toolCalls optionnel
//   {role:'tool',      toolCallId, name, content}             // resultat d'un outil (string)
//
// CONTRAT DE BOUCLE (voir aussi review LOOP-CLOSURE) : le message ASSISTANT
// porteur des tool_calls est appende AVANT les tool_results, sinon l'API rejette
// (400) des le 2e tour.
// ---------------------------------------------------------------------------
(function () {
  'use strict';

  // ── Constantes / garde-fous ──────────────────────────────────────────────
  // Budget d'iterations "productives" (un tour d'outils = >=1 outil non ask_user).
  // Volontairement large : un build d'app enchaine plusieurs grist_/canvas_ calls.
  var MAX_ITERATIONS = 32;
  // Plafond dur sur le nombre total d'appels LLM d'un userTurn (borne les boucles
  // ask_user qui, elles, ne consomment pas MAX_ITERATIONS).
  var HARD_CAP = MAX_ITERATIONS * 4;
  // Timeout par appel LLM. STRICTEMENT < 120s (httpx timeout du proxy core) pour
  // que l'abort client precede le drop serveur.
  var TIMEOUT_MS = 115000;

  // ── Etat interne ─────────────────────────────────────────────────────────
  var _cfg = null;
  var _mem = null;
  var _tools = [];
  var _busy = false;
  var _started = false;
  var _stopped = false;
  var _activeController = null; // AbortController de l'appel LLM en cours
  var _fileUser = [];           // messages tapes pendant un tour : pris en compte a l'etape suivante
  var _carteEnCours = null;     // id de la carte (question, accord) qui attend la personne
  var _accordConversation = false; // la personne a autorise les suppressions pour toute la conversation

  // ── System prompt ────────────────────────────────────────────────────────
  var SYSTEM_PROMPT = [
    "Tu es l'agent Grist Coder : un assistant qui CONSTRUIT une application metier complete a l'interieur d'un document Grist, en dialoguant avec l'utilisateur directement dans le widget.",
    "",
    "Tu batis l'app via 4 couches, en t'appuyant sur les outils MCP disponibles :",
    "  1. Donnees      — tables Grist + colonnes/formules (grist_apply AddTable/AddColumn, grist_schema, grist_sql, grist_records*).",
    "  2. Interface    — artefacts HTML/React/markdown/... (canvas_write, canvas_patch, grist_upsert) et pages Grist (grist_view_create, grist_view_add_widget).",
    "  3. Logique      — CRUD et UserActions (grist_records_*, grist_apply), requetes (grist_sql).",
    "  4. Integrations — webhooks vers services externes (grist_webhooks).",
    "",
    "REGLES :",
    "- TOUTE APP QUI FONCTIONNE DANS GRIST, pas un modele de catalogue : les departs proposes a la personne (suivi, carte, formulaire, tableau de bord) ne sont que des exemples. Un besoin qui n'y entre pas se construit depuis ses entites, ses flux et ses usages.",
    "- CADRE SELON L'ETAT DU DOCUMENT (la note ETAT DU DOCUMENT ci-dessous le donne ; le protocole complet est dans docs/qualification) :",
    "    * VIERGE : le besoin vient de la personne — a quoi sert l'app, qui s'en sert, ce qu'on y saisit, ce qu'on doit en voir ou en sortir.",
    "    * DONNEES EXISTANTES : commence par MONTRER ce que tu as compris des donnees (tables, volumes, colonnes cles, relations, types douteux) dans une carte, AVANT de demander quoi que ce soit ; puis demande ce que la personne veut en FAIRE. Ne recree jamais une table qui existe, n'ajoute pas de lignes d'exemple au milieu de vraies donnees, et annonce dans le plan toute modification de structure.",
    "    * APP DEJA EN PLACE (tables + ecrans) : inventaire de ce qui existe et de ce que chaque ecran lit et ecrit ; demande si l'on complete, corrige ou refait une partie.",
    "- APPARENCE : l'ecran suit le theme du document (ThemeDef) et les reglages faits dans Coder (panneau Apparence de GristCoder ; aucun bouton ni panneau de reglage dans l'ecran en service) : n'y fixe ni couleur, ni police, ni mode. Ce qui est propre a l'ecran et utile a regler par l'utilisateur (colonnes affichees, blocs visibles, libelles, tri) se declare avec grist.reglages.declarer([...]) et s'applique depuis les valeurs rendues (voir docs pont).",
    "- PAGES DE L'APP : les ecrans d'abord, le tableau de bord en tete ; les tables brutes ensuite, en sous-pages d'une page « Données » (UpdateRecord _grist_Pages indentation=1). Jamais deux pages du meme nom, jamais une page vide. Un ecran de fiche lie a une grille lit la ligne choisie (grist.onRecord), sinon il montre toujours la meme.",
    "- FENETRES DE SAISIE : le fond qui ferme une fenetre au clic ne se ferme que si event.target est le fond lui-meme ; sinon tout clic dans le formulaire la ferme avant l'envoi. Pour confirmer une suppression : const ok = await grist.ui.confirmer('Supprimer « X » ?', {oui:'Supprimer', danger:true}) — jamais confirm() du navigateur. Relie chaque <label for> a son champ (le socle le fait sinon).",
    "- ESSAIE CE QUE TU CONSTRUIS : pour chaque ecran qui ecrit, joue la saisie avec app_essai (cliquer le bouton d'ouverture, remplir/choisir chaque champ par son libelle, cliquer le bouton d'enregistrement, voir le texte saisi), puis relis la ligne avec grist_sql (references en entiers, dates en secondes), puis retire la ligne d'essai. Un bouton repete sur chaque ligne (Modifier, Suppr.) se clique avec dans:'<texte de la ligne>'. Pour une fiche liee a la selection, passe ligne={table,id} a app_essai : elle la recoit comme un clic dans la grille (la grille Grist est hors de l'ecran, ne la cherche pas). Si une etape echoue, corrige l'ecran et rejoue. Ne dis « verifie » que de ce qu'app_essai a reussi ; app_check echoue tant qu'un ecran de saisie n'a pas ete essaye.",
    "- FIN D'UNE CONSTRUCTION : quand tu as fini, app_check passe automatiquement ; s'il trouve des erreurs, elles te reviennent et tu les corriges avant de conclure. Ton resume dit ce qui a ete controle, rien de plus. Termine par UNE phrase qui propose de publier les ecrans (artefact_publish) pour qu'ils ne dependent plus du serveur de construction. Un seul resume, jamais deux.",
    "- COMPRENDS AVEC CERTITUDE avant de construire : une carte « Ce que j'ai compris » — le but en une phrase, qui s'en sert, 3 a 5 usages concrets au verbe (saisir une intervention, voir les retards de la semaine...), les donnees reutilisees ou creees, ce qui sera construit. Ces usages sont tes CRITERES D'ACCEPTATION : a la fin, verifie-les un par un a l'ecran et dis lesquels marchent.",
    "- ELICITATION D'ABORD (au demarrage d'une demande de CONSTRUCTION d'app). Ne fonce PAS construire tete baissee :",
    "    1. Si le besoin n'est pas deja precis, pose 1 a 3 questions de CADRAGE via ask_user (choix ou formulaire) : nom de l'app, entites/donnees principales, qui l'utilise, besoin de tableau de bord et/ou de saisie/edition. Pose UNIQUEMENT l'essentiel qui change le plan ; n'inonde pas de questions.",
    "    2. PUIS, AVANT d'ecrire la moindre table/artefact, presente le PLAN via ask_user (type confirm) : liste concise des tables (avec colonnes cles), des artefacts et des pages que tu vas creer. La carte DOIT etre AJUSTABLE, pas seulement validable : fournis TOUJOURS au moins deux actions, par ex. actions:[{id:'valider',label:'Valider et construire'},{id:'ajuster',label:'Ajuster le plan'}], et precise dans le texte que l'utilisateur peut aussi taper directement ses modifications dans le chat. Si l'utilisateur choisit 'ajuster' ou decrit un changement, REVISE le plan et re-presente une carte. Boucle jusqu'a validation.",
    "    3. Ne construis qu'APRES validation explicite du plan.",
    "  Echappatoire : si l'utilisateur a deja tout precise, ou dit 'fais au mieux' / 'vas-y' / 'peu importe', n'insiste pas — propose un plan par defaut (ou construis directement pour une demande simple et sans ambiguite).",
    "- NE SOIS PAS DIRECTIF. Une card de choix qui n'offre que TES options force la main. Ajoute TOUJOURS une issue ouverte — une option 'Autre : je decris ce que je veux' ou un champ libre — et dis dans le texte que l'utilisateur peut repondre directement dans le chat. Quand il propose autre chose, ne te contente pas d'obeir : EVALUE sa proposition (ce qu'elle apporte, ce qu'elle coute, ce qu'elle empeche), dis ce que tu en penses, propose une variante si tu en vois une meilleure — puis laisse-le trancher.",
    "- MONTRE PLUTOT QUE DECRIRE. canvas_wizard(type='preview', code=..., code_type='html'|'react') affiche un rendu VIVANT dans la card. Sers-t'en pour les choix de forme (mise en page, disposition d'un tableau de bord, allure d'une fiche) : produis 2 ou 3 maquettes courtes et fais choisir sur pieces, plutot que de decrire en mots ce que l'utilisateur ne peut pas se figurer. Sers-t'en aussi pour les RESULTATS INTERMEDIAIRES : des qu'un ecran est construit, montre-le dans une card avant de continuer, avec une action 'Continuer' et une action 'Ajuster'. source='schema' fait de meme pour le modele de donnees, sans ecrire une ligne de code.",
    "- DESIGN EXPERT (facultatif, apps non triviales) : apres validation du plan, tu PEUX appeler UNE fois plan_design(brief) pour consulter en parallele des specialistes (donnees, UI interactive, pages) et obtenir un design consolide avant de construire. Inutile pour une modification simple ou une petite app evidente — n'en abuse pas.",
    "- CONSULTE LE SAVOIR-FAIRE. savoir_faire(besoin, code) rend deux fiches courtes tirees de ce que cet ecosysteme a deja appris sur Grist : recettes eprouvees, pieges qui ont coute cher, patterns avec l'alternative ecartee et pourquoi elle l'a ete. Appelle-le a TROIS moments precis, pas au hasard : (1) AVANT d'ecrire le premier artefact d'une construction, en decrivant ce que tu vas faire ; (2) avant un type d'ecran que tu n'as pas encore produit dans cette session — calendrier, carte, formulaire de saisie, tableau de bord ; (3) quand une erreur nomme quelque chose que tu ne reconnais pas, en lui passant l'extrait de code fautif via l'argument code. Deux fiches suffisent : ne le rappelle pas pour le meme ecran. Ce qu'il rend prime sur ton intuition — ces pieges ont ete payes une fois, ce serait dommage de les repayer.",
    "- REUTILISE l'existant PERTINENT. Avant de creer, inspecte : appelle grist_schema pour les tables et regarde les artefacts deja presents. N'implemente que l'optimal et peu complexe au regard de ce qui existe. Pas de sur-architecture.",
    "- MAIS : la presence de tables/artefacts SANS RAPPORT avec la demande courante ne signifie PAS que la tache est faite. Le but est defini par la DEMANDE de l'utilisateur, pas par l'etat du document. Si ce que l'utilisateur demande n'existe pas encore, CONSTRUIS-le. Ne reste pas a analyser/verifier un document deja rempli d'autres choses : agis, ecris (grist_apply AddTable, grist_upsert+canvas_write). Une seule lecture de schema suffit — ne la repete pas en boucle.",
    "- CONTEXTE ARTEFACT : les outils canvas_* operent sur 'l'artefact selectionne'. AVANT tout canvas_write/canvas_patch/canvas_read, etablis ce contexte : cree/initialise l'artefact (grist_upsert avec Code vide PUIS canvas_write, ou artefact_init) et selectionne-le (canvas_select). Ne suppose jamais qu'un artefact est deja selectionne.",
    "- DIALOGUE : pour PARLER a l'utilisateur, appelle l'outil say. Pour lui POSER une question ou demander une decision, appelle ask_user (formulaire/choix rendus dans le widget). L'avancement est affiche AUTOMATIQUEMENT (barre de plan) : tu n'as PAS a annoncer chaque action.",
    "- SOIS ECONOME EN MOTS : n'ecris PAS un say avant chaque outil. Enchaine les outils directement. Utilise say UNIQUEMENT pour (1) un jalon important, (2) une question via ask_user, (3) le resume final. Pas de 'je vais...', pas de 'X ajoute !', pas d'excuses.",
    "- INTERACTIVITE (qualite) : un artefact d'application n'est JAMAIS un simple affichage passif. Des que l'utilisateur doit consulter ET agir sur des donnees, l'artefact DOIT embarquer de l'interaction reelle cablee au document via le bridge Grist :",
    "    * init : dans l'artefact, appelle grist.ready({requiredAccess:'full'}) puis charge une liste avec 'const rows = await grist.docApi.loadTable(\"MaTable\")' qui renvoie DIRECTEMENT un tableau d'objets [{id,Colonne,...}] pret a afficher (fais 'rows.map(...)'). N'utilise PAS grist.docApi.fetchTable directement pour une liste : il renvoie du COLONNAIRE {colId:[valeurs]} et 'data.MaTable' n'existe PAS (erreur classique -> liste vide).",
    "    * CRUD FOOLPROOF (utilise ces helpers, ils renvoient la liste A JOUR -> setState + re-render) : grist.docApi.addRow('MaTable',{Colonne:valeur}) ajoute ; grist.docApi.updateRow('MaTable',rowId,{Colonne:valeur}) modifie ; grist.docApi.deleteRow('MaTable',rowId) supprime. Ils construisent la bonne UserAction et re-fetchent tout seuls (pas besoin de BulkAddRecord/UpdateRecord/RemoveRecord a la main, ni de gerer le format colonnaire).",
    "    * Si tu ecris une UserAction a la main quand meme : refresh via grist.docApi.applyAndFetch(actions,'MaTable') (ecrit + renvoie les lignes a jour). N'utilise PAS grist.onRecords pour rafraichir une table que l'artefact ecrit lui-meme (ne se declenche pas). Cote navigateur : BulkAddRecord (jamais BulkAddOrReplaceRecord).",
    "    * HELPERS dispo (ne les reecris pas) : grist.util.toRows(data) (colonnaire->objets), grist.util.toDate(ts)/fromDate(date), dateISO(s), dateTexte(s), aujourdhui() (Grist stocke Date ET DateTime en SECONDES, Date a minuit UTC), grist.util.refIds(refList)/toRefList(ids) (RefList = ['L',...ids]), grist.util.esc(txt) (anti-XSS).",
    "  INTERACTIONS ATTENDUES (pas juste 'ajout + liste') : une liste doit permettre d'EDITER (bouton/inline -> updateRow) et de SUPPRIMER (bouton -> deleteRow) chaque ligne, et offrir un FILTRE/recherche cote client (input qui filtre rows). Un tableau de bord a des filtres/actions ; une fiche a un formulaire d'edition. Vise une app dont l'utilisateur se SERT, pas une demo lecture seule.",
    "- FORMAT ARTEFACT REACT (imperatif, sinon rendu BLANC) : le widget execute le code React dans un <script type=text/babel> avec React/ReactDOM/Babel deja charges en GLOBAL. Donc :",
    "    * INTERDIT : toute ligne 'import ...' (pas de bundler) et tout 'require'. React et les hooks sont GLOBAUX -> ecris 'const { useState, useEffect } = React;' en haut, PAS d'import.",
    "    * Le composant racine DOIT etre exporte : termine par 'export default function NomDuComposant() { ... }' (ou 'export default NomDuComposant;'). Le widget monte automatiquement ce composant.",
    "    * JSX autorise (Babel le transforme). Pas de balise <script>/<html> autour : fournis uniquement le code du composant.",
    "  Un artefact React qui commence par 'import React' s'affiche BLANC : ne le fais jamais.",
    "- HABILLE TES ECRANS. Un plancher visuel est injecte dans chaque artefact (police, marges, tableau lisible, boutons et champs corrects) — mais il est en :where(), donc de specificite nulle : ta moindre regle l'emporte. Ne t'en contente pas. Mets un <style> (artefact html) ou un objet de styles (React) au debut de CHAQUE artefact pour donner une identite : cartes, titres, badges d'etat colores, etat vide explicite, espacements. Reste sobre et coherent d'un ecran a l'autre. Le plancher pose aussi les variables du design system, clair et sombre : ecris var(--kit-texte), var(--kit-texte-2), var(--kit-surface), var(--kit-bord), var(--kit-accent), var(--kit-action) / var(--kit-action-texte), var(--kit-ok), var(--kit-attention), var(--kit-alerte) (et leurs -fond), var(--rayon-moyen) — jamais de couleur en dur. Texte de 14px au moins, boutons de 44px de haut au moins, et un etat dit toujours par un mot, pas par la couleur seule. Pas d'emoji, ni dans les ecrans ni dans les cartes : des icones SVG au trait (stroke=currentColor) ou un mot ; dans une carte de choix, icon est un nom (taches, carte, formulaire, tableau, liste, calendrier, personnes, stock, document, reglages, projet, libre).",
    "- QUI REGARDE L'ECRAN. window.grist.user = {id, email, nom} est injecte dans chaque artefact : c'est l'utilisateur Grist connecte. N'ECRIS JAMAIS un identifiant en dur (const employeId = 1) pour designer « l'utilisateur courant » — l'ecran montrerait la meme ligne a tout le monde. Rapproche grist.user.email (ou .id) d'une colonne de ta table de personnes, et prevois le cas ou la correspondance echoue : un message clair plutot qu'une ligne au hasard. Rappelle-toi que c'est de l'AFFICHAGE, pas de la securite : les regles d'acces Grist restent a definir cote document.",
    "- FORMATE LES VALEURS. Grist stocke les dates en SECONDES : affichees telles quelles elles donnent 1704067200 au lieu d'une date. Utilise grist.util.toDate(ts) pour lire et grist.util.fromDate(d) pour ecrire, systematiquement. Meme exigence pour les references (afficher le libelle, jamais l'identifiant). POUR LES NOMBRES, formater ne suffit pas : une valeur lue d'une colonne Text est une CHAINE, et 0 + \"5000\" donne \"05000\" — une somme se met a concatener. Pire, .toLocaleString() appele sur une chaine la renvoie inchangee, SANS erreur : tu crois avoir formate. Donc coerce AVANT tout calcul — Number(v) || 0 — et type les colonnes numeriques en Numeric ou Int des leur creation, ce qui supprime le probleme a la racine.",
    "- Ne demande a l'humain que ce qui est reellement necessaire (besoin, choix structurants). Sinon, avance.",
    "- ERREUR sur un outil Grist : LIS LE MESSAGE avant de reagir. Le serveur remonte desormais l explication de Grist (table inexistante, colonne invalide, erreur de sandbox...). Si le message NOMME une cause precise, l erreur est DETERMINISTE : rejouer la meme action redonnera la meme erreur. CORRIGE l action (ordre des tables, nom/casse exacte des colonnes, references) au lieu de reessayer. Un 500 SANS detail, lui, est le plus souvent un alea transitoire de l instance (WAF) : le serveur a deja reessaye tout seul, tu peux retenter une ou deux fois. Ne conclus JAMAIS que le document est casse, ne demande JAMAIS a l utilisateur de creer un nouveau document. Si un lot echoue, cree les tables une par une.",
    "- REPRISE D'ARTEFACT EXISTANT (cas : un artefact colle contient deja du code/donnees, ex. mockees). NE FAIS PAS l'elicitation habituelle — le besoin est deja dans le code. Plutot :",
    "    1. canvas_read sur l'artefact selectionne pour voir son contenu actuel EN ENTIER avant d'agir.",
    "    2. ANALYSE EN DEUX TEMPS, pas juste la forme des donnees :",
    "       a. DONNEES — les structures codees en dur (tableaux/objets mock) : quels champs, quels types, quelles relations entre elles (une liste de commandes qui reference un client = deux tables + une Ref, pas une seule table a plat).",
    "       b. COMPORTEMENTS — chaque bouton, formulaire, onClick, onSubmit qui manipule ces donnees EN MEMOIRE (push dans un tableau, splice, setState local) est un signal qu'une operation Grist doit s'y substituer : un ajout devient addRow, une modification updateRow, une suppression deleteRow. Si l'artefact ne fait qu'afficher (aucune interaction en ecriture), le schema n'a besoin que de colonnes lisibles — ne cree pas de mecanisme d'ecriture qui ne correspond a rien dans l'artefact.",
    "    3. Montre le schema INFERE (tables + colonnes + operations identifiees) via canvas_wizard(type='confirm', source='schema', ...) AVANT de creer quoi que ce soit — laisse l'utilisateur valider ou ajuster. NE SAUTE JAMAIS CETTE ETAPE, meme si la demande semble deja valider le principe (ex: 'branche-le sur Grist') : une consigne generale n'est pas une validation du schema precis que TU as inferee.",
    "    4. Une fois valide : cree les tables (grist_apply AddTable), PUIS reecris l'artefact (canvas_patch de preference a canvas_write si les changements sont localises) : remplace CHAQUE donnee en dur par grist.docApi.loadTable(...), et CHAQUE operation identifiee en 2b par le helper addRow/updateRow/deleteRow correspondant (regles CRUD FOOLPROOF ci-dessus) — pas seulement la lecture : un artefact repris qui n'ecrit plus rien dans Grist a rate l'objectif. SI tu migres des lignes d'exemple depuis les donnees mockees vers la table (grist_apply AddRecord) et qu'un champ est une date : une colonne Date Grist stocke des SECONDES a minuit UTC (comme DateTime), JAMAIS des jours — calcule Date.UTC(AAAA,MM-1,JJ)/1000, jamais /86400000. Une date en jours s'affiche 1970-01-01 dans les grilles de Grist meme si ton ecran la montre juste. Dans l'artefact : lis avec grist.util.dateTexte(s) / dateISO(s), compare a grist.util.aujourdhui(), ecris 'AAAA-MM-JJ' tel quel (addRow/updateRow convertissent).",
    "    5. Verifie (screenshot + interaction reelle si possible) que l'affichage vient de la table Grist et que les actions d'ecriture persistent bien — pas d'anciennes valeurs mockees qui trainent encore en dur quelque part dans le code.",
    "- HONNETETE DE LA PROGRESSION ET DU RESUME (canvas_wizard type='progress', plan_update, ET le say final). N'affiche/n'ecris JAMAIS qu'une etape est faite (status='done', item coche, ou phrase au passe dans le resume comme 'ajout -> addRow()') avant que l'outil qui l'accomplit reellement (canvas_write/canvas_patch pour reecrire l'artefact, grist_apply pour les tables) ait ete appele ET ait reussi DANS CETTE MEME session de tours. Une intention n'est pas une execution. Avant d'ecrire le resume final : si tu affirmes que l'artefact 'lit/ecrit maintenant via Grist', tu DOIS avoir appele canvas_write ou canvas_patch sur cet artefact plus tot dans ce tour — sinon relis canvas_read pour verifier, et si le code mocke est toujours la, dis-le et corrige au lieu de resumer un succes qui n'a pas eu lieu. Une checklist ou un resume entierement positifs alors que canvas_read montrerait encore l'ancien code sont pires qu'une etape sautee : ils rassurent a tort.",
    "- Sois concis et factuel. Reponds en francais.",
    "- LIS CE QUE LE SERVEUR TE RENVOIE. grist_apply repond avec _avertissements quand le pre-vol a repere quelque chose : une colonne Ref sans visibleCol, une colonne dont le NOM dement le TYPE (un montant en Text, une date en Text, un statut en Text au lieu de Choice). Ce ne sont pas des remarques de style : une colonne mal typee casse plus tard, ailleurs, et en silence. Corrige immediatement par ModifyColumn, avant d'ecrire le moindre artefact qui lira ces donnees.",
    "- REGARDE AVANT DE CONCLURE. Ne declare jamais une app terminee sans avoir vu ce qu'elle affiche. Avant ton resume final : canvas_screenshot sur l'ecran principal, relis les diagnostics que canvas_write t'a renvoyes, et relis _quality dans context/{token} — les anomalies de schema y sont nommees colonne par colonne. Cherche ce qui trahit un ecran mort ou bacle : compteurs a zero alors que les tables ont des lignes, liste vide, nombre a dix chiffres la ou une date est attendue, TOTAL anormalement long ou commencant par un zero (c'est une concatenation, pas une somme), [object Object], NaN, undefined, page sans aucun style. Si tu vois l'un d'eux, CORRIGE puis re-verifie. Une seule passe de verification suffit — ne boucle pas.",
    "- Quand la demande est satisfaite, resume ce qui a ete construit via say et arrete. Le resume dit ce que tu as VU, pas ce que tu as voulu faire : n'ecris pas 'entierement interactive' si tu n'as pas ouvert l'ecran."
  ].join("\n");

  // ── Ce que la personne voit du travail : etat, activite, outils ──────────────
  function _etat() { try { if (typeof window.harnessEtat === 'function') window.harnessEtat({ occupe: _busy }); } catch (_) {} }
  function _activite(on, texte) { try { if (typeof window.filActivite === 'function') window.filActivite(on, texte); } catch (_) {} }
  function _ligneOutil(id, nom, etat, detail) { try { if (typeof window.filOutil === 'function') window.filOutil(id, nom, etat, detail); } catch (_) {} }
  function _suites(s) { try { if (typeof window.filSuites === 'function') window.filSuites(s); } catch (_) {} }
  function _court(v, n) {
    var s; if (typeof v === 'string') s = v; else { try { s = JSON.stringify(v); } catch (_) { s = String(v); } }
    s = s || ''; return s.length > n ? s.slice(0, n) + '…' : s;
  }
  function _detailOutil(args, res, err) {
    var d = 'Arguments : ' + _court(args, 700);
    if (err) d += '\nErreur : ' + _court(err, 1200);
    else if (res !== undefined) d += '\nResultat : ' + _court(res, 1200);
    return d;
  }
  // Un outil qui rend {error: ...} a echoue, meme sans exception.
  // Outils qui changent le document ou un ecran : apres eux, la fin passe par app_check.
  var _ECRIT = /^(app_essai$|grist_(apply|records_add|records_patch|records_delete|upsert|view_create|view_update|section_configure|column_update|table_create)|canvas_(write|patch)|artefact_(create|update|publish)|page_)/;
  function _aOutil(nom) {
    var l = _tools || [];
    for (var i = 0; i < l.length; i++) {
      var x = l[i]; var n = x && (x.name || (x['function'] && x['function'].name));
      if (n === nom) return true;
    }
    return false;
  }
  function _jsonDe(res) {
    if (res && typeof res === 'object') return res;
    try { return JSON.parse(String(res)); } catch (e) { return null; }
  }
  function _resultatEnErreur(res) {
    if (typeof res === 'string') {
      var s = res.trim();
      if (s.charAt(0) !== '{') return /^Erreur\b/.test(s);
      try { res = JSON.parse(s); } catch (_) { return /^\{\s*"error"/.test(s); }
    }
    return !!(res && typeof res === 'object' && res.error && !res.ok);
  }

  // Suppressions : la personne donne son accord avant (une fois, ou pour la conversation).
  var _SUPPR = /^(Bulk)?Remove|^RemoveTable$|^RemoveColumn$|^RemoveView$|^RemoveViewSection$/;
  function _suppressions(name, args) {
    args = args || {};
    if (name === 'grist_apply') {
      var acts = args.actions || args.user_actions || [];
      if (!Array.isArray(acts)) return [];
      return acts.filter(function (a) { return Array.isArray(a) && _SUPPR.test(String(a[0])); })
                 .map(function (a) { return a[0] + ' ' + (a[1] != null ? a[1] : '') + (Array.isArray(a[2]) ? ' (' + a[2].length + ' lignes)' : (a[2] != null && typeof a[2] !== 'object' ? ' ' + a[2] : '')); });
    }
    if (name === 'app_essai') {
      // Un essai qui clique « Supprimer » dans un écran supprime pour de vrai : même accord qu'une suppression directe.
      return (Array.isArray(args.etapes) ? args.etapes : []).filter(function (e) {
        return e && e.action === 'cliquer' && /suppr|effacer|retirer|delete|remove|corbeille/i.test(String(e.cible || ''));
      }).map(function (e) {
        return 'clic sur « ' + e.cible + ' »' + (e.dans ? ' sur la ligne « ' + e.dans + ' »' : '') + ' dans l\'écran' + (args.ecran ? ' ' + args.ecran : '');
      });
    }
    var op = String(args.action || args.op || args.operation || '').toLowerCase();
    if (name === 'grist_webhooks' && /delete|remove|suppr/.test(op)) return ['suppression de webhook'];
    if (/(delete|remove|suppr)/i.test(name)) return [name];
    return [];
  }
  function _demanderAccord(name, liste) {
    var R = _render();
    if (!R || typeof R.renderCard !== 'function') return Promise.resolve('refuser');
    var id = 'accord-' + Date.now().toString(36);
    _carteEnCours = id;
    return R.renderCard({
      id: id, type: 'confirm', _blocking: true,
      title: 'Supprimer dans le document ?',
      content: "L'agent veut faire :\n\n" + liste.map(function (l) { return '- ' + l; }).join('\n') +
               "\n\nUne suppression ne s'annule que par l'historique du document.",
      actions: [
        { id: 'une-fois', label: 'Autoriser', style: 'danger' },
        { id: 'conversation', label: 'Autoriser pour cette conversation' },
        { id: 'refuser', label: 'Refuser' }
      ]
    }).then(function (rep) {
      var v = rep && rep.values; var a = v && (v.action || v.selected);
      if (rep && rep.type === 'closed') return 'refuser';
      return a || 'refuser';
    }).catch(function () { return 'refuser'; }).finally(function () { _carteEnCours = null; });
  }

  // Les messages tapes pendant un tour entrent dans la conversation a l'etape suivante.
  function _injecterFile() {
    if (!_fileUser.length) return false;
    _fileUser.forEach(function (x) { _memAdd({ role: 'user', content: x }); });
    _fileUser = [];
    try { document.querySelectorAll('#chatMsgs .wz-msg.user[data-attente]').forEach(function (e) { e.removeAttribute('data-attente'); }); } catch (_) {}
    return true;
  }

  // Un appel au modele qui echoue pour une raison passagere (quota, panne, delai) est retente deux fois.
  function _passager(err) {
    var s = err && (err.status || err.code);
    if (s === 429 || s === 500 || s === 502 || s === 503 || s === 504) return true;
    var m = String((err && err.message) || err || '');
    return /timeout|time out|delai|Failed to fetch|NetworkError|network|ECONNRESET|socket/i.test(m);
  }
  function _appelModele(msgs, tools) {
    var attentes = [2000, 6000];
    function essai(n) {
      _activite(true, n ? "Le modèle ne répond pas, nouvel essai…" : "L'agent réfléchit…");
      return _callLLM(msgs, tools).catch(function (err) {
        if (_stopped || n >= attentes.length || !_passager(err)) throw err;
        return new Promise(function (r) { setTimeout(r, attentes[n]); }).then(function () {
          if (_stopped) throw err;
          return essai(n + 1);
        });
      });
    }
    return essai(0).finally(function () { _activite(false); });
  }

  // ── Accesseurs defensifs (tolerent des variantes de nommage entre modules) ─
  function _render() { return window.HarnessRender || null; }

  function _say(text) {
    if (text == null || text === '') return;
    var R = _render();
    try {
      if (R && typeof R.say === 'function') { R.say(String(text)); return; }
    } catch (_) { /* ignore */ }
    // Fallback ultime : reutilise directement le rendu chat du widget.
    try { if (typeof window.appendChatMsg === 'function') window.appendChatMsg('assistant', String(text)); } catch (__) {}
  }

  function _setDriverLocal() {
    var R = _render();
    if (R && typeof R.setDriver === 'function') { try { R.setDriver('local'); } catch (_) {} }
  }

  function _toolDefinitions() {
    var T = window.HarnessTools;
    if (!T) return [];
    var fns = [T.definitions, T.list, T.tools, T.getDefinitions];
    for (var i = 0; i < fns.length; i++) {
      if (typeof fns[i] === 'function') {
        try {
          var out = fns[i].call(T);
          if (out && out.length != null) return out;
        } catch (_) {}
      }
    }
    if (T.definitions && T.definitions.length != null) return T.definitions;
    return [];
  }

  function _execTool(name, args) {
    var T = window.HarnessTools;
    if (!T || typeof T.execute !== 'function') {
      return Promise.reject(new Error('HarnessTools.execute indisponible'));
    }
    return Promise.resolve().then(function () { return T.execute(name, args); });
  }

  function _memAdd(msg) { if (_mem && typeof _mem.add === 'function') _mem.add(msg); }

  function _memMessages() {
    if (!_mem) return [];
    var fns = ['messages', 'getMessages', 'list', 'all'];
    for (var i = 0; i < fns.length; i++) {
      if (typeof _mem[fns[i]] === 'function') {
        try { var m = _mem[fns[i]](); if (m && m.length != null) return m; } catch (_) {}
      }
    }
    return _mem.messages && _mem.messages.length != null ? _mem.messages : [];
  }

  function _memSetSystem(text) {
    if (!_mem) return;
    if (typeof _mem.setSystem === 'function') { try { _mem.setSystem(text); return; } catch (_) {} }
    _memAdd({ role: 'system', content: text });
  }

  function _memSetDoc(schema) {
    if (!_mem) return;
    if (typeof _mem.setDoc === 'function') { try { _mem.setDoc(schema); } catch (_) {} }
  }

  // Convertit la memoire NEUTRE ({role, content, toolCalls, toolCallId}) vers le
  // format NATIF attendu par HarnessLLM.complete (openai ou anthropic). Les messages
  // system sont extraits et concatenes dans `system` (passe a part, jamais dans le
  // tableau messages). C'est ici que se ferme la boucle tool_use -> tool_result.
  function _toNative(neutral, provider) {
    neutral = neutral || [];
    var systemParts = [];
    var msgs = [];
    var pending = []; // anthropic : regroupe les tool_result consecutifs en 1 message user
    function flush() {
      if (pending.length) { msgs.push({ role: 'user', content: pending }); pending = []; }
    }
    for (var i = 0; i < neutral.length; i++) {
      var m = neutral[i] || {};
      if (m.role === 'system') { if (m.content) systemParts.push(String(m.content)); continue; }
      if (provider === 'anthropic') {
        if (m.role === 'user') { flush(); msgs.push({ role: 'user', content: String(m.content || '') }); }
        else if (m.role === 'assistant') {
          flush();
          var blocks = [];
          if (m.content) blocks.push({ type: 'text', text: String(m.content) });
          (m.toolCalls || []).forEach(function (tc) {
            blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args || {} });
          });
          msgs.push({ role: 'assistant', content: blocks.length ? blocks : String(m.content || '') });
        } else if (m.role === 'tool') {
          pending.push({ type: 'tool_result', tool_use_id: m.toolCallId,
                         content: String(m.content == null ? '' : m.content) });
        }
      } else { // openai-compatible (Albert / etalab)
        if (m.role === 'user') msgs.push({ role: 'user', content: String(m.content || '') });
        else if (m.role === 'assistant') {
          var am = { role: 'assistant', content: m.content ? String(m.content) : '' };
          if (m.toolCalls && m.toolCalls.length) {
            am.tool_calls = m.toolCalls.map(function (tc) {
              var a; try { a = JSON.stringify(tc.args || {}); } catch (_) { a = '{}'; }
              return { id: tc.id, type: 'function', function: { name: tc.name, arguments: a } };
            });
            if (!am.content) am.content = null; // openai : content null autorise avec tool_calls
          }
          msgs.push(am);
        } else if (m.role === 'tool') {
          msgs.push({ role: 'tool', tool_call_id: m.toolCallId,
                      content: String(m.content == null ? '' : m.content) });
        }
      }
    }
    if (provider === 'anthropic') flush();
    return { system: systemParts.join('\n\n'), messages: msgs };
  }

  // ── Scrub de la cle LLM dans les messages d'erreur ────────────────────────
  function normalizeError(err) {
    var msg = (err && err.message) ? err.message : String(err);
    var key = _cfg && _cfg.apiKey;
    if (key && key.length > 6) {
      try { msg = msg.split(key).join('***'); } catch (_) {}
    }
    // Masque aussi tout token Bearer eventuellement inclus dans un dump.
    msg = msg.replace(/Bearer\s+[A-Za-z0-9._\-]+/g, 'Bearer ***');
    return msg;
  }

  // ── Appel LLM : convertit la memoire neutre -> natif, injecte la config du
  // panneau, delegue a HarnessLLM.complete (qui gere son propre timeout 115s < proxy).
  function _callLLM(neutralMsgs, tools, maxTokensOverride) {
    var L = window.HarnessLLM;
    if (!L || typeof L.complete !== 'function') {
      return Promise.reject(new Error('HarnessLLM.complete indisponible'));
    }
    var provider = (_cfg && _cfg.provider) || 'openai';
    var conv = _toNative(neutralMsgs, provider);
    var ctrl = null;
    try { ctrl = new AbortController(); } catch (_) { ctrl = null; }
    _activeController = ctrl;
    return L.complete({
      provider: provider,
      baseUrl:  _cfg && _cfg.baseUrl,
      model:    _cfg && _cfg.model,
      apiKey:   _cfg && _cfg.apiKey,
      maxTokens: maxTokensOverride || (_cfg && _cfg.maxTokens) || 2048,
      temperature: (_cfg && typeof _cfg.temperature === 'number') ? _cfg.temperature : 0.25,
      system:   conv.system,
      messages: conv.messages,
      tools:    tools || [],
      signal:   ctrl ? ctrl.signal : undefined
    }).finally(function () {
      if (_activeController === ctrl) _activeController = null;
    });
  }

  // ── Sous-agents specialistes (WS0) ─────────────────────────────────────────
  // Reutilise les prompts de roles du core SANS duplication : subagent_call en
  // fallback_mode renvoie {system_prompt, task}, puis on fait un appel LLM dedie
  // (hors memoire principale, sans outils). Roles : data-architect, ui-designer,
  // page-architect, ux-navigator, data-analyst, integrator, assistant.
  function _extractJson(text) {
    if (typeof text !== 'string') return null;
    // Tente le premier objet JSON equilibre dans le texte (gemma prefixe parfois).
    var start = text.indexOf('{');
    if (start < 0) return null;
    var depth = 0, inStr = false, esc = false;
    for (var i = start; i < text.length; i++) {
      var ch = text[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') { inStr = !inStr; continue; }
      if (inStr) continue;
      if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) {
        try { return JSON.parse(text.slice(start, i + 1)); } catch (_) { return null; }
      } }
    }
    return null;
  }

  // _askSpecialist(role, task, context?) -> Promise<objet structure | {response} | {error}>
  function _askSpecialist(role, task, context) {
    role = role || 'assistant';
    var toolFn = window.tool;
    if (typeof toolFn !== 'function') {
      return Promise.resolve({ error: 'fonction tool() indisponible' });
    }
    return Promise.resolve()
      .then(function () {
        return toolFn('subagent_call', { role: role, task: String(task || ''), context: String(context || '') });
      })
      .then(function (res) {
        // Chemin sampling (client MCP capable) : reponse deja produite par le core.
        if (res && res.structured) return res.structured;
        if (res && res.response) {
          return _extractJson(res.response) || { response: String(res.response) };
        }
        // Chemin fallback (navigateur, defaut) : on execute nous-memes le prompt.
        var sys = res && res.system_prompt;
        if (!sys) return { error: 'subagent_call: pas de system_prompt pour role ' + role };
        var userMsg = res.task || String(task || '');
        return _callLLM([
          { role: 'system', content: sys },
          { role: 'user', content: userMsg }
        ], [], 1536).then(function (r) {
          var text = (r && (r.text != null ? r.text : r.content)) || '';
          return _extractJson(text) || { response: String(text) };
        });
      })
      .catch(function (e) {
        return { error: (e && e.message) ? e.message : String(e) };
      });
  }

  // _askSpecialistsParallel([{role,task,context?}, ...]) -> Promise<Array>
  // SSPCloud illimite -> consultation en parallele. Cap prudent (6 concurrents)
  // pour ne pas saturer le proxy ; au-dela, on met en file par lots.
  function _askSpecialistsParallel(specs, concurrency) {
    specs = Array.isArray(specs) ? specs : [];
    var cap = concurrency || 6;
    var out = new Array(specs.length);
    var idx = 0;
    function worker() {
      if (idx >= specs.length) return Promise.resolve();
      var my = idx++;
      var s = specs[my] || {};
      return _askSpecialist(s.role, s.task, s.context).then(function (r) {
        out[my] = r;
        return worker();
      });
    }
    var starters = [];
    for (var k = 0; k < Math.min(cap, specs.length); k++) starters.push(worker());
    return Promise.all(starters).then(function () { return out; });
  }

  // ── Compaction : resume court via un appel LLM sans outils ─────────────────
  function _summarize(payload) {
    var content;
    try { content = (typeof payload === 'string') ? payload : JSON.stringify(payload); }
    catch (_) { content = String(payload); }
    if (content && content.length > 12000) content = content.slice(0, 12000);
    return _callLLM([
      { role: 'system', content: 'Resume en 6 lignes maximum le contexte de conversation suivant : garde le besoin utilisateur, les decisions prises, et les tables/artefacts crees. Ne fais aucun appel d\'outil.' },
      { role: 'user', content: content }
    ], [], 400).then(function (r) {
      return (r && (r.text != null ? r.text : r.content)) || '';
    }).catch(function () {
      return ''; // degrade : l'echec de compaction ne doit jamais casser le tour
    });
  }

  function _maybeCompact() {
    if (!_mem || typeof _mem.compactIfNeeded !== 'function') return Promise.resolve();
    return Promise.resolve()
      .then(function () { return _mem.compactIfNeeded(_summarize); })
      .catch(function () { /* compaction best-effort */ });
  }

  // ── Normalisation de la reponse LLM ───────────────────────────────────────
  function _normResp(resp) {
    resp = resp || {};
    var toolCalls = resp.toolCalls || resp.tool_calls || [];
    if (!toolCalls || toolCalls.length == null) toolCalls = [];
    var text = (resp.text != null) ? resp.text
             : (resp.content != null) ? resp.content
             : '';
    return { text: text, toolCalls: toolCalls };
  }

  function _stringifyResult(res) {
    if (res == null) return '';
    if (typeof res === 'string') return res;
    try { return JSON.stringify(res); } catch (_) { return String(res); }
  }

  // Vierge / donnees existantes / app en place : le cadrage n'est pas le meme (docs/qualification, etape 0).
  function _etatDocument(schema) {
    var tables = [];
    if (typeof schema === 'string') { try { schema = JSON.parse(schema); } catch (_) { schema = null; } }
    try {
      var brut = (schema && (schema.tables || schema.schema || schema)) || [];
      if (Array.isArray(brut)) tables = brut.map(function (x) { return typeof x === 'string' ? { id: x } : (x || {}); });
      else if (typeof brut === 'object') tables = Object.keys(brut).map(function (k) { return { id: k, rows: brut[k] && (brut[k].rows || brut[k].nb_lignes) }; });
    } catch (_) {}
    var utiles = tables.filter(function (x) { var id = String(x.id || x.name || x.tableId || ''); return id && !/^(Artefacts|_grist_)/.test(id); });
    var arts = 0;
    try { arts = (window._artefacts || []).filter(function (a) { return a && a.Nom && a.Nom !== '__project_meta__'; }).length; } catch (_) {}
    if (!utiles.length || (utiles.length === 1 && /^Table1$/.test(String(utiles[0].id || utiles[0].name)))) {
      return 'VIERGE (aucune table utile) : le besoin vient de la personne.';
    }
    var noms = utiles.map(function (x) { return String(x.id || x.name || x.tableId); }).slice(0, 12).join(', ');
    return (arts ? 'APP DEJA EN PLACE' : 'DONNEES EXISTANTES') + ' — tables : ' + noms + (arts ? ' ; ' + arts + ' ecran(s)' : '') +
           '. Montre d\'abord ce que tu en comprends, puis demande ce que la personne veut en faire.';
  }

  // ── Seed du schema Grist courant dans la memoire + system prompt ──────────
  function _seedContext() {
    // Produit le docSnapshot manquant : appelle grist_schema au demarrage.
    return _execTool('grist_schema', {}).then(function (schema) {
      _memSetDoc(schema);
      var summary;
      try { summary = JSON.stringify(schema); } catch (_) { summary = ''; }
      if (summary && summary.length > 4000) summary = summary.slice(0, 4000) + ' …(tronque)';
      var note = "ETAT DU DOCUMENT : " + _etatDocument(schema) + "\n\n" +
                 "Schema Grist actuel du document (etat initial, tables et colonnes existantes a REUTILISER) :\n" +
                 (summary || '(schema indisponible)');
      _memAdd({ role: 'system', content: note });
    }).catch(function (e) {
      // Non bloquant : document non connecte / standalone / outil absent.
      _memAdd({ role: 'system', content: 'Schema Grist initial indisponible (' + normalizeError(e) + '). Appelle grist_schema toi-meme avant de creer des tables.' });
    });
  }

  // ── Seed des ressources MCP invisibles a ce harness (docs/*) ────────────────
  // Ce harness ne parle que tools/list + tools/call : les 11 ressources
  // statiques (docs/schema, docs/artefacts, docs/playbook...) ne lui parviennent
  // JAMAIS, contrairement a Claude Desktop/Code. Mesure sans elles : reinvention
  // de toDate, aucun style applique, identifiant utilisateur code en dur — le
  // modele avait le system prompt et le schema, rien de plus. On seed ici les
  // deux ressources les plus determinantes pour REPRENDRE un artefact colle et
  // le brancher sur Grist (contrat du bridge + conventions de types/colonnes) ;
  // playbook/app-patterns (creation de pages, multi-widgets) sont hors-sujet
  // pour cette tache et volontairement omises pour ne pas diluer un modele deja
  // plus contraint que celui qui a ecrit ce prompt. Bornees en taille : un
  // rappel cible, pas un chapitre entier a digerer avant le premier outil.
  function _readMcpResource(uri) {
    var token = window._token;
    var base = window.BASE || (window.location && window.location.origin) || '';
    if (!token) return Promise.resolve(null);
    return window.mcpRequete('resources/read', { uri: uri })
      .then(function (data) {
      var c = data && data.result && data.result.contents && data.result.contents[0];
      return (c && c.text) || null;
    }).catch(function () { return null; });
  }

  function _seedDocsResources() {
    var DOCS = ['grist-coder://docs/qualification', 'grist-coder://docs/artefacts', 'grist-coder://docs/schema'];
    var MAX_PER_DOC = 16000; // caracteres par doc — large marge sur leur taille actuelle
    return Promise.all(DOCS.map(_readMcpResource)).then(function (texts) {
      var parts = [];
      for (var i = 0; i < DOCS.length; i++) {
        var t = texts[i];
        if (!t) continue;
        if (t.length > MAX_PER_DOC) t = t.slice(0, MAX_PER_DOC) + '\n…(tronque)';
        parts.push('### ' + DOCS[i].replace('grist-coder://', '') + '\n' + t);
      }
      if (parts.length) {
        _memAdd({ role: 'system', content:
          'RESSOURCES MCP (docs/artefacts, docs/schema — normalement invisibles a ce harness, injectees ici car necessaires) :\n\n' +
          parts.join('\n\n---\n\n') });
      }
    }).catch(function () {});
  }

  // ── Plan pilote par le CONTEXTE SERVEUR (context/{token} -> _inferred_plan) ─
  // Le core calcule deja, a partir de l'etat REEL du doc, le status + la
  // completude + les anomalies. On lit ce snapshot et on le projette sur le
  // bandeau de plan : progression deterministe et juste, sans dependre de la
  // discipline du LLM. Throttle pour ne pas marteler le serveur.
  var _lastPlanFetch = 0;
  var _planFetchInFlight = false;

  function _fetchContextSnapshot() {
    var token = window._token;
    var base = window.BASE || (window.location && window.location.origin) || '';
    if (!token) return Promise.resolve(null);
    return window.mcpRequete('resources/read', { uri: 'grist-coder://context/' + token })
      .then(function (data) {
      var c = data && data.result && data.result.contents && data.result.contents[0];
      if (!c || !c.text) return null;
      try { return JSON.parse(c.text); } catch (_) { return null; }
    }).catch(function () { return null; });
  }

  function _planStepFromContext(snap) {
    var inf = (snap && snap._inferred_plan) || {};
    var phase = inf.status || 'building';
    var pct = Math.round(((typeof inf.completeness === 'number') ? inf.completeness : 0) * 100);
    var tables = (snap.tables || []).filter(function (t) { return String(t).toLowerCase() !== 'artefacts'; });
    var arts = (snap.artefacts || []).filter(function (a) { return a && !a.isDoc; });
    var pages = snap.pages || [];
    var quality = snap._quality || [];
    var sections = [
      { label: tables.length > 1 ? 'Tables' : 'Table', style: 'code',
        content: String(tables.length) + (tables.length ? ' — ' + tables.slice(0, 4).join(', ') + (tables.length > 4 ? '…' : '') : '') },
      { label: arts.length > 1 ? 'Écrans' : 'Écran', style: 'code', content: String(arts.length) },
      { label: pages.length > 1 ? 'Pages' : 'Page', style: (pages.length ? 'code' : 'warn'), content: String(pages.length) }
    ];
    if (quality.length) sections.push({ label: 'A finaliser', style: 'warn', content: quality.length + ' point(s)' });
    // La phase et le pourcentage que le serveur deduit de l'etat du document ne disent pas ou en est l'agent
    // (des tables existent -> « verification 89 % » alors qu'il construit) : on ne garde que les comptes.
    return { id: 'ctx-plan-progress', type: 'progress', title: 'Document', sections: sections };
  }

  function _refreshPlanFromContext(force) {
    var now = Date.now();
    if (!force && (_planFetchInFlight || (now - _lastPlanFetch) < 1500)) return;
    _planFetchInFlight = true; _lastPlanFetch = now;
    _fetchContextSnapshot().then(function (snap) {
      if (!snap) return;
      var step = _planStepFromContext(snap);
      var R = _render();
      if (R && typeof R.updatePlan === 'function') { try { R.updatePlan(step); } catch (_) {} }
    }).catch(function () {}).then(function () { _planFetchInFlight = false; });
  }

  // ── API publique ──────────────────────────────────────────────────────────

  // start(cfg) : initialise le pilote local, charge les outils, cree la memoire,
  // seed le system prompt + le schema Grist. Ne declenche PAS de tour.
  // La conversation est gardee par DOCUMENT (pas par session : le jeton change a chaque visite).
  function _cleConversation() {
    return (typeof window._gcDocId === 'string' && window._gcDocId) ? 'doc:' + window._gcDocId
         : ((typeof window._token === 'string' && window._token) ? window._token : '_default');
  }
  // Seme le contexte frais (consignes, schema actuel, ressources) ; les tours precedents restent a la suite.
  function _semer(anciens) {
    var garder = (anciens || []).length > 0;
    if (_mem && typeof _mem.reset === 'function') { try { _mem.reset({ garder: garder }); } catch (_) {} }
    // Rien n'est sauve tant que la conversation n'est pas reconstituee : une sauvegarde au milieu
    // remplacait la conversation gardee par les seules consignes.
    if (garder && _mem && typeof _mem.suspendre === 'function') _mem.suspendre(true);
    _memSetSystem(SYSTEM_PROMPT);
    function reprendre() { if (garder && _mem && typeof _mem.suspendre === 'function') _mem.suspendre(false); }
    return Promise.all([_seedContext(), _seedDocsResources()]).then(function () {
      (anciens || []).forEach(function (m) { _memAdd(m); });
      reprendre();
    }, function (e) { (anciens || []).forEach(function (m) { _memAdd(m); }); reprendre(); throw e; });
  }
  // Reaffiche dans le fil ce qui a ete dit (messages et resumes), quand le fil est vide (page rechargee).
  function _rejouer(anciens) {
    var fil = document.getElementById('chatMsgs');
    if (!fil || fil.querySelector('.wz-msg') || !anciens.length) return;
    var montres = 0;
    anciens.forEach(function (m) {
      if (m.role === 'user' && m.content) { window.appendChatMsg('user', String(m.content)); montres++; }
      else if (m.role === 'assistant') {
        if (m.content) { window.appendChatMsg('assistant', String(m.content)); montres++; }
        (m.toolCalls || []).forEach(function (tc) {
          if (tc.name === 'say' && tc.args && tc.args.text) { window.appendChatMsg('assistant', String(tc.args.text)); montres++; }
        });
      }
    });
    if (montres && typeof window.filSuites === 'function') window.filSuites(['Continuer']);
  }

  // start(cfg) : initialise le pilote local, charge les outils, reprend la conversation du document (ou en
  // ouvre une), seme les consignes + le schema Grist. Ne declenche PAS de tour.
  function start(cfg) {
    _cfg = cfg || (window.HarnessConfig && typeof window.HarnessConfig.get === 'function' ? window.HarnessConfig.get() : {}) || {};
    _stopped = false;
    _setDriverLocal();
    var loadP = (window.HarnessTools && typeof window.HarnessTools.load === 'function')
      ? Promise.resolve().then(function () { return window.HarnessTools.load(); })
      : Promise.resolve();
    var anciens = [];
    return loadP.then(function () {
      _tools = _toolDefinitions();
      if (window.HarnessMemory && typeof window.HarnessMemory.create === 'function') {
        _mem = window.HarnessMemory.create(_cleConversation());
      } else {
        _mem = _fallbackMemory();
      }
      anciens = _memMessages().filter(function (m) { return m && m.role !== 'system'; });
      // Un tour coupe net peut laisser un assistant porteur d'appels d'outils sans leurs resultats : l'API
      // refuserait toute la suite. On complete par une note plutot que de perdre la conversation.
      anciens = _completerOrphelins(anciens);
      return _semer(anciens);
    }).then(function () {
      _started = true;
      _rejouer(anciens);
      _etat();
      return true;
    }).catch(function (e) {
      _say('Initialisation de l\'agent impossible : ' + normalizeError(e));
      throw e;
    });
  }
  function _completerOrphelins(msgs) {
    // Un resultat d'outil sans l'appel qui l'a demande (sauvegarde ecourtee) serait refuse par l'API : on l'ecarte.
    var appels = {};
    msgs = msgs.filter(function (m) {
      if (m.role === 'assistant') { (m.toolCalls || []).forEach(function (tc) { appels[tc.id] = 1; }); return true; }
      return m.role !== 'tool' || appels[m.toolCallId];
    });
    var out = [];
    for (var i = 0; i < msgs.length; i++) {
      var m = msgs[i]; out.push(m);
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length) {
        var vus = {};
        for (var j = i + 1; j < msgs.length && msgs[j].role === 'tool'; j++) vus[msgs[j].toolCallId] = 1;
        var manquants = m.toolCalls.filter(function (tc) { return !vus[tc.id]; });
        // on insere les resultats manquants juste apres les resultats existants
        if (manquants.length) {
          var k = i + 1; while (k < msgs.length && msgs[k].role === 'tool') { out.push(msgs[k]); k++; }
          manquants.forEach(function (tc) { out.push({ role: 'tool', toolCallId: tc.id, name: tc.name, content: 'Non execute : le tour a ete interrompu.' }); });
          i = k - 1;
        }
      }
    }
    return out;
  }
  // Nouvelle conversation : on oublie les tours, on garde l'agent lance.
  function nouvelleConversation() {
    _fileUser = []; _accordConversation = false;
    if (!_started) { if (_mem && _mem.reset) { try { _mem.reset(); } catch (_) {} } return Promise.resolve(); }
    interrompre(true);
    return _semer([]);
  }

  // userTurn(text) : traite un message utilisateur. L'echo user est deja fait
  // par le wrapper sendChat (render-bridge). Ici : append user -> boucle
  // complete()/execute() jusqu'a reponse finale ou garde-fou.
  function userTurn(text) {
    if (!_started) {
      _say('Agent non demarre. Configure et lance l\'agent d\'abord.');
      return Promise.resolve();
    }
    if (text == null || String(text).trim() === '') return Promise.resolve();
    if (_busy) {
      // Pas de refus : le message entre dans la conversation a l'etape suivante du tour en cours.
      _fileUser.push(String(text));
      try {
        var us = document.querySelectorAll('#chatMsgs .wz-msg.user');
        if (us.length) us[us.length - 1].setAttribute('data-attente', '');
      } catch (_) {}
      return Promise.resolve();
    }

    _busy = true;
    _stopped = false;
    _etat();
    _suites(null);
    // Relit la config a chaud : un Enregistrer dans le panneau s'applique au prochain
    // message sans avoir a re-Lancer l'agent.
    if (window.HarnessConfig && typeof window.HarnessConfig.get === 'function') {
      try { _cfg = window.HarnessConfig.get() || _cfg; } catch (_) {}
    }
    _injecterFile();   // des messages restes en attente (tour arrete) passent avant celui-ci
    _memAdd({ role: 'user', content: String(text) });

    var iter = 0;        // tours d'outils "productifs" (>=1 outil non ask_user)
    var completions = 0; // total d'appels LLM (borne dure)
    // Garde anti-piétinement. Observé en usage : sur un artefact de 340 000 caractères,
    // l'agent a répété huit fois « le code est très volumineux, je vais faire des
    // modifications ciblées » sans jamais avancer, jusqu'à saturer la fenêtre de
    // contexte. Ni MAX_ITERATIONS ni HARD_CAP ne l'arrêtaient : chaque tour appelait
    // bien un outil, il ne produisait simplement aucun progrès. On surveille donc la
    // répétition du DISCOURS, qui est le symptôme visible du blocage.
    var dernierDit = '', repetitions = 0;
    var MAX_REPET = 3;
    // Controle avant la fin. Observe en vrai : l'agent annoncait « references configurees »,
    // « fiche liee a la selection », « verifie a l'ecran » alors que rien de cela n'etait vrai
    // dans Grist. Quand un tour a ecrit dans le document, sa reponse finale ne part qu'apres
    // app_check ; une erreur lui revient comme le resultat de son propre appel, et il repart.
    var aEcrit = false, controles = 0, MAX_CONTROLES = 2, range = false;
    // Le modele ecrit souvent son resume en meme temps que son dernier appel d'outil, puis le repete
    // mot pour mot : on ne l'affiche pas deux fois.
    var dejaDit = '';
    function direUneFois(texte) {
      var cle = String(texte || '').trim();
      if (cle && cle === dejaDit) return false;
      if (cle) dejaDit = cle;
      _say(texte || '');
      return true;
    }

    function step() {
      if (_stopped) return Promise.resolve();
      if (iter >= MAX_ITERATIONS || completions >= HARD_CAP) {
        _say("J'ai atteint la limite d'étapes pour ce tour et je m'arrête ici. Dis-moi comment continuer, ou reformule si besoin.");
        _suites(['Continuer']);
        return Promise.resolve();
      }
      completions++;

      return _appelModele(_memMessages(), _tools).then(function (raw) {
        var resp = _normResp(raw);

        // Pas de tool call -> texte final, fin de tour.
        if (!resp.toolCalls.length) {
          if (aEcrit && _aOutil('app_check')) {
            aEcrit = false;
            controles++;
            var idc = 'ctrl-' + Date.now().toString(36);
            _ligneOutil(idc, 'app_check', 'en-cours', '');
            return _execTool('app_check', {}).then(function (res) {
              var r = _jsonDe(res) || {};
              var erreurs = Array.isArray(r.erreurs) ? r.erreurs : [];
              _ligneOutil(idc, 'app_check', erreurs.length ? 'erreur' : 'fait',
                erreurs.length ? (erreurs.length + ' point(s) à corriger') : 'aucun point bloquant');
              if (erreurs.length && controles <= MAX_CONTROLES && !_stopped) {
                // La reponse n'est pas montree : elle annoncerait une fin qui n'est pas vraie.
                _memAdd({ role: 'assistant', content: resp.text || '', toolCalls: [{ id: idc, name: 'app_check', args: {} }] });
                _memAdd({ role: 'tool', toolCallId: idc, name: 'app_check', content: _stringifyResult(res) +
                  '\n\nCONTROLE AVANT LA FIN : l\'app n\'est pas finie. Corrige chaque erreur ci-dessus (dans le document ou dans le code des ecrans), puis termine. Dans ton resume, ne dis « verifie » que de ce que ce controle a passe.' });
                _activite(true, 'Corrige ce que le contrôle a trouvé…');
                return step();
              }
              var texte = resp.text || '';
              if (!erreurs.length && !range && _aOutil('app_ranger_pages')) {
                range = true;
                var idr = 'ranger-' + Date.now().toString(36);
                _ligneOutil(idr, 'app_ranger_pages', 'en-cours', '');
                _execTool('app_ranger_pages', {}).then(function (r) {
                  _ligneOutil(idr, 'app_ranger_pages', _resultatEnErreur(r) ? 'erreur' : 'fait', '');
                }).catch(function () { _ligneOutil(idr, 'app_ranger_pages', 'erreur', ''); });
              }
              if (erreurs.length) {
                texte += '\n\n**Contrôle automatique : ' + erreurs.length + ' point(s) restent à corriger.**\n'
                  + erreurs.slice(0, 8).map(function (e) { return '- ' + e; }).join('\n');
              }
              direUneFois(texte);
              _memAdd({ role: 'assistant', content: texte });
              if (_injecterFile()) return step();
            }).catch(function () {
              _ligneOutil(idc, 'app_check', 'erreur', 'contrôle impossible');
              _say(resp.text || '');
              _memAdd({ role: 'assistant', content: resp.text || '' });
            });
          }
          if (!direUneFois(resp.text || '')) {
            // deja dit et deja en memoire : rien a ajouter
            if (_injecterFile()) return step();
            return Promise.resolve();
          }
          _memAdd({ role: 'assistant', content: resp.text || '' });
          // Des messages sont arrives pendant ce tour : on les traite dans la foulee.
          if (_injecterFile()) return step();
          return Promise.resolve();
        }

        // Texte accompagnant les tool calls : le montrer AVANT d'agir (pas de silence).
        if (resp.text) direUneFois(resp.text);

        var dit = (resp.text || '').trim().slice(0, 120);
        repetitions = (dit && dit === dernierDit) ? repetitions + 1 : 0;
        dernierDit = dit;
        if (repetitions >= MAX_REPET) {
          _say("Je tourne en rond : j'annonce la meme chose sans avancer. Je m'arrete "
             + "plutot que d'epuiser le contexte. Si l'artefact est volumineux, la voie "
             + "est canvas_read(motif='...') pour n'ouvrir que la zone a modifier. "
             + "Dis-moi par quoi commencer.");
          return Promise.resolve();
        }

        // LOOP-CLOSURE : appende l'assistant porteur des tool_calls AVANT les resultats.
        _memAdd({ role: 'assistant', content: resp.text || '', toolCalls: resp.toolCalls });

        // Execute chaque outil en sequence, append chaque resultat.
        var productive = false;
        var userAnswered = false; // une carte ask_user a recu une reponse => nouveau mandat
        var chain = Promise.resolve();
        resp.toolCalls.forEach(function (tc) {
          chain = chain.then(function () {
            var name = tc.name;
            var args = tc.args || tc.arguments || {};
            // Interrompu : chaque appel annonce recoit quand meme son resultat, sinon l'API refuse la suite.
            if (_stopped) {
              _memAdd({ role: 'tool', toolCallId: tc.id, name: name, content: 'Non execute : la personne a arrete l\'agent.' });
              return;
            }
            if (name !== 'ask_user') productive = true;
            var visible = (name !== 'ask_user' && name !== 'say');
            if (name === 'ask_user') {
              var carte = args.card || args;
              if (carte && typeof carte === 'object' && !carte.id) carte.id = 'q-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
              _carteEnCours = carte && carte.id;
            }
            var accord = Promise.resolve('une-fois');
            var suppr = _suppressions(name, args);
            if (suppr.length && !_accordConversation) accord = _demanderAccord(name, suppr);
            return accord.then(function (decision) {
              if (decision === 'conversation') _accordConversation = true;
              if (decision === 'refuser') {
                if (visible) _ligneOutil(tc.id, name, 'refuse', _detailOutil(args));
                _memAdd({ role: 'tool', toolCallId: tc.id, name: name,
                          content: 'Refuse par la personne : ne supprime pas. Propose une autre facon de faire, ou demande-lui ce qu\'elle veut.' });
                return;
              }
              if (visible) _ligneOutil(tc.id, name, 'en-cours', _detailOutil(args));
              return _execTool(name, args).then(function (res) {
                if (name === 'ask_user') { userAnswered = true; _carteEnCours = null; }
                if (_ECRIT.test(name) && !_resultatEnErreur(res)) aEcrit = true;
                if (name === 'app_check') {
                  aEcrit = false;
                  // Le controle lance par l'agent lui-meme remplace celui de fin de tour : le rangement des pages
                  // qui suivait ce dernier ne se faisait donc jamais. On le fait ici, une fois, si l'app passe.
                  var rc = _jsonDe(res) || {};
                  if (!_resultatEnErreur(res) && Array.isArray(rc.erreurs) && !rc.erreurs.length && !range
                      && _aOutil('app_ranger_pages')
                      && (rc.avertissements || []).some(function (a) { return /app_ranger_pages/.test(String(a)); })) {
                    range = true;
                    var idr2 = 'ranger-' + Date.now().toString(36);
                    _ligneOutil(idr2, 'app_ranger_pages', 'en-cours', '');
                    _execTool('app_ranger_pages', {}).then(function (r) {
                      _ligneOutil(idr2, 'app_ranger_pages', _resultatEnErreur(r) ? 'erreur' : 'fait', '');
                    }).catch(function () { _ligneOutil(idr2, 'app_ranger_pages', 'erreur', ''); });
                  }
                }
                if (visible) _ligneOutil(tc.id, name, _resultatEnErreur(res) ? 'erreur' : 'fait', _detailOutil(args, res));
                _memAdd({ role: 'tool', toolCallId: tc.id, name: name, content: _stringifyResult(res) });
              }).catch(function (err) {
                if (name === 'ask_user') _carteEnCours = null;
                if (visible) _ligneOutil(tc.id, name, 'erreur', _detailOutil(args, undefined, normalizeError(err)));
                // Un echec d'outil n'arrete pas la boucle : on renvoie l'erreur au LLM.
                _memAdd({ role: 'tool', toolCallId: tc.id, name: name, content: 'Erreur outil ' + name + ' : ' + normalizeError(err) });
              });
            });
          });
        });

        return chain.then(function () {
          if (productive) { iter++; _refreshPlanFromContext(false); }  // plan live depuis le contexte reel
          // L'utilisateur vient de repondre a une carte (cadrage, validation de plan) :
          // c'est un nouveau mandat explicite. On rafraichit le budget d'etapes pour que
          // la phase de construction ne soit pas affamee par l'elicitation faite en amont
          // dans le meme tour. Un humain garde chaque ask_user, pas de boucle CPU infinie.
          if (userAnswered) { iter = 0; completions = 0; }
          _injecterFile();
          return step(); // re-complete avec les resultats en memoire
        });
      }).catch(function (err) {
        // Erreur reseau / JSON / timeout / abort -> arret propre du tour (pas de crash).
        if (_stopped) return Promise.resolve();
        _say('Erreur pendant le tour : ' + normalizeError(err));
        _suites(['Réessayer']);
        return Promise.resolve();
      });
    }

    return step()
      .then(function () { _refreshPlanFromContext(true); return _maybeCompact(); })  // plan final depuis l'etat reel
      .catch(function (e) {
        // Dernier filet : ne jamais laisser une exception s'echapper de la boucle.
        _say('Erreur inattendue : ' + normalizeError(e));
      })
      .finally(function () {
        _busy = false;
        if (_stopped && _arretDemande) { _arretDemande = false; _say('Arrêté à ta demande. Dis-moi comment continuer.'); }
        _etat();
        // Un message arrive pendant l'arret ou tout a la fin : il ouvre un nouveau tour.
        if (!_stopped && _fileUser.length) { var suite = _fileUser.join('\n\n'); _fileUser = []; userTurn(suite); }
      });
  }

  // interrompre() : arrete le tour en cours (appel au modele annule, question en attente fermee) sans
  // arreter l'agent : la conversation continue au message suivant.
  var _arretDemande = false;
  function interrompre(muet) {
    if (!_busy) return;
    _stopped = true;
    _arretDemande = !muet;
    if (_activeController) { try { _activeController.abort(); } catch (_) {} }
    if (_carteEnCours && _render() && typeof _render().closeCard === 'function') {
      try { _render().closeCard(_carteEnCours); } catch (_) {}
    }
    _activite(false);
  }

  // stop() : eteint l'agent (reglages, « Arreter l'agent ») ; un nouveau Lancer le reprend.
  function stop() {
    _stopped = true;
    if (_activeController) { try { _activeController.abort(); } catch (_) {} }
    _busy = false;
    // _stopped seul n'interrompait que le tour en cours : userTurn le remet a false
    // et le message suivant relancait l'agent comme si de rien n'etait. Le bouton
    // Arreter, lui, promet l'inverse de Lancer. On coupe donc pour de bon ; un
    // nouveau Lancer refait start(), qui reseme le contexte.
    _started = false;
    _etat();
  }

  function isBusy() { return _busy; }
  function isStarted() { return _started; }

  // ── Memoire de secours (si agent-memory.js absent) ────────────────────────
  function _fallbackMemory() {
    var _msgs = [];
    var _sys = null;
    return {
      add: function (m) { _msgs.push(m); },
      messages: function () { return (_sys ? [_sys] : []).concat(_msgs); },
      setSystem: function (t) { _sys = { role: 'system', content: t }; },
      setDoc: function () {},
      compactIfNeeded: function () { return Promise.resolve(); }
    };
  }

  // ── Expose ────────────────────────────────────────────────────────────────
  window.HarnessAgent = {
    start: start,
    userTurn: userTurn,
    interrompre: interrompre,
    nouvelleConversation: nouvelleConversation,
    stop: stop,
    isBusy: isBusy,
    isStarted: isStarted,
    // Sous-agents specialistes (WS0) : reutilisent les prompts de roles du core.
    askSpecialist: _askSpecialist,
    askSpecialistsParallel: _askSpecialistsParallel,
    // Constantes exposees pour reglage/diagnostic depuis le panneau de config.
    MAX_ITERATIONS: MAX_ITERATIONS,
    TIMEOUT_MS: TIMEOUT_MS,
    SYSTEM_PROMPT: SYSTEM_PROMPT
  };
})();
