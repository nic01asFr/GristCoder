#!/usr/bin/env node
/**
 * La vitrine : ce que le dépôt montre à quelqu'un qui arrive.
 *
 * Le README s'adresse à qui va installer le serveur. Rien, jusqu'ici, ne
 * présentait le produit — et la page GitHub ne montrait qu'un mur de 800 lignes
 * de documentation technique.
 *
 * RIEN N'EST ÉCRIT À LA MAIN. `site/dist/**` est régénéré depuis `vitrine.json`
 * et depuis le code du serveur ; ce script est le seul écrivain autorisé. C'est
 * la leçon d'un manifeste voisin, édité une fois à la main et parti en URLs
 * fictives que personne n'a vues pendant des semaines.
 *
 * COROLLAIRE QUI COMMANDE `inventaire()` : le nombre d'outils MCP n'est pas
 * recopié dans le JSON. Il est relu dans `grist_coder.py` à chaque génération,
 * parce que la version recopiée dérive toujours — au moment d'écrire ces lignes,
 * le README annonçait 34 outils et la docstring 32, pour 35 réellement exposés.
 *
 * LA CHARTE EST UNE DONNÉE, PAS DU CODE. La page suit le design system maison :
 * polices et forme par `theme/maison.css` (copiée avec la page), couleurs par
 * `vitrine.json.theme` (clair et sombre, rôles du gabarit commun des vitrines) ;
 * ce fichier ne connaît aucune couleur en dur. Service hébergé par Grist : la
 * couleur du service est la principale, le bleu de la marque reste dans le carré.
 * Ordre de lecture du registre « métier » : promesse, aperçu, usages, capacités,
 * parcours, puis démarrer et à savoir.
 *
 * Usage : node site/generate.mjs
 */
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.join(__dirname, "..");
const VITRINE = path.join(__dirname, "vitrine.json");
const DIST = path.join(RACINE, "docs");
const SERVEUR = path.join(RACINE, "grist_coder.py");
const PROTOCOLE = path.join(RACINE, "gristcoder", "protocole.py");
const ORIGINE = "https://nic01asfr.github.io";

/* ------------------------------------------------------------------ */
/* Lecture et validation                                               */
/* ------------------------------------------------------------------ */

export function echapper(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CHAMPS_LANGUE = ["nom", "titreHero", "titrePage", "pitch", "description", "tags", "libelles", "points", "produit"];
const CHAMPS_THEME = ["pack", "clair", "sombre", "marque"];
/** Rôles de couleur d'une vitrine, par mode : ceux du gabarit commun des vitrines du design system maison. */
export const ROLES = ["fond", "surface", "douce", "ligne", "encre", "second", "accent", "surAccent", "accentTexte", "accentFond", "bleu", "attention", "attentionFond"];

export function chargerVitrine(fichier = VITRINE) {
  const v = JSON.parse(fs.readFileSync(fichier, "utf8"));
  for (const k of ["theme", "base", "depot", "langues", "mcp", "distribution", "hub"]) {
    if (v[k] == null) throw new Error(`vitrine.json : champ requis manquant : ${k}`);
  }
  for (const k of ["installScript", "image", "helmRepo"]) {
    if (!v.distribution[k]) throw new Error(`vitrine.json : distribution.${k} requis`);
  }
  for (const [code, l] of Object.entries(v.langues)) {
    if (!l.sspcloud?.etapes?.length) {
      throw new Error(`vitrine.json : langues.${code}.sspcloud.etapes requis`);
    }
  }
  for (const k of CHAMPS_THEME) {
    if (!v.theme[k]) throw new Error(`vitrine.json : champ requis manquant : theme.${k}`);
  }
  for (const mode of ["clair", "sombre"]) {
    for (const r of ROLES) {
      if (!/^#[0-9a-fA-F]{6}$/.test(v.theme[mode][r] || "")) throw new Error(`vitrine.json : theme.${mode}.${r} doit être une couleur #RRGGBB`);
    }
  }
  if (!v.langues.fr) throw new Error("vitrine.json : la langue fr est obligatoire (page par défaut)");
  for (const [code, l] of Object.entries(v.langues)) {
    for (const k of CHAMPS_LANGUE) {
      if (l[k] == null || (Array.isArray(l[k]) && l[k].length === 0)) {
        throw new Error(`vitrine.json : champ requis manquant ou vide : langues.${code}.${k}`);
      }
    }
    if (!l.produit?.sequence?.length) {
      throw new Error(`vitrine.json : langues.${code}.produit.sequence requis`);
    }
  }
  return v;
}

/* ------------------------------------------------------------------ */
/* Ce que le code dit de lui-même                                      */
/* ------------------------------------------------------------------ */

/**
 * Compte les entrées d'une liste Python de premier niveau (`NOM = [ ... ]`).
 *
 * On suit la profondeur de crochets pour délimiter le bloc, puis on compte les
 * ouvertures d'entrée en tête de ligne — c'est la seule chose stable dans ce
 * fichier de 8 000 lignes, et ça évite d'y importer un parseur.
 */
export function compterEntrees(source, nom, motif) {
  const lignes = source.split(/\r?\n/);
  const debut = lignes.findIndex((l) => l.startsWith(`${nom} = [`));
  if (debut === -1) throw new Error(`grist_coder.py : liste ${nom} introuvable`);
  let profondeur = 0;
  let n = 0;
  for (let i = debut; i < lignes.length; i += 1) {
    const l = lignes[i];
    profondeur += (l.match(/\[/g) || []).length - (l.match(/\]/g) || []).length;
    if (motif.test(l)) n += 1;
    if (profondeur === 0 && i > debut) break;
  }
  // Un zéro signifierait que le format du source a changé sous nos pieds. Mieux
  // vaut casser la génération que publier une page qui annonce « 0 outil ».
  if (n === 0) throw new Error(`grist_coder.py : aucune entrée trouvée dans ${nom}`);
  return n;
}

export function inventaire(fichier = SERVEUR) {
  const src = fs.readFileSync(fichier, "utf8");
  const version = src.match(/MCP Server v([\d.]+)/)?.[1];
  if (!version) throw new Error("grist_coder.py : version introuvable dans la docstring");
  return {
    version,
    outils: compterEntrees(src, "TOOLS", /^\s{4}\{"name":/),
    prompts: compterEntrees(src, "PROMPTS", /^\s{4}\{"name":/),
    ressources:
      compterEntrees(src, "STATIC_RESOURCES", /^\s{4}\{"uri/) +
      compterEntrees(src, "RESOURCE_TEMPLATES", /^\s{4}\{"uriTemplate/),
  };
}

/**
 * La date de mise à jour se lit dans l'historique git, jamais dans `new Date()` :
 * une date générée daterait d'aujourd'hui une page qui n'a pas bougé depuis des
 * mois. En CI, cela suppose `fetch-depth: 0`, sans quoi il n'y a pas d'historique.
 */
export function dateMaj(racine = RACINE) {
  try {
    const d = execFileSync("git", ["log", "-1", "--format=%cI", "--", "grist_coder.py"], {
      cwd: racine,
      encoding: "utf8",
    }).trim();
    return d ? d.slice(0, 10) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Blocs                                                               */
/* ------------------------------------------------------------------ */

function blocTete(v, code, l, inv) {
  const url = `${ORIGINE}${v.base}${code === "fr" ? "" : `${code}/`}`;
  const image = v.captures?.[0] ? `${ORIGINE}${v.base}${v.captures[0].fichier}` : "";
  const alternes = Object.keys(v.langues)
    .map((c) => {
      const u = `${ORIGINE}${v.base}${c === "fr" ? "" : `${c}/`}`;
      return `<link rel="alternate" hreflang="${c}" href="${echapper(u)}">`;
    })
    .join("\n  ");
  const hub = v.hub;
  const hubLangue = `${hub.url}${code === "fr" ? "" : `${code}/`}`;
  const [il, ih] = v.captures?.[0] ? taillePng(path.join(DIST, v.captures[0].fichier)) : [];
  const auteur = { "@type": "Person", name: v.auteur, url: hub.url };
  // Le graphe relie la vitrine au hub : l'application fait partie du site nic01asFr, le fil d'Ariane
  // reprend celui du hub (accueil, famille, projet), et la fiche du hub est une autre page du même projet.
  const jsonld = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "SoftwareApplication",
        "@id": `${url}#application`,
        name: l.nom,
        description: l.description,
        abstract: l.pitch,
        inLanguage: code,
        applicationCategory: "BusinessApplication",
        applicationSubCategory: "Model Context Protocol server",
        operatingSystem: "Linux, macOS, Windows",
        softwareVersion: inv.version,
        url,
        image: image || undefined,
        screenshot: v.captures.map((c) => `${ORIGINE}${v.base}${c.fichier}`),
        featureList: l.points.map((p) => p.titre),
        codeRepository: v.depot,
        license: "https://opensource.org/licenses/MIT",
        isAccessibleForFree: true,
        author: auteur,
        isPartOf: { "@type": "WebSite", name: hub.nom, url: hub.url },
        sameAs: [v.depot, `${hubLangue}${hub.fiche}`],
        offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: hub.nom, item: hubLangue },
          { "@type": "ListItem", position: 2, name: hub.famille.nom, item: `${hubLangue}${hub.famille.chemin}` },
          { "@type": "ListItem", position: 3, name: l.nom, item: url },
        ],
      },
    ],
  };
  // Le littéral fermant de script est coupé : ce fichier n'est pas du HTML, mais
  // la maison coupe partout, pour qu'un copier-coller vers un gabarit ne tronque rien.
  const script = `<script type="application/ld+json">${JSON.stringify(jsonld)}</` + `script>`;
  return `  <link rel="canonical" href="${echapper(url)}">
  ${alternes}
  <link rel="alternate" hreflang="x-default" href="${echapper(ORIGINE + v.base)}">
  <meta name="theme-color" media="(prefers-color-scheme: light)" content="${echapper(v.theme.clair.fond)}">
  <meta name="theme-color" media="(prefers-color-scheme: dark)" content="${echapper(v.theme.sombre.fond)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${echapper(v.hub.nom)}">
  <meta property="og:locale" content="${code === "fr" ? "fr_FR" : "en_US"}">
  <meta property="og:url" content="${echapper(url)}">
  <meta property="og:title" content="${echapper(l.titrePage)}">
  <meta property="og:description" content="${echapper(l.description)}">
  ${image ? `<meta property="og:image" content="${echapper(image)}">
  <meta property="og:image:alt" content="${echapper(v.captures[0][code] || "")}">${il ? `
  <meta property="og:image:width" content="${il}">
  <meta property="og:image:height" content="${ih}">` : ""}
  <meta name="twitter:image" content="${echapper(image)}">` : ""}
  <meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">
  <meta name="twitter:title" content="${echapper(l.titrePage)}">
  <meta name="twitter:description" content="${echapper(l.description)}">
  <link rel="alternate" type="text/plain" href="llms.txt" title="llms.txt">
  ${script}`;
}

/**
 * La marque maison : le carré à quatre briques, trois bleues, le coin à la couleur du service ;
 * puis la signature et le nom du service. Les couleurs viennent des variables posées par le thème.
 */
function blocMarque(t, hubUrl, titre) {
  const brique = (x, y, remplissage, extra = "") =>
    `<rect x="${x}" y="${y}" width="8" height="8" rx="1.5" fill="${remplissage}"${extra}/>`;
  const carre = `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">${brique(1, 1, "var(--v-accent)")}${brique(11, 1, "var(--v-bleu)")}${brique(1, 11, "var(--v-bleu)")}${brique(11, 11, "var(--v-bleu)", ' opacity=".55"')}</svg>`;
  return `<span class="marque"><a class="signature" href="${echapper(hubUrl)}" title="${echapper(titre)}">${carre}<span>${echapper(t.marque.signature)}</span></a><b>${echapper(t.marque.libelle)}</b></span>`;
}

function blocSecurite(l) {
  const s = l.securite;
  if (!s?.items?.length) return "";
  return `<section class="bande alt" id="securite">
  <div class="wrap">
    ${surtitre(s.surtitre, "bleu")}
    <h2>${echapper(s.titre)}</h2>
    <p class="accroche">${echapper(s.chapo)}</p>
    <div class="garde-grid">
${s.items
  .map(
    (x) => `      <article>
        <h3>${echapper(x.titre)}</h3>
        <p>${echapper(x.texte)}</p>
      </article>`
  )
  .join("\n")}
    </div>
  </div>
</section>`;
}

/** Le surtitre coloré des sections — repris de la présentation Grist de La Suite. */
function surtitre(texte, variante = "") {
  if (!texte) return "";
  return `<p class="surtitre${variante ? ` ${variante}` : ""}">${echapper(texte)}</p>`;
}

function blocInventaire(v, l, inv) {
  const m = v.mcp;
  const chiffres = [
    { valeur: String(inv.outils), libelle: l.libelles.inventaireOutils },
    { valeur: String(inv.prompts), libelle: l.libelles.inventairePrompts },
    { valeur: String(inv.ressources), libelle: l.libelles.inventaireRessources },
    { valeur: `v${inv.version}`, libelle: m.transport },
  ];
  const clients = m.clients
    .map(
      (c) => `      <article>
        <h3>${echapper(c.nom)}</h3>
        <pre><code>${echapper(c.code)}</code></pre>
      </article>`
    )
    .join("\n");
  return `<section class="bande" id="mcp">
  <div class="wrap">
    ${surtitre(l.libelles.surtitreMcp)}
    <h2>${echapper(l.libelles.inventaireTitre)}</h2>
    <div class="chiffres">
${chiffres.map((c) => `      <div><strong>${echapper(c.valeur)}</strong><span>${echapper(c.libelle)}</span></div>`).join("\n")}
    </div>
    <p class="note">${echapper(l.libelles.inventaireNote)}</p>
    <dl class="ident">
      <dt>${echapper(l.libelles.identifiant)}</dt><dd><code>${echapper(m.identifiant)}</code></dd>
      <dt>Transport</dt><dd><code>${echapper(m.transport)}</code>, ${echapper(m.spec)}, ${echapper(l.libelles.sur)} <code>${echapper(m.endpoint)}</code></dd>
      <dt>Image</dt><dd><code>${echapper(m.image)}</code></dd>
    </dl>
    <div class="clients">
${clients}
    </div>
  </div>
</section>`;
}

function blocPoints(l) {
  return `<ul class="points">
${l.points.map((p) => `      <li><b>${echapper(p.titre)}</b><span>${echapper(p.texte)}</span></li>`).join("\n")}
    </ul>`;
}

function blocCaptures(v, code, l) {
  if (!v.captures?.length) return "";
  // La première capture est l'image principale, dans le haut de page ; la galerie montre les autres.
  // La page francaise est a la racine du site, les autres langues un cran plus bas.
  const vers = code === "fr" ? "" : "../";
  return `<section class="bande alt" id="captures">
  <div class="wrap">
    ${surtitre(l.libelles.surtitreCaptures)}
    <h2>${echapper(l.libelles.captures)}</h2>
    <div class="shots">
${v.captures
  .slice(1)
  .map(
    (c) => `      <figure>
        <img src="${echapper(vers + c.fichier)}" alt="${echapper(c[code] || "")}" loading="lazy">
        <figcaption>${echapper(c[code] || "")}</figcaption>
      </figure>`
  )
  .join("\n")}
    </div>
  </div>
</section>`;
}

/** Largeur et hauteur d'un PNG, lues dans son en-tête (réserve la place de l'image avant son chargement). */
function taillePng(fichier) {
  try {
    const b = fs.readFileSync(fichier);
    return b.toString("ascii", 12, 16) === "IHDR" ? [b.readUInt32BE(16), b.readUInt32BE(20)] : [];
  } catch {
    return [];
  }
}

/** L'image principale : la capture qui présente le service au mieux (la première de la liste), avec sa légende. */
function blocImagePrincipale(v, code) {
  const c = v.captures?.[0];
  if (!c) return "";
  const vers = code === "fr" ? "" : "../";
  const [l, h] = taillePng(path.join(DIST, c.fichier));
  return `<figure class="hero-image">
        <img src="${echapper(vers + c.fichier)}" alt="${echapper(c[code] || "")}"${l ? ` width="${l}" height="${h}"` : ""}>
        <figcaption>${echapper(c[code] || "")}</figcaption>
      </figure>`;
}

function blocFonctionnalites(l) {
  const f = l.fonctionnalites || [];
  if (!f.length) return "";
  return `<section class="bande" id="fonctionnalites">
  <div class="wrap">
    ${surtitre(l.libelles.surtitreFonctionnalites)}
    <h2>${echapper(l.titreFonctionnalites)}</h2>
    <div class="feat-list">
${f
  .map(
    (x) => `      <article>
        <h3>${echapper(x.titre)}</h3>
        <p>${echapper(x.texte)}</p>
        ${x.pourQui ? `<p class="pour-qui">${echapper(x.pourQui)}</p>` : ""}
      </article>`
  )
  .join("\n")}
    </div>
  </div>
</section>`;
}

function blocSspcloud(v, l) {
  const s = l.sspcloud;
  const d = v.distribution;
  const cmd = `curl -sL ${d.installScript} | bash`;
  const opt = `# optionnel : OWNER_UID=<id Grist> LLM_API_KEY=... ${cmd}`;
  return `<section class="bande" id="sspcloud">
  <div class="wrap">
    ${surtitre(l.libelles.surtitreSspcloud)}
    <h2>${echapper(s.titre)}</h2>
    <p class="accroche">${echapper(s.chapo)}</p>
    <ol class="sequence">
${s.etapes
  .map(
    (x, i) =>
      `      <li><span class="n">${i + 1}</span><div><b>${echapper(x.titre)}</b><p>${echapper(x.texte)}</p></div></li>`
  )
  .join("\n")}
    </ol>
    <h3>${echapper(s.commandeTitre)}</h3>
    <pre><code>${echapper(cmd)}</code></pre>
    <p class="note">${echapper(opt)}</p>
    <p class="note">${echapper(s.noteImage)} <code>${echapper(d.image)}:&lt;version&gt;</code> (voir <a href="${echapper(v.depot)}">GitHub Packages</a>).</p>
    <p class="note">${echapper(s.noteHelm)} <code>${echapper(d.helmRepo)}</code></p>
    <p class="note"><a href="${echapper(d.chartDoc || v.depot)}">${echapper(l.libelles.lienSspcloud)} (chart Helm)</a></p>
  </div>
</section>`;
}

/**
 * Le parcours en images : un carrousel d'étapes, chaque étape une capture réelle et son texte.
 * Sans script, la piste défile au doigt ou au clavier et les numéros sont des ancres ; le script
 * ajoute les boutons précédent / suivant et suit l'étape visible.
 */
function blocSequence(l, code) {
  const produit = l.produit;
  const vers = code === "fr" ? "" : "../";
  const n = produit.sequence.length;
  const nav = produit.sequence
    .map((s, i) => `<li><a href="#etape-${i + 1}"${i === 0 ? ' aria-current="step"' : ""}><span class="n">${i + 1}</span><span class="t">${echapper(s.titre)}</span></a></li>`)
    .join("");
  const diapos = produit.sequence
    .map((s, i) => {
      const [lg, h] = s.image ? taillePng(path.join(DIST, s.image)) : [];
      const img = s.image
        ? `<img src="${echapper(vers + s.image)}" alt="${echapper(s.titre)}"${lg ? ` width="${lg}" height="${h}"` : ""} loading="lazy">`
        : "";
      return `      <figure class="diapo" id="etape-${i + 1}" aria-label="${i + 1} / ${n}">${img}<figcaption><b><span class="n">${i + 1}</span>${echapper(s.titre)}</b><p>${echapper(s.texte)}</p></figcaption></figure>`;
    })
    .join("\n");
  const script = `<script>(function(){var c=document.querySelector('[data-carrousel]');if(!c)return;var p=c.querySelector('.piste'),d=[].slice.call(p.children),a=[].slice.call(c.querySelectorAll('.etapes-nav a')),pos=c.querySelector('[data-pos]'),cmd=c.querySelector('.commandes');cmd.hidden=false;
function i(){return Math.round(p.scrollLeft/p.clientWidth);}
function aller(k){k=Math.max(0,Math.min(d.length-1,k));p.scrollTo({left:k*p.clientWidth,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});}
function maj(){var k=i();a.forEach(function(x,j){if(j===k)x.setAttribute('aria-current','step');else x.removeAttribute('aria-current');});pos.textContent=(k+1)+' / '+d.length;c.querySelector('[data-prec]').disabled=k===0;c.querySelector('[data-suiv]').disabled=k===d.length-1;}
a.forEach(function(x,j){x.addEventListener('click',function(e){e.preventDefault();aller(j);});});
c.querySelector('[data-prec]').addEventListener('click',function(){aller(i()-1);});c.querySelector('[data-suiv]').addEventListener('click',function(){aller(i()+1);});
p.addEventListener('keydown',function(e){if(e.key==='ArrowRight'){e.preventDefault();aller(i()+1);}if(e.key==='ArrowLeft'){e.preventDefault();aller(i()-1);}});
var t;p.addEventListener('scroll',function(){clearTimeout(t);t=setTimeout(maj,80);});maj();})();</` + `script>`;
  return `<section class="bande alt" id="parcours">
  <div class="wrap">
    ${surtitre(l.libelles.surtitreParcours)}
    <h2>${echapper(produit.titreSequence)}</h2>
    <div class="carrousel" data-carrousel>
      <ol class="etapes-nav" aria-label="${echapper(l.libelles.etapes)}">${nav}</ol>
      <div class="piste" tabindex="0" role="group" aria-label="${echapper(l.libelles.etapes)}">
${diapos}
      </div>
      <div class="commandes" hidden><button type="button" class="btn ghost" data-prec aria-label="${echapper(l.libelles.precedent)}">${echapper(l.libelles.precedentCourt)}</button><span data-pos aria-live="polite">1 / ${n}</span><button type="button" class="btn ghost" data-suiv aria-label="${echapper(l.libelles.suivant)}">${echapper(l.libelles.suivantCourt)}</button></div>
    </div>
  </div>
</section>
${script}`;
}

function blocContextes(l) {
  const c = l.produit.contextes || [];
  if (!c.length) return "";
  return `<section class="bande" id="usages">
  <div class="wrap">
    ${surtitre(l.libelles.surtitreUsages)}
    <h2>${echapper(l.produit.titreContextes)}</h2>
    <div class="ctx-grid">
${c
  .map(
    (x) => `      <article>
        <h3>${echapper(x.titre)}</h3>
        <p>${echapper(x.texte)}</p>
        ${x.pourquoi ? `<p class="pourquoi">${echapper(x.pourquoi)}</p>` : ""}
      </article>`
  )
  .join("\n")}
    </div>
  </div>
</section>`;
}

function blocEncart(l) {
  const encart = l.encart;
  if (!encart) return "";
  const lien = encart.lien
    ? `<p class="cta-line"><a class="btn ghost" href="${echapper(encart.lien.url)}">${echapper(encart.lien.libelle)}</a></p>`
    : "";
  return `<section class="bande">
  <div class="wrap">
    <aside class="encart">
      <h2>${echapper(encart.titre)}</h2>
      <p>${echapper(encart.texte)}</p>
      ${lien}
    </aside>
  </div>
</section>`;
}

function blocJournal(l) {
  const j = l.journal || [];
  if (!j.length) return "";
  return `<section class="bande alt" id="journal">
  <div class="wrap">
    <h2>${echapper(l.libelles.journal)}</h2>
    <div class="journal">
${j.map((x) => `      <div><b>${echapper(x.version)}</b><p>${echapper(x.texte)}</p></div>`).join("\n")}
    </div>
  </div>
</section>`;
}

/* ------------------------------------------------------------------ */
/* Rendu                                                               */
/* ------------------------------------------------------------------ */

/** Les variables de couleur d'un mode, préfixées --v- comme dans le gabarit commun des vitrines. */
function variables(couleurs) {
  return ROLES.map((r) => `--v-${r.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}: ${echapper(couleurs[r])};`).join(" ");
}

export function rendreHtml(v, code, inv, maj) {
  const l = v.langues[code];
  const t = v.theme;
  const tags = l.tags.map((x) => `<span class="tag">${echapper(x)}</span>`).join("");
  const autre = Object.keys(v.langues).find((c) => c !== code);
  const urlAutre = `${v.base}${autre === "fr" ? "" : `${autre}/`}`;
  const depotCourt = v.depot.replace(/^https?:\/\//, "");

  return `<!DOCTYPE html>
<html lang="${echapper(code)}" data-pack="${echapper(t.pack)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${echapper(l.titrePage)}</title>
  <meta name="description" content="${echapper(l.description)}">
${blocTete(v, code, l, inv)}
  <link rel="stylesheet" href="${code === "fr" ? "" : "../"}theme/maison.css">
  <style>
    /* Design system maison : polices et forme par theme/maison.css (copie de la référence), couleurs de la vitrine
       ci-dessous (clair, puis sombre selon le système). Aucune couleur hors de ces variables. */
    :root { color-scheme: light dark; ${variables(t.clair)} }
    @media (prefers-color-scheme: dark) { :root { ${variables(t.sombre)} } }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    section[id], .diapo { scroll-margin-top: 4.5rem; }
    body {
      margin: 0;
      font-family: var(--ff-texte, "Atkinson Hyperlegible", system-ui, sans-serif);
      font-size: 1.0625rem;
      line-height: 1.6;
      color: var(--v-encre);
      background: var(--v-fond);
    }
    h1, h2, h3 { font-family: var(--ff-titre, Figtree, system-ui, sans-serif); text-wrap: balance; color: var(--v-encre); }
    a { color: var(--v-accent-texte); }
    :focus-visible { outline: 2px solid var(--v-encre); outline-offset: 2px; }
    .wrap { width: min(72rem, calc(100% - 3rem)); margin: 0 auto; }

    .entete { position: sticky; top: 0; z-index: 2; background: var(--v-surface); border-bottom: 1px solid var(--v-ligne); }
    .barre { display: flex; align-items: center; justify-content: space-between; gap: 1rem; min-height: 3.5rem; }
    .marque { display: flex; align-items: center; gap: 0.5rem; font-size: 0.9375rem; }
    .marque .signature { display: inline-flex; align-items: center; gap: 0.5rem; font-weight: 700; color: var(--v-encre); text-decoration: none; min-height: 2.75rem; }
    .marque .signature:hover span { text-decoration: underline; }
    .marque b { font-weight: 600; padding-left: 0.75rem; border-left: 1px solid var(--v-ligne); }
    .barre a { color: var(--v-second); font-size: 0.9375rem; display: inline-flex; align-items: center; min-height: 2.75rem; }
    .barre a:hover { color: var(--v-encre); }

    header.hero { padding: clamp(2.5rem, 6vw, 4.5rem) 0 clamp(2.5rem, 6vw, 4rem); }
    .hero-grille { display: grid; grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); gap: clamp(1.5rem, 4vw, 3rem); align-items: center; }
    .hero-image { margin: 0; }
    .hero-image img { width: 100%; height: auto; display: block; border: 1px solid var(--v-ligne); border-radius: 4px; background: var(--v-surface); box-shadow: 0 12px 40px color-mix(in srgb, var(--v-encre) 14%, transparent); }
    .hero-image figcaption { color: var(--v-second); font-size: 0.9375rem; margin-top: 0.6rem; }
    @media (max-width: 900px) { .hero-grille { grid-template-columns: 1fr; } }
    .brand { font-size: clamp(2.25rem, 5.5vw, 2.5rem); font-weight: 700; line-height: 1.1; margin: 0 0 1.1rem; max-width: 22ch; }
    .pitch { font-size: 1.125rem; line-height: 1.5; max-width: 40rem; color: var(--v-second); margin: 0 0 1.75rem; }
    .tags { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-bottom: 2rem; }
    .tag { font-size: 0.875rem; font-weight: 600; padding: 0.25rem 0.75rem; border-radius: 999px; background: var(--v-accent-fond); color: var(--v-accent-texte); }
    .cta { display: flex; flex-wrap: wrap; gap: 0.75rem; }
    .btn { font-weight: 600; text-decoration: none; min-height: 2.75rem; padding: 0 1.25rem; border-radius: 3px; display: inline-flex; align-items: center; }
    .btn.primary { background: var(--v-accent); color: var(--v-sur-accent); }
    .btn.primary:hover { background: var(--v-accent-texte); color: var(--v-fond); }
    .btn.ghost { border: 1.5px solid var(--v-ligne); color: var(--v-encre); background: var(--v-surface); }
    .btn.ghost:hover { border-color: var(--v-second); }

    .bande { padding: clamp(2.75rem, 6vw, 4.5rem) 0; border-top: 1px solid var(--v-ligne); }
    .bande.alt { background: var(--v-douce); }
    .surtitre { font-size: 0.875rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--v-accent-texte); margin: 0 0 0.5rem; }
    .surtitre.bleu { color: var(--v-bleu); }
    h2 { font-size: clamp(1.5rem, 3vw, 1.75rem); font-weight: 700; line-height: 1.2; margin: 0 0 1.5rem; max-width: 30ch; }
    h3 { font-size: 1.125rem; font-weight: 700; line-height: 1.3; margin: 0 0 0.5rem; }
    .accroche { font-size: 1.125rem; max-width: 40rem; color: var(--v-second); margin: -0.5rem 0 2rem; }

    .chiffres { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 1rem; }
    .chiffres div { padding: 1.2rem 1.3rem; background: var(--v-surface); border: 1px solid var(--v-ligne); border-radius: 4px; }
    .chiffres strong { font-family: var(--ff-titre, inherit); font-size: 1.75rem; font-weight: 700; display: block; line-height: 1.1; color: var(--v-accent-texte); font-variant-numeric: tabular-nums; }
    .chiffres span { color: var(--v-second); font-size: 0.9375rem; }
    .note { color: var(--v-second); font-size: 0.9375rem; margin: 1rem 0 0; max-width: 46rem; }

    .ident { display: grid; grid-template-columns: max-content 1fr; gap: 0.4rem 1.5rem; margin: 2rem 0 0; font-size: 0.9375rem; }
    .ident dt { font-weight: 700; color: var(--v-second); }
    .ident dd { margin: 0; }
    code { font-family: var(--ff-code, "JetBrains Mono", ui-monospace, monospace); font-size: 0.875rem; }
    .clients { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 1.2rem; margin-top: 2rem; }
    .clients article { min-width: 0; }
    .clients pre { margin: 0; padding: 1rem 1.1rem; background: var(--v-surface); color: var(--v-encre); border: 1px solid var(--v-ligne); border-radius: 3px; overflow-x: auto; font-size: 0.875rem; line-height: 1.55; }

    .points { list-style: none; padding: 0; margin: 0; display: grid; gap: 1.4rem; }
    .points li { display: grid; gap: 0.3rem; padding-left: 1.1rem; border-left: 3px solid var(--v-accent); }
    .points b { font-size: 1.0625rem; }
    .points span { color: var(--v-second); }

    .shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 1.5rem; }
    .shots figure { margin: 0; }
    .shots img { width: 100%; display: block; border: 1px solid var(--v-ligne); border-radius: 4px; background: var(--v-surface); }
    .shots figcaption { color: var(--v-second); font-size: 0.9375rem; margin-top: 0.6rem; }

    .feat-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 1.2rem; }
    .feat-list article { padding: 1.4rem 1.5rem; background: var(--v-surface); border: 1px solid var(--v-ligne); border-radius: 4px; }
    .feat-list p { margin: 0; color: var(--v-second); }
    .pour-qui { margin-top: 0.8rem !important; font-size: 0.9375rem; }

    .carrousel { display: grid; gap: 1.25rem; }
    .etapes-nav { list-style: none; padding: 0; margin: 0; display: flex; gap: 0.5rem; overflow-x: auto; scrollbar-width: thin; }
    .etapes-nav a { display: flex; align-items: center; gap: 0.5rem; min-height: 2.75rem; padding: 0 0.875rem 0 0.375rem; border: 1px solid var(--v-ligne); border-radius: 999px; background: var(--v-surface); color: var(--v-encre); text-decoration: none; font-size: 0.9375rem; white-space: nowrap; }
    .etapes-nav a[aria-current] { border-color: var(--v-accent-texte); background: var(--v-accent-fond); font-weight: 700; }
    .etapes-nav .n, .diapo .n { width: 1.875rem; height: 1.875rem; flex: none; display: inline-grid; place-items: center; border-radius: 999px; background: var(--v-accent); color: var(--v-sur-accent); font-weight: 700; font-size: 0.9375rem; }
    .piste { display: grid; grid-auto-flow: column; grid-auto-columns: 100%; overflow-x: auto; scroll-snap-type: x mandatory; scroll-behavior: smooth; overscroll-behavior-x: contain; border-radius: 4px; }
    .piste:focus-visible { outline: 2px solid var(--v-encre); outline-offset: 4px; }
    .diapo { margin: 0; scroll-snap-align: start; display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 1.5rem; align-items: center; padding-right: 0.25rem; }
    .diapo img { width: 100%; height: auto; display: block; border: 1px solid var(--v-ligne); border-radius: 4px; background: var(--v-surface); }
    .diapo b { display: flex; align-items: center; gap: 0.625rem; font-family: var(--ff-titre, inherit); font-size: 1.375rem; line-height: 1.25; margin-bottom: 0.75rem; }
    .diapo p { margin: 0; color: var(--v-second); font-size: 1.0625rem; }
    .commandes { display: flex; align-items: center; gap: 1rem; }
    .commandes [data-pos] { color: var(--v-second); font-variant-numeric: tabular-nums; min-width: 3.5rem; text-align: center; }
    .commandes button:disabled { opacity: 0.5; cursor: default; }
    @media (max-width: 760px) { .diapo { grid-template-columns: 1fr; } .etapes-nav .t { display: none; } .etapes-nav a { padding: 0 0.375rem; } .etapes-nav a[aria-current] .t { display: inline; } .etapes-nav a[aria-current] { padding-right: 0.875rem; } }
    .sequence { list-style: none; padding: 0; margin: 0; display: grid; gap: 1.2rem; }
    .sequence li { display: grid; grid-template-columns: 2.6rem 1fr; gap: 1rem; align-items: start; }
    .sequence .n { width: 2.1rem; height: 2.1rem; display: grid; place-items: center; border-radius: 999px; background: var(--v-accent); color: var(--v-sur-accent); font-weight: 700; font-size: 0.9375rem; }
    .sequence b { font-size: 1.0625rem; }
    .sequence p { margin: 0.15rem 0 0; color: var(--v-second); }

    .garde-grid, .ctx-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1.2rem; }
    .garde-grid article, .ctx-grid article { padding: 1.3rem 1.4rem; background: var(--v-surface); border: 1px solid var(--v-ligne); border-radius: 4px; }
    .garde-grid p, .ctx-grid p { margin: 0; color: var(--v-second); }
    .pourquoi { font-size: 0.9375rem; margin-top: 0.8rem !important; padding-top: 0.8rem; border-top: 1px solid var(--v-ligne); }

    .encart { padding: 1.8rem 2rem; background: var(--v-attention-fond); border-left: 4px solid var(--v-attention); border-radius: 4px; }
    .encart h2 { margin-bottom: 0.8rem; }
    .encart p { max-width: 52rem; }
    .cta-line { margin-bottom: 0; }

    .journal { display: grid; gap: 1.1rem; }
    .journal div { display: grid; grid-template-columns: 4rem 1fr; gap: 1rem; align-items: baseline; }
    .journal b { font-family: var(--ff-code, ui-monospace, monospace); font-size: 0.875rem; color: var(--v-accent-texte); }
    .journal p { margin: 0; color: var(--v-second); }

    footer { padding: 2.5rem 0 3rem; border-top: 1px solid var(--v-ligne); background: var(--v-surface); color: var(--v-second); font-size: 0.9375rem; }
    footer p { margin: 0 0 0.4rem; }

    @media (max-width: 560px) {
      .ident { grid-template-columns: 1fr; gap: 0.1rem 0; }
      .ident dd { margin-bottom: 0.7rem; }
      .journal div { grid-template-columns: 1fr; gap: 0.1rem; }
      .marque .signature span { display: none; }
      .marque b { padding-left: 0; border-left: 0; }
    }
  </style>
</head>
<body>
  <div class="entete"><div class="wrap barre">
    ${blocMarque(t, `${v.hub.url}${code === "fr" ? "" : `${code}/`}`, l.libelles.retourHub)}
    <a href="${echapper(urlAutre)}">${echapper(l.libelles.autreLangue)}</a>
  </div></div>
  <header class="hero">
    <div class="wrap hero-grille">
      <div>
      <h1 class="brand">${echapper(l.titreHero)}</h1>
      <p class="pitch">${echapper(l.pitch)}</p>
      <div class="tags">${tags}</div>
      <div class="cta">
        <a class="btn primary" href="${echapper(v.depot)}">${echapper(l.libelles.codeSource)}</a>
        <a class="btn ghost" href="#sspcloud">${echapper(l.libelles.lienSspcloud)}</a>
        <a class="btn ghost" href="#mcp">${echapper(l.libelles.demarrer)}</a>
      </div>
      </div>
      ${blocImagePrincipale(v, code)}
    </div>
  </header>
  <main>
    <section class="bande alt" id="promesse">
      <div class="wrap">
        ${surtitre(l.libelles.surtitrePromesse)}
        <h2>${echapper(l.libelles.promesse)}</h2>
        <p class="accroche">${echapper(l.produit.accroche)}</p>
        ${blocPoints(l)}
      </div>
    </section>
    ${blocCaptures(v, code, l)}
    ${blocContextes(l)}
    ${blocFonctionnalites(l)}
    ${blocSequence(l, code)}
    ${blocSecurite(l)}
    ${blocSspcloud(v, l)}
    ${blocInventaire(v, l, inv)}
    ${blocEncart(l)}
    ${blocJournal(l)}
  </main>
  <footer>
    <div class="wrap">
      <p>${echapper(l.nom)} · ${echapper(v.licence)} · <a href="${echapper(v.depot)}">${echapper(depotCourt)}</a>${maj ? ` · ${echapper(l.libelles.majLe)} ${echapper(maj)}` : ""}</p>
      <p>${echapper(l.libelles.piedNote)}</p>
      <p><a href="${code === "fr" ? "" : "../"}llms.txt">llms.txt</a> · <a href="${code === "fr" ? "" : "../"}SKILL.md">SKILL.md</a> · <a href="${code === "fr" ? "" : "../"}fiche-capacites.json">fiche-capacites.json</a> · <a href="${echapper(v.depot)}#readme">README</a></p>
      <p><a href="${echapper(`${v.hub.url}${code === "fr" ? "" : `${code}/`}${v.hub.fiche}`)}">${echapper(l.libelles.ficheHub)}</a> · <a href="${echapper(`${v.hub.url}${code === "fr" ? "" : `${code}/`}${v.hub.famille.chemin}`)}">${echapper(v.hub.famille.nom)}</a> · <a href="${echapper(`${v.hub.url}${code === "fr" ? "" : `${code}/`}`)}">${echapper(l.libelles.tousProjets)}</a></p>
    </div>
  </footer>
<script src="https://nic01asfr.github.io/reseau.js" data-projet="gristcoder" defer></script>
</body>
</html>
`;
}

/**
 * Les outils tels que le protocole les annonce aux clients : nom, intitulé, nature (lecture, écriture,
 * peut supprimer), relus dans OUTILS_META. Même principe que l'inventaire : jamais recopiés à la main.
 */
export function outilsAnnonces(fichier = PROTOCOLE) {
  const src = fs.readFileSync(fichier, "utf8");
  const bloc = src.slice(src.indexOf("OUTILS_META = {"), src.indexOf("\n}", src.indexOf("OUTILS_META = {")));
  const outils = [...bloc.matchAll(/^\s{4}"([a-z_]+)":\s*\("([^"]+)",\s*([^)]*)\)/gm)].map(([, nom, titre, hints]) => ({
    nom, titre, nature: /_D\b/.test(hints) ? "suppression" : /_E\b/.test(hints) ? "ecriture" : "lecture",
  }));
  if (!outils.length) throw new Error("protocole.py : OUTILS_META introuvable ou vide");
  return outils;
}

/** llms.txt : ce que la vitrine publie pour les agents, relu par le hub (même domaine). */
export function rendreLlms(v, code, inv, outils) {
  const l = v.langues[code];
  const fr = code === "fr";
  const nature = { lecture: fr ? "lecture" : "read", ecriture: fr ? "écriture" : "write", suppression: fr ? "peut écraser ou supprimer" : "may overwrite or delete" };
  const page = `${ORIGINE}${v.base}${fr ? "" : `${code}/`}`;
  return [
    `# ${l.nom}`,
    "",
    `> ${l.pitch}`,
    "",
    fr
      ? `Version ${inv.version}. ${inv.outils} outils MCP, ${inv.prompts} prompts, ${inv.ressources} ressources, comptés dans le code à chaque génération de la page.`
      : `Version ${inv.version}. ${inv.outils} MCP tools, ${inv.prompts} prompts, ${inv.ressources} resources, counted in the code each time the page is generated.`,
    "",
    fr ? "## Comment l'appeler" : "## How to call it",
    "",
    fr
      ? `- Serveur MCP (${v.mcp.transport}, protocole ${v.mcp.spec}) : point d'accès ${v.mcp.endpoint} du serveur déployé.`
      : `- MCP server (${v.mcp.transport}, protocol ${v.mcp.spec}): endpoint ${v.mcp.endpoint} of the deployed server.`,
    fr
      ? "- Authentification : en-tête Authorization: Bearer <clé API Grist> et X-Grist-Site, ou OAuth 2.1."
      : "- Authentication: Authorization: Bearer <Grist API key> header and X-Grist-Site, or OAuth 2.1.",
    fr
      ? `- Installation sur SSPCloud : ${v.distribution.installScript} ; image ${v.distribution.image} ; chart Helm ${v.distribution.helmRepo}.`
      : `- Install on SSPCloud: ${v.distribution.installScript}; image ${v.distribution.image}; Helm chart ${v.distribution.helmRepo}.`,
    fr ? "- Premier outil à appeler : `sessions_list`." : "- First tool to call: `sessions_list`.",
    fr ? `- Consignes pour un client MCP : ${ORIGINE}${v.base}SKILL.md ; fiche de capacités : ${ORIGINE}${v.base}fiche-capacites.json.`
      : `- Instructions for an MCP client: ${ORIGINE}${v.base}SKILL.md; capability sheet: ${ORIGINE}${v.base}fiche-capacites.json.`,
    "",
    fr ? "## Outils" : "## Tools",
    "",
    ...outils.map((o) => (fr ? `- \`${o.nom}\` (${nature[o.nature]}) : ${o.titre}` : `- \`${o.nom}\` (${nature[o.nature]})`)),
    "",
    fr ? "## Pages" : "## Pages",
    "",
    `- [${fr ? "Présentation" : "Presentation"}](${page})`,
    `- [${fr ? "Code source" : "Source code"}](${v.depot})`,
    `- [README](${v.depot}#readme)`,
    "",
  ].join("\n");
}

/** La fiche de capacités (contrat fiche-capacites-0.1, celui de mcp-server-grist et des widgets). */
export function rendreFiche(v, inv) {
  const c = v.capacites;
  return JSON.stringify({
    contrat: "fiche-capacites-0.1",
    widget: "gristcoder",
    version: inv.version,
    presentation: { titre: v.langues.fr.nom, resume: v.langues.fr.pitch },
    verbes: c.verbes,
    non_couverts: c.non_couverts,
    contrats: c.contrats,
    prerequis: c.prerequis,
    limites: c.limites,
    exemples: c.exemples,
    interfaces: c.interfaces,
  }, null, 1) + "\n";
}

/** SKILL.md pour un client MCP : quoi appeler, dans quel ordre, ce que chaque outil écrit. Généré, jamais édité. */
export function rendreSkill(v, inv, outils) {
  const c = v.capacites;
  const l = v.langues.fr;
  const parNom = Object.fromEntries(outils.map((o) => [o.nom, o]));
  const ecrit = { lecture: "n'écrit rien", ecriture: "écrit sans rien détruire", suppression: "peut écraser ou supprimer" };
  const oui = (b) => (b ? "disponible" : "non disponible");
  return [
    "---",
    "name: gristcoder",
    `description: "${l.description.replace(/"/g, "'")}"`,
    "---",
    "",
    `# ${l.nom}`,
    "",
    l.pitch,
    "",
    `Version ${inv.version}. Généré depuis \`site/vitrine.json\` et le code du serveur (OUTILS_META) : ne pas modifier à la main.`,
    "",
    "## Interfaces",
    "",
    `- ce skill : ${oui(c.interfaces.skill)}.`,
    `- serveur MCP : ${oui(c.interfaces.mcp)} (${v.mcp.transport}, protocole ${v.mcp.spec}, point d'accès ${v.mcp.endpoint}).`,
    `- ligne de commande : ${oui(c.interfaces.cli)}.`,
    `- page WebMCP : ${oui(c.interfaces.webmcp)}.`,
    `- page de présentation : ${oui(c.interfaces.vitrine)} (${ORIGINE}${v.base}).`,
    "",
    "## Consignes",
    "",
    ...c.consignes.map((x) => `- ${x}`),
    "",
    "## Limites",
    "",
    ...c.limites.map((x) => `- ${x}`),
    "",
    "## Outils",
    "",
    ...Object.entries(c.verbes).flatMap(([verbe, noms]) => [
      `### ${verbe}`,
      "",
      ...noms.map((n) => `- \`${n}\` : ${parNom[n].titre} ; ${ecrit[parNom[n].nature]}.`),
      "",
    ]),
    `Non couvert : ${c.non_couverts.join(", ")}.`,
    "",
  ].join("\n");
}

export function rendreSitemap(v, maj) {
  const urls = Object.keys(v.langues).map((c) => `${ORIGINE}${v.base}${c === "fr" ? "" : `${c}/`}`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map((u) => `  <url><loc>${echapper(u)}</loc>${maj ? `<lastmod>${echapper(maj)}</lastmod>` : ""}</url>`)
  .join("\n")}
</urlset>
`;
}

/* ------------------------------------------------------------------ */
/* Génération                                                          */
/* ------------------------------------------------------------------ */

export function generate({ vitrinePath = VITRINE, distDir = DIST, serveurPath = SERVEUR, racine = RACINE } = {}) {
  const v = chargerVitrine(vitrinePath);
  const inv = inventaire(serveurPath);
  const outils = outilsAnnonces(path.join(racine, "gristcoder", "protocole.py"));
  // Que chaque outil de TOOLS ait son entrée dans OUTILS_META, tests/test_protocole.py le vérifie.
  const maj = dateMaj(racine);
  const ecrits = [];

  for (const code of Object.keys(v.langues)) {
    // Le français est la page d'accueil ; toute autre langue vit dans son dossier.
    const dossier = code === "fr" ? distDir : path.join(distDir, code);
    fs.mkdirSync(dossier, { recursive: true });
    const out = path.join(dossier, "index.html");
    fs.writeFileSync(out, rendreHtml(v, code, inv, maj), "utf8");
    ecrits.push(out);
    const llms = path.join(dossier, "llms.txt");
    fs.writeFileSync(llms, rendreLlms(v, code, inv, outils), "utf8");
    ecrits.push(llms);
  }

  // La feuille du design system et ses polices, servies avec la page : la vitrine ne dépend d'aucun hôte externe.
  const theme = path.join(distDir, "theme");
  fs.mkdirSync(theme, { recursive: true });
  for (const f of fs.readdirSync(path.join(racine, "theme")).sort()) {
    if (f === "maison.css" || f.endsWith(".woff2") || f.startsWith("OFL-")) {
      const out = path.join(theme, f);
      fs.copyFileSync(path.join(racine, "theme", f), out);
      ecrits.push(out);
    }
  }

  // Pour les agents : la fiche de capacités et le skill du client MCP, à côté de llms.txt.
  const fiche = path.join(distDir, "fiche-capacites.json");
  fs.writeFileSync(fiche, rendreFiche(v, inv), "utf8");
  ecrits.push(fiche);
  const skill = path.join(distDir, "SKILL.md");
  fs.writeFileSync(skill, rendreSkill(v, inv, outils), "utf8");
  ecrits.push(skill);

  // Pour le hub : l'image principale de la vitrine, reprise en tête de sa fiche (apercu.json, même forme que le moteur commun des vitrines).
  const apercu = path.join(distDir, "apercu.json");
  const cap = v.captures[0];
  fs.writeFileSync(apercu, JSON.stringify({ nom: v.langues.fr.nom, slug: "gristcoder", description: { fr: v.langues.fr.description, en: v.langues.en.description },
    image: cap ? { src: `${ORIGINE}${v.base}${cap.fichier}`, alt: { fr: cap.fr, en: cap.en } } : null }, null, 2) + "\n", "utf8");
  ecrits.push(apercu);

  const sitemap = path.join(distDir, "sitemap.xml");
  fs.writeFileSync(sitemap, rendreSitemap(v, maj), "utf8");
  ecrits.push(sitemap);

  // GitHub Pages passe les fichiers par Jekyll sans ce marqueur, ce qui écarte
  // silencieusement tout chemin commençant par un tiret bas.
  const nojekyll = path.join(distDir, ".nojekyll");
  fs.writeFileSync(nojekyll, "", "utf8");
  ecrits.push(nojekyll);

  return { ecrits, inventaire: inv, maj };
}

const estPrincipal = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (estPrincipal) {
  const r = generate();
  console.log(`[site] ${r.inventaire.outils} outils, ${r.inventaire.prompts} prompts, ${r.inventaire.ressources} ressources (v${r.inventaire.version}), maj ${r.maj ?? "inconnue"}`);
  for (const f of r.ecrits) console.log(`[site] écrit ${path.relative(RACINE, f)}`);
}

// Référencement commun aux vitrines (site/seo.mjs, site/seo.json) : description
// courte, hreflang, Open Graph, données structurées, sitemap, llms.txt.
if (estPrincipal) {
  const { completer } = await import("./seo.mjs");
  completer(DIST, JSON.parse(fs.readFileSync(new URL("./seo.json", import.meta.url), "utf8")));
  console.log("[site] référencement complété (seo.mjs)");
}
