# Le pont Grist — contrat pour un artefact

> Unité canonique. Ce document fait foi sur ce qu'un artefact peut tenir pour acquis.
> Les documents plus anciens de l'écosystème (`Widgets Grist/skills/bridge.md` et
> `data-conversion.md`, 11 février 2026) décrivent l'état d'avant les helpers : ils
> restent justes sur `fetchTable`, mais suivre leur voie manuelle aujourd'hui revient
> à réécrire ce que le pont fournit — et à retomber dans le piège décrit plus bas.

## Lire une table

`grist.docApi.loadTable(t)` renvoie **un tableau de lignes** : `[{id, Colonne, …}]`, prêt
pour `rows.map(…)`.

```js
const lignes = await grist.docApi.loadTable('Employes');
hote.innerHTML = lignes.map(l => `<tr><td>${grist.util.esc(l.Nom)}</td></tr>`).join('');
```

Ce n'est **pas** une enveloppe indexée par le nom de la table. `resultat.Employes`
vaut `undefined` — et un `|| []` derrière transforme la faute en écran vide sans la
moindre erreur. C'est la faute la plus coûteuse observée : cinq artefacts sur six
affichaient des zéros, sans exception, sans trace.

Le tableau renvoyé se laisse néanmoins demander `.Employes` : il se retourne lui-même
et l'écrit dans la console, que le diagnostic de rendu remonte à l'agent. Le rendu est
sauvé, la source reste à corriger.

`grist.docApi.fetchTable(t)` existe toujours et reste colonnaire — `{id: [...], Col: [...]}` —
quand c'est cette forme qu'on veut.

## Écrire

```js
await grist.docApi.addRow('Demandes', {Employe: 3, Jours: 5});
await grist.docApi.updateRow('Demandes', 12, {Statut: 'approuve'});
await grist.docApi.deleteRow('Demandes', 12);
```

Chacun construit la bonne UserAction **et renvoie la liste à jour** : une écriture est
suivie d'un rendu sans second aller-retour. `applyAndFetch(actions, table)` fait de même
pour des actions écrites à la main.

Depuis un navigateur, utiliser `BulkAddRecord` — jamais `BulkAddOrReplaceRecord`, que
Grist refuse dans ce contexte (`not controlled`).

## Convertir — `grist.util`

| fonction | ce qu'elle évite |
|---|---|
| `toRows(d)` | réécrire la conversion colonnaire → objets |
| `toDate(ts)` / `fromDate(d)` | **Grist stocke les dates en SECONDES** — la valeur brute affiche `1704067200` au lieu d'une date |
| `dateISO(s)` / `dateTexte(s)` / `aujourdhui()` | une colonne **Date** est aussi en secondes, à minuit UTC : jamais des jours (`20630` s'affiche 1970-01-01 dans Grist) |
| `refIds(l)` / `toRefList(a)` | une RefList est préfixée `'L'` ; la traiter en tableau nu écrit une valeur invalide |
| `esc(t)` | une valeur de cellule placée dans `innerHTML` fait du contenu du document du code |

`addRow` et `updateRow` lisent le type de chaque colonne et convertissent ce qu'un formulaire renvoie :
`'2027-01-15'` vers une Date, `'2'` (la valeur d'un `<select>`) vers la référence 2, `''` vers une référence
vide, `'12,5'` vers 12.5. Écris donc la valeur du champ telle quelle ; une conversion faite à la main en jours
est rattrapée et signalée dans la console.

## Qui regarde l'écran — `grist.user`

`grist.user` vaut `{id, email, nom}` pour l'utilisateur Grist connecté.

N'écris **jamais** un identifiant en dur pour désigner « l'utilisateur courant » : un
`const employeId = 1` montre la première ligne de la table à tout le monde. Rapproche
`grist.user.id` (ou l'e-mail quand il est disponible) d'une colonne de ta table de
personnes, et prévois le cas où la correspondance échoue — un message clair plutôt
qu'une ligne au hasard.

C'est de l'**affichage**. La véritable application des droits passe par les règles
d'accès Grist, évaluées côté serveur, où `user.Email` et `user.Access` sont disponibles ;
le widget ne reçoit déjà que les lignes que l'utilisateur a le droit de voir.

## Le style

Un plancher visuel est injecté dans chaque artefact — police, marges, tableau lisible,
boutons et champs corrects. Il est écrit entièrement en `:where()`, donc de spécificité
**nulle** : la moindre règle de l'artefact l'emporte. Il évite le HTML nu, il ne
remplace pas une identité visuelle.

Il pose aussi les **variables du design system**, en clair et en sombre : `--kit-fond`,
`--kit-surface`, `--kit-surface-2`, `--kit-texte`, `--kit-texte-2`, `--kit-bord`,
`--kit-bord-champ`, `--kit-accent`, `--kit-accent-fond`, `--kit-action`,
`--kit-action-texte`, `--kit-ok`, `--kit-attention`, `--kit-alerte`, `--kit-info` (et leurs
`-fond`), `--kit-focus` ; la forme `--rayon-petit|moyen|grand` ; les polices `--ff-texte`,
`--ff-titre`. Un artefact qui écrit `var(--kit-accent)` plutôt que `#3e5de7` prend le thème
— et le prendra encore quand il changera, ou quand le document aura le sien.

Trois planchers à tenir : texte de 14 px au moins, cibles de 44 px au moins, et jamais la
couleur seule pour dire un état (un mot ou une icône l'accompagne). Le DSFR reste possible
pour un site de l'État, s'il est demandé (voir `docs/artefacts`).

Le thème du document passe avant le thème maison : quand la table `Theme_document` a une ligne
active (ThemeDef 1.0), le plancher pose **ses** valeurs à la place. Ne fixe donc jamais une couleur, une
police ou un mode dans un écran : écris `var(--kit-…)`, laisse `font-family` au plancher, et l'écran
suivra le document, le mode sombre et les réglages de la personne. N'ajoute aucune valeur de repli
dans `var()` : le plancher pose toujours les variables.

## Confirmer, relier — `grist.ui`

`const ok = await grist.ui.confirmer('Supprimer « Fuite toiture » ?', { oui: 'Supprimer', danger: true })`
ouvre une confirmation dans l'écran, au design system et au clavier (Échap = non). N'utilise jamais
`confirm()` ni `alert()` : ce sont des boîtes du navigateur, hors thème, qui bloquent la page.

Le socle relie chaque `<label>` à son champ (attribut `for`) quand l'écran ne l'a pas fait : le lecteur
d'écran annonce alors le libellé. Écris quand même `<label for="titre">` et `id="titre"`.

Une fenêtre de saisie posée sur un fond qui la ferme au clic ne se ferme que si `event.target` est le fond
lui-même : sinon le premier clic dans le formulaire (une liste, une date, le bouton) la ferme avant l'envoi.

## Prouver qu'une saisie marche — `app_essai`

Un écran qui écrit n'est fini qu'après un vrai essai : `app_essai` joue les gestes d'une personne (ouvrir
le formulaire, remplir chaque champ par son libellé, choisir dans les listes, cliquer « Créer », voir le
résultat), puis `grist_sql` relit la ligne écrite (références en entiers, dates en secondes) avant qu'on la
retire. `app_check` échoue tant qu'un écran de saisie n'a pas réussi d'essai depuis sa dernière modification.

Un bouton répété sur chaque ligne (« Modifier », « Suppr. ») se désigne avec la ligne :
`{action: 'cliquer', cible: 'Suppr.', dans: 'ESSAI'}`. Sans `dans`, l'essai refuse de deviner.

Une fiche liée à la sélection n'affiche rien tant qu'aucune ligne n'est choisie : on lui donne la ligne
avec `ligne: {table: 'Batiments', id: 2}` ; elle la reçoit par `grist.onRecord` comme si on l'avait
choisie dans la grille. Ne pas chercher à cliquer dans la grille Grist : elle est hors de l'écran.

## Ce que la personne peut régler — `grist.reglages`

L'apparence se règle **dans Coder**, avec le panneau **Apparence** (menu du widget), jamais dans une
page d'app en service : ses utilisateurs voient l'écran tel qu'il a été réglé, sans bouton ni panneau de
construction. Le panneau donne les couleurs (comme Grist, clair, sombre) et la taille d'affichage, sur
cet appareil. L'écran n'a rien à faire pour cela, et ne doit pas réécrire ces réglages.

L'écran peut **déclarer** en plus ce qui lui est propre et qui mérite d'être réglé : les colonnes
affichées, les blocs visibles, un libellé, un tri par défaut. Le même panneau le propose dans Coder ;
c'est gardé avec l'écran (colonne `Reglages` de la table Artefacts) et appliqué dans chaque page qui
l'affiche.

```js
const r = await grist.reglages.declarer([
  { id: 'colonnes', type: 'choix-multiple', libelle: 'Colonnes affichées',
    options: [{ id: 'Batiment', libelle: 'Bâtiment' }, { id: 'Technicien', libelle: 'Technicien' }, { id: 'Cout', libelle: 'Coût' }],
    defaut: ['Batiment', 'Technicien'] },
  { id: 'retards', type: 'interrupteur', libelle: 'Afficher les retards en tête', defaut: true },
  { id: 'titre', type: 'texte', libelle: 'Titre de l\'écran', defaut: 'Interventions' },
  { id: 'tri', type: 'choix', libelle: 'Trier par', options: ['Date prévue', 'Urgence'], defaut: 'Date prévue' }
]);
// r.colonnes, r.retards, r.titre, r.tri : les valeurs en cours. L'écran est redessiné quand elles changent.
```

Quatre types : `interrupteur`, `choix`, `choix-multiple`, `texte` ; douze réglages au plus. Déclare
seulement ce qu'un utilisateur voudrait vraiment changer, jamais la couleur ni la police.

Pas d'emoji, ni dans les écrans ni dans les cartes du wizard : des icônes SVG au trait
(`stroke="currentColor"`, elles prennent la couleur du texte et du thème) ou un mot. Dans une
carte de choix, `icon` est un nom : `taches`, `carte`, `formulaire`, `tableau`, `liste`,
`calendrier`, `personnes`, `stock`, `document`, `reglages`, `projet`, `libre` ; tout autre
texte n'est pas affiché.
