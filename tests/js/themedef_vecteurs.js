// Rejoue les 142 vecteurs de lecture du kit sur la copie du lecteur (theme/themedef.js), avec la MEME liste
// d'ecarts voulus que Form Builder : la copie doit rendre exactement ce que rend l'original.
'use strict';
const path = require('path');
const T = require(path.join(__dirname, '../../theme/themedef.js'));
const V = require(path.join(__dirname, '../fixtures/themedef-lecteur.vecteurs.json'));
const ECARTS = ['sans-resolu', 'sans-resolu-sombre', 'resolu-objet-vide', 'resolu-texte', 'resolu-modes-tableau',
  'resolu-mode-clair-seul-lu-en-sombre', 'resolu-valeurs-tableau', 'resolu-null', 'resolu-modes-null', 'resolu-mode-null',
  'resolu-valeurs-null', 'sombre-explicite-lu-en-clair-sans-resolu', 'sombre-explicite-contraste', 'mode-invalide-auto',
  'mode-invalide-majuscule'].sort();
function contenuDe(v) {
  if (!v.remplir) return v.contenu;
  return JSON.parse(JSON.stringify(v.contenu).replace('{{REMPLIR}}', v.remplir.caractere.repeat(v.remplir.fois)));
}
function apiDe(c) {
  const estTable = Array.isArray(c) || (c !== null && typeof c === 'object');
  let colonnes = null;
  if (Array.isArray(c)) {
    colonnes = { id: [], cle: [], themedef: [], actif: [], version: [] };
    c.forEach((l) => Object.keys(colonnes).forEach((k) => colonnes[k].push(l[k])));
  } else if (c !== null && typeof c === 'object') colonnes = c;
  return { listTables: async () => (estTable ? ['Theme_document'] : []), fetchTable: async () => colonnes };
}
(async () => {
  const desaccords = [];
  for (const v of V.lectures) {
    const r = await T.charger(apiDe(contenuDe(v)), { mode: v.mode === undefined ? 'clair' : v.mode });
    if (!!r.theme !== v.attendu.applique) desaccords.push(v.id);
  }
  desaccords.sort();
  console.log(JSON.stringify({ lectures: V.lectures.length, desaccords, attendus: ECARTS }));
})();
