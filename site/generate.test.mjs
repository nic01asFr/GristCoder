/**
 * Ce que ce test protège, ce ne sont pas des fonctions : ce sont les règles que
 * la vitrine a coûté cher à apprendre ailleurs.
 *
 *   - un chiffre affiché doit être relu dans le code, jamais recopié ;
 *   - une page dans une langue ne doit pas laisser fuir l'autre ;
 *   - un JSON incomplet doit casser la génération, pas produire une page trouée.
 *
 * Usage : node --test site/generate.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import {
  chargerVitrine,
  compterEntrees,
  echapper,
  generate,
  inventaire,
  rendreSitemap,
} from "./generate.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.join(ROOT, "..");
const VITRINE = path.join(ROOT, "vitrine.json");

function tmp(prefixe) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefixe));
}

/** Un faux serveur, avec un nombre d'outils qu'on choisit. */
function faussSource(nOutils) {
  const entree = (i) => `    {"name": "outil_${i}",\n     "inputSchema": {}},`;
  return [
    '"""',
    "GRIST CODER · MCP Server v9.9 · streamable HTTP",
    '"""',
    "TOOLS = [",
    ...Array.from({ length: nOutils }, (_, i) => entree(i)),
    "]",
    "",
    "PROMPTS = [",
    '    {"name": "p1"},',
    "]",
    "",
    "STATIC_RESOURCES = [",
    '    {"uri": "a"},',
    "]",
    "",
    "RESOURCE_TEMPLATES = [",
    '    {"uriTemplate": "b"},',
    "]",
    "",
  ].join("\n");
}

test("echapper neutralise le HTML", () => {
  assert.equal(echapper(`a<b>&"c`), "a&lt;b&gt;&amp;&quot;c");
});

test("chargerVitrine refuse un JSON incomplet plutôt que de trouer la page", () => {
  const f = path.join(tmp("gc-vit-"), "bad.json");
  fs.writeFileSync(f, JSON.stringify({ couleur: "#000" }));
  assert.throws(() => chargerVitrine(f), /champ requis/);
});

const MODE_MINIMAL = { fond: "#FFFFFF", surface: "#FFFFFF", douce: "#EEEEEE", ligne: "#DDDDDD", encre: "#161616",
  second: "#555555", accent: "#1DA46F", surAccent: "#0A0F0C", accentTexte: "#047C51", accentFond: "#D8F7E6",
  bleu: "#3E5DE7", attention: "#84590C", attentionFond: "#FEEDD7" };
const THEME_MINIMAL = { pack: "maison", clair: MODE_MINIMAL, sombre: MODE_MINIMAL, marque: { signature: "s", libelle: "Coder" } };

test("chargerVitrine exige le français, page par défaut", () => {
  const f = path.join(tmp("gc-vit-"), "sansfr.json");
  fs.writeFileSync(
    f,
    JSON.stringify({
      theme: THEME_MINIMAL,
      base: "/x/",
      depot: "u",
      mcp: {},
      distribution: { installScript: "u", image: "i", helmRepo: "h" },
      hub: { url: "u", nom: "n", famille: { nom: "f", chemin: "c/" }, fiche: "p/" },
      langues: { en: { sspcloud: { etapes: [{ titre: "a", texte: "b" }] } } },
    })
  );
  assert.throws(() => chargerVitrine(f), /langue fr/);
});

test("chargerVitrine refuse une charte incomplète", () => {
  const f = path.join(tmp("gc-vit-"), "sanstheme.json");
  const { marque, ...ampute } = THEME_MINIMAL;
  fs.writeFileSync(
    f,
    JSON.stringify({
      theme: ampute,
      base: "/x/",
      depot: "u",
      mcp: {},
      distribution: { installScript: "u", image: "i", helmRepo: "h" },
      hub: { url: "u", nom: "n", famille: { nom: "f", chemin: "c/" }, fiche: "p/" },
      langues: { fr: { sspcloud: { etapes: [{ titre: "a", texte: "b" }] } } },
    })
  );
  assert.throws(() => chargerVitrine(f), /theme\.marque/);
});

/**
 * La charte est une donnée : le générateur ne doit connaître aucune couleur en
 * dur, sans quoi un autre produit de la gamme devrait le forker pour se
 * présenter avec sa propre identité.
 */
test("aucune couleur n'est codée en dur dans le générateur", () => {
  const src = fs.readFileSync(path.join(ROOT, "generate.mjs"), "utf8");
  const sansCommentaires = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.deepEqual(sansCommentaires.match(/#[0-9a-fA-F]{3,8}\b/g) || [], []);
});

/** Contraste WCAG entre deux couleurs #RRGGBB. */
function contraste(a, b) {
  const lum = (h) => {
    const [r, g, bl] = h.match(/[0-9a-f]{2}/gi).map((x) => parseInt(x, 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test("les couleurs de la vitrine tiennent les planchers du design system, en clair et en sombre", () => {
  const t = chargerVitrine(VITRINE).theme;
  const paires = [["encre", "fond", 4.5], ["encre", "douce", 4.5], ["second", "fond", 4.5], ["second", "douce", 4.5],
    ["second", "surface", 4.5], ["accentTexte", "fond", 4.5], ["accentTexte", "douce", 4.5], ["accentTexte", "accentFond", 4.5],
    ["surAccent", "accent", 4.5], ["bleu", "fond", 4.5], ["encre", "attentionFond", 4.5], ["attention", "attentionFond", 4.5],
    ["ligne", "fond", 1.1], ["fond", "accentTexte", 4.5], ["encre", "surface", 4.5]];
  for (const mode of ["clair", "sombre"]) for (const [a, b, s] of paires) {
    const c = contraste(t[mode][a], t[mode][b]);
    assert.ok(c >= s, `${mode} : ${a} sur ${b} = ${c.toFixed(2)} < ${s}`);
  }
});

test("la page suit le design system : thème maison servi avec elle, aucun texte sous 14 px", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  for (const [page, prefixe] of [["index.html", ""], ["en/index.html", "../"]]) {
    const html = fs.readFileSync(path.join(dist, page), "utf8");
    assert.match(html, /data-pack="maison"/);
    assert.ok(html.includes(`<link rel="stylesheet" href="${prefixe}theme/maison.css">`), page);
    assert.doesNotMatch(html, /Marianne|cdn\.jsdelivr/);
    // Règle éditoriale de la maison : pas de tiret cadratin dans les pages.
    assert.ok(!html.slice(html.indexOf("<body")).includes("\u2014"), `${page} : tiret cadratin`);
    for (const [, v, u] of html.matchAll(/font-size:\s*([\d.]+)(px|rem)/g)) {
      assert.ok(parseFloat(v) * (u === "rem" ? 16 : 1) >= 14, `${page} : font-size:${v}${u}`);
    }
  }
  const css = fs.readFileSync(path.join(dist, "theme", "maison.css"), "utf8");
  for (const [, f] of css.matchAll(/url\(([^)]+\.woff2)\)/g)) assert.ok(fs.existsSync(path.join(dist, "theme", f)), f);
});

test("compterEntrees casse si la liste attendue a disparu du source", () => {
  assert.throws(() => compterEntrees("x = 1", "TOOLS", /^\s{4}\{"name":/), /introuvable/);
});

test("compterEntrees casse plutôt que de rendre zéro", () => {
  assert.throws(() => compterEntrees("TOOLS = [\n]\n", "TOOLS", /^\s{4}\{"name":/), /aucune entrée/);
});

test("l'inventaire est relu dans le vrai serveur et n'est jamais vide", () => {
  const inv = inventaire(path.join(RACINE, "grist_coder.py"));
  assert.ok(inv.outils > 0, "outils");
  assert.ok(inv.prompts > 0, "prompts");
  assert.ok(inv.ressources > 0, "ressources");
  assert.match(inv.version, /^\d+\.\d+/);
});

test("le nombre d'outils affiché vient du source, pas du JSON", () => {
  // La preuve : on change le source, et la page suit.
  const faux = path.join(tmp("gc-src-"), "faux.py");
  fs.writeFileSync(faux, faussSource(7));
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, serveurPath: faux, racine: RACINE });
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  assert.match(html, /<strong>7<\/strong>/);
  assert.match(html, /v9\.9/);
});

test("la page française porte ses sections et ses métadonnées de partage", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  assert.match(html, /<html lang="fr"[ >]/);
  assert.match(html, /id="mcp"/);
  assert.match(html, /id="parcours"/);
  assert.match(html, /id="fonctionnalites"/);
  assert.match(html, /rel="canonical" href="https:\/\/nic01asfr\.github\.io\/GristCoder\/"/);
  assert.match(html, /hreflang="en"/);
  assert.match(html, /hreflang="x-default"/);
  assert.match(html, /"@type":"SoftwareApplication"/);
  assert.match(html, /og:image/);
});

test("la page anglaise existe et ne laisse pas fuir le français", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  const html = fs.readFileSync(path.join(dist, "en", "index.html"), "utf8");
  assert.match(html, /<html lang="en"[ >]/);
  assert.match(html, /MCP tools/);
  assert.doesNotMatch(html, /Ce que tu peux faire/);
  assert.doesNotMatch(html, /outils MCP/);
  // Le lien de bascule remonte vers la racine, pas vers /en/en/.
  assert.match(html, /href="\/GristCoder\/"/);
});

/**
 * Le contenu français a déjà été écrit une fois sans accents, en passant par un
 * script intermédiaire. Sur une page publique, ça se voit. On vérifie donc le
 * texte rendu — pas le balisage, où `id="securite"` est légitime.
 */
test("le français rendu porte ses accents", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  const texte = html
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ");
  const attendus = [
    "securite", "deploye", "cle", "cles", "donnees", "reponse", "modele",
    "identite", "proprietaire", "numerique", "experimental", "publie",
    "mediterranee", "apercu", "systeme", "integrations", "refusee",
  ];
  const fautes = attendus.filter((m) => new RegExp(`\\b${m}\\b`, "i").test(texte));
  assert.deepEqual(fautes, [], `mots sans accent dans la page française : ${fautes.join(", ")}`);
});

test("le plan de site liste les deux langues", () => {
  const v = chargerVitrine(VITRINE);
  const xml = rendreSitemap(v, "2026-01-01");
  assert.match(xml, /<loc>https:\/\/nic01asfr\.github\.io\/GristCoder\/<\/loc>/);
  assert.match(xml, /<loc>https:\/\/nic01asfr\.github\.io\/GristCoder\/en\/<\/loc>/);
  assert.match(xml, /<lastmod>2026-01-01<\/lastmod>/);
});

/**
 * GitHub Pages publie `master:/docs` sur ce depot — c'est le seul mecanisme qui
 * ait jamais fonctionne ici (les workflows sur `push` n'y ont jamais demarre).
 * La sortie doit donc atterrir dans docs/, pas ailleurs.
 */
test("la sortie par défaut est docs/, ce que GitHub Pages publie", () => {
  const src = fs.readFileSync(path.join(ROOT, "generate.mjs"), "utf8");
  assert.match(src, /const DIST = path\.join\(RACINE, "docs"\)/);
});

/**
 * Les captures vivent a cote de la page : rien ne doit dependre d'un hote
 * externe pour que la vitrine s'affiche.
 */
test("la page ne dépend d'aucun hôte externe pour ses images", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  assert.doesNotMatch(html, /<img[^>]+src="https?:\/\//);
  const premiere = chargerVitrine(VITRINE).captures[0].fichier.replace(/\./g, "\\.");
  assert.match(html, new RegExp(`<img src="${premiere}"`));
  assert.match(html, /id="sspcloud"/);
  const en = fs.readFileSync(path.join(dist, "en", "index.html"), "utf8");
  assert.match(en, new RegExp(`<img src="\\.\\./${premiere}"`));
});

test("la vitrine publie un llms.txt par langue, avec chaque outil annoncé par le protocole", () => {
  const dist = tmp("gc-dist-");
  const r = generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  for (const [f, page] of [["llms.txt", "index.html"], ["en/llms.txt", "en/index.html"]]) {
    const txt = fs.readFileSync(path.join(dist, f), "utf8");
    assert.equal((txt.match(/^- `[a-z_]+`/gm) || []).length, r.inventaire.outils, f);
    assert.match(txt, /`sessions_list`/);
    assert.match(fs.readFileSync(path.join(dist, page), "utf8"), /<link rel="alternate" type="text\/plain" href="llms.txt"/);
  }
});

test("l'image principale est la première capture, et la galerie ne la répète pas", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
  const premiere = chargerVitrine(VITRINE).captures[0].fichier;
  assert.equal(html.split(`src="${premiere}"`).length - 1, 1);
  assert.match(html.slice(html.indexOf('<header class="hero">'), html.indexOf("</header>")), new RegExp(premiere.replace(/\./g, "\\.")));
});

test("la page est rattachée au hub : lien visible, fil d'Ariane et appartenance au site", () => {
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  for (const [page, hub] of [["index.html", "https://nic01asfr.github.io/"], ["en/index.html", "https://nic01asfr.github.io/en/"]]) {
    const html = fs.readFileSync(path.join(dist, page), "utf8");
    assert.ok(html.includes(`class="signature" href="${hub}"`), page);
    assert.ok(html.includes(`href="${hub}projets/gristcoder/"`), page);
    const ld = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\//)[1]);
    const types = ld["@graph"].map((x) => x["@type"]);
    assert.deepEqual(types, ["SoftwareApplication", "BreadcrumbList"]);
    assert.equal(ld["@graph"][0].isPartOf.url, "https://nic01asfr.github.io/");
    assert.equal(ld["@graph"][1].itemListElement[0].item, hub);
    const desc = html.match(/<meta name="description" content="([^"]*)"/)[1];
    assert.ok(desc.length >= 70 && desc.length <= 160, `${page} : description de ${desc.length} signes`);
    const titre = html.match(/<title>([^<]*)<\/title>/)[1];
    assert.ok(titre.length <= 70, `${page} : titre de ${titre.length} signes`);
    assert.equal((html.match(/<h1[ >]/g) || []).length, 1, page);
    assert.doesNotMatch(html, /<img(?![^>]*\balt=")[^>]*>/, `${page} : image sans alt`);
  }
});

test("chaque outil a un verbe, un seul, et le skill comme la fiche les citent tous", async () => {
  const { outilsAnnonces } = await import("./generate.mjs");
  const v = chargerVitrine(VITRINE);
  const noms = outilsAnnonces(path.join(RACINE, "gristcoder", "protocole.py")).map((o) => o.nom).sort();
  const classes = Object.values(v.capacites.verbes).flat();
  assert.deepEqual([...classes].sort(), noms);
  assert.equal(new Set(classes).size, classes.length);
  const dist = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  const skill = fs.readFileSync(path.join(dist, "SKILL.md"), "utf8");
  assert.match(skill, /^---\nname: gristcoder\ndescription: /);
  for (const n of noms) assert.ok(skill.includes(`\`${n}\``), n);
  const fiche = JSON.parse(fs.readFileSync(path.join(dist, "fiche-capacites.json"), "utf8"));
  assert.equal(fiche.contrat, "fiche-capacites-0.1");
  assert.deepEqual(Object.values(fiche.verbes).flat().sort(), noms);
});

test("le référencement commun reprend la description de la vitrine", () => {
  const v = chargerVitrine(VITRINE);
  const seo = JSON.parse(fs.readFileSync(path.join(ROOT, "seo.json"), "utf8"));
  for (const p of seo.pages) assert.equal(p.description, v.langues[p.lang].description, p.lang);
});

test("le marqueur .nojekyll est posé", () => {
  const dist = tmp("gc-dist-");
  const r = generate({ vitrinePath: VITRINE, distDir: dist, racine: RACINE });
  assert.ok(fs.existsSync(path.join(dist, ".nojekyll")));
  assert.ok(r.ecrits.length >= 4);
});

/**
 * Le manifeste du registre MCP répète une version que seul `grist_coder.py`
 * fait autorité. C'est exactement la dérive qui a laissé le README annoncer
 * 34 outils pour 35 réels — on l'attache donc au source.
 */
test("server.json ne dérive pas du serveur qu'il décrit", () => {
  const m = JSON.parse(fs.readFileSync(path.join(RACINE, "server.json"), "utf8"));
  const inv = inventaire(path.join(RACINE, "grist_coder.py"));
  assert.equal(m.version, inv.version, "version du manifeste");
  assert.equal(m.packages[0].version, inv.version, "version du paquet OCI");
  const chart = fs.readFileSync(path.join(RACINE, "charts/grist-coder/Chart.yaml"), "utf8");
  const appVer = chart.match(/^appVersion:\s*["']?([\d.]+)/m)?.[1];
  assert.equal(appVer, inv.version, "Chart appVersion (tag d'image par defaut)");
  // Contraintes du registre officiel, vérifiées sans dépendance.
  assert.match(m.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  for (const k of ["$schema", "name", "description", "version"]) {
    assert.ok(m[k], `champ requis ${k}`);
  }
  assert.equal(m.packages[0].transport.type, "streamable-http");
  assert.ok(m.packages[0].transport.url, "transport.url requis");
  assert.equal(m.websiteUrl, "https://nic01asfr.github.io/GristCoder/");
});

/**
 * Le README répète les mêmes chiffres. C'est précisément lui qui avait dérivé
 * (34 annoncés, 35 réels) : on l'attache au source au même titre que le reste.
 */
test("le README ne dérive pas du serveur qu'il documente", () => {
  const readme = fs.readFileSync(path.join(RACINE, "README.md"), "utf8");
  const inv = inventaire(path.join(RACINE, "grist_coder.py"));

  const expose = readme.match(/\|\s*Exposes\s*\|\s*(\d+) tools · (\d+) prompts · (\d+) resources\s*\|/);
  assert.ok(expose, "ligne d'identité MCP introuvable dans le README");
  assert.equal(Number(expose[1]), inv.outils, "outils");
  assert.equal(Number(expose[2]), inv.prompts, "prompts");
  assert.equal(Number(expose[3]), inv.ressources, "ressources");

  const titre = readme.match(/^## MCP Tools \((\d+)\)/m);
  assert.ok(titre, "titre « MCP Tools (n) » introuvable");
  assert.equal(Number(titre[1]), inv.outils);

  const sante = readme.match(/"tools":\s*(\d+)/);
  assert.ok(sante, "exemple de réponse /health introuvable");
  assert.equal(Number(sante[1]), inv.outils);

  assert.match(readme, /https:\/\/nic01asfr\.github\.io\/GristCoder\//);
});

/**
 * Trois outils avaient ete livres sans jamais entrer dans le README
 * (grist_doc_create, grist_validate, savoir_faire). Un outil qu'on ne documente
 * pas est un outil que personne n'appelle : on refuse desormais l'oubli.
 */
test("le README documente tous les outils exposés", () => {
  const readme = fs.readFileSync(path.join(RACINE, "README.md"), "utf8");
  const src = fs.readFileSync(path.join(RACINE, "grist_coder.py"), "utf8");
  const outils = [...new Set(src.match(/^ {4}\{"name": "[a-z_]+"/gm).map((m) => m.slice(14, -1)))];
  const absents = outils.filter((o) => !readme.includes(o));
  assert.deepEqual(absents, [], `outils non documentés : ${absents.join(", ")}`);
});

test("le manifeste et la vitrine décrivent le même serveur", () => {
  const m = JSON.parse(fs.readFileSync(path.join(RACINE, "server.json"), "utf8"));
  const v = chargerVitrine(VITRINE);
  assert.equal(m.name, v.mcp.identifiant);
  assert.equal(m.packages[0].identifier, v.mcp.image);
  assert.equal(m.packages[0].transport.type, v.mcp.transport);
  assert.equal(m.repository.url, v.depot);
});

test("la génération est déterministe — deux passes, un seul résultat", () => {
  const a = tmp("gc-dist-");
  const b = tmp("gc-dist-");
  generate({ vitrinePath: VITRINE, distDir: a, racine: RACINE });
  generate({ vitrinePath: VITRINE, distDir: b, racine: RACINE });
  assert.equal(
    fs.readFileSync(path.join(a, "index.html"), "utf8"),
    fs.readFileSync(path.join(b, "index.html"), "utf8")
  );
});
