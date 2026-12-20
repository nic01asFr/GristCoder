---
name: gristcoder
description: "Grist Coder construit une application métier dans un document Grist : tables, écrans et logique, par un agent IA guidé. Serveur MCP libre, auto-hébergé."
---

# Grist Coder

Un document Grist devient une application métier complète (tables, interfaces, logique, intégrations), construite par l'IA, et qui continue de tourner quand le serveur s'arrête.

Version 6.0. Généré depuis `site/vitrine.json` et le code du serveur (OUTILS_META) : ne pas modifier à la main.

## Interfaces

- ce skill : disponible.
- serveur MCP : disponible (streamable-http, protocole 2026-07-28, point d'accès /mcp).
- ligne de commande : non disponible.
- page WebMCP : non disponible.
- page de présentation : disponible (https://nic01asfr.github.io/GristCoder/).

## Consignes

- Appeler d'abord sessions_list, puis lire la ressource ou le plan que sa réponse indique (_next).
- Cadrer avant de construire : poser les questions par canvas_wizard, puis faire valider le plan par la personne (carte de confirmation) avant toute écriture.
- Vérifier les actions Grist par grist_validate avant grist_apply ; les champs JSON des métadonnées restent des chaînes.
- Avant d'annoncer une app finie : essayer chaque saisie par app_essai, puis appeler app_check.
- Une suppression demande l'accord de la personne, qui voit la ligne visée.
- Un écran publié par artefact_publish ne référence jamais le serveur : il doit tourner sans lui.

## Limites

- Chaque outil agit avec les droits de la personne : jeton du widget ouvert dans le document, ou clé API Grist du client MCP.
- Un jeton de session (gc-) n'agit que sur son propre document ; avec plusieurs documents ouverts, passer token= à chaque appel.
- Les outils d'écran (canvas_*, app_essai) demandent le widget ouvert sur le document : sans lui, ils répondent par une erreur.
- L'apparence se règle dans Coder par la personne ; aucun outil ne la change.

## Outils

### configurer

- `sessions_list` : Lister les documents ouverts ; n'écrit rien.
- `session_open` : Ouvrir une session sur un document ; n'écrit rien.
- `session_select` : Choisir la session courante ; n'écrit rien.
- `session_info` : Résumer la session ; n'écrit rien.
- `grist_webhooks` : Gérer les webhooks ; peut écraser ou supprimer.

### creer

- `grist_doc_create` : Créer un document Grist ; écrit sans rien détruire.
- `artefact_init` : Préparer la table des écrans ; écrit sans rien détruire.
- `canvas_select` : Choisir l'écran ; n'écrit rien.
- `canvas_write` : Écrire l'écran ; peut écraser ou supprimer.
- `canvas_type` : Changer le type de l'écran ; écrit sans rien détruire.

### structurer

- `grist_validate` : Vérifier des actions avant écriture ; n'écrit rien.
- `grist_apply` : Appliquer des actions Grist ; peut écraser ou supprimer.
- `grist_view_create` : Créer une page ; écrit sans rien détruire.
- `grist_view_add_widget` : Ajouter un widget à une page ; écrit sans rien détruire.
- `grist_section_configure` : Configurer une vue ; écrit sans rien détruire.
- `app_ranger_pages` : Ranger les pages ; écrit sans rien détruire.

### editer

- `canvas_patch` : Modifier un fragment de l'écran ; peut écraser ou supprimer.
- `grist_records_add` : Ajouter des lignes ; écrit sans rien détruire.
- `grist_records_patch` : Modifier des lignes ; peut écraser ou supprimer.
- `grist_upsert` : Écrire des lignes par clé ; peut écraser ou supprimer.

### recolter

- `canvas_wizard` : Poser une carte de cadrage ; n'écrit rien.
- `canvas_wizard_close` : Fermer une carte ; n'écrit rien.
- `wait_for_chat` : Attendre un message de la personne ; n'écrit rien.

### presenter

- `chat_reply` : Répondre dans le chat du widget ; écrit sans rien détruire.
- `plan_update` : Mettre à jour le plan du projet ; écrit sans rien détruire.
- `canvas_context_update` : Afficher une carte de contexte ; écrit sans rien détruire.

### exploiter

- `savoir_faire` : Consulter le savoir-faire ; n'écrit rien.
- `subagent_call` : Consulter un spécialiste ; n'écrit rien.
- `grist_schema` : Lire la structure du document ; n'écrit rien.
- `grist_records` : Lire des lignes ; n'écrit rien.
- `grist_sql` : Interroger les données (SQL) ; n'écrit rien.
- `grist_views_list` : Lister les pages ; n'écrit rien.
- `canvas_read` : Lire le code de l'écran ; n'écrit rien.
- `canvas_screenshot` : Capturer l'écran ; n'écrit rien.

### traiter

- `canvas_exec` : Exécuter le code Python de l'écran ; écrit sans rien détruire.
- `app_essai` : Essayer l'écran par de vrais gestes ; peut écraser ou supprimer.
- `app_check` : Contrôler l'app ; n'écrit rien.

### publier

- `artefact_publish` : Publier l'écran dans le document ; écrit sans rien détruire.

Non couvert : personnaliser.
