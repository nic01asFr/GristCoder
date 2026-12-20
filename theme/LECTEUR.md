# Lecteur de ThemeDef

`themedef.js`, `theme.js`, `theme-instance.js` et `derivation-valeurs.js` sont des **copies sans
modification** du lecteur de Form Builder (`Widgets-Grist/projects/grist_forms/shared/`), lui-même
aligné sur le contrat du kit (ThemeDef 1.0, `kit-theme/0.1`). Ne pas les modifier ici : pour les mettre à
jour, recopier les quatre fichiers et rejouer `tests/test_themedef.py` (vecteurs de lecture du kit).

GristCoder s'en sert en hôte : il lit la table `Theme_document` du document, résout le thème actif
pour le clair et le sombre, et pose les variables `--kit-*` obtenues dans le socle de chaque écran. Il ne
crée ni n'écrit jamais la table. Sans thème actif, les écrans gardent le thème maison.
