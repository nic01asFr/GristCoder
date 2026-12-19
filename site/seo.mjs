#!/usr/bin/env node
/**
 * Complète le référencement d'une vitrine déjà générée, sans toucher à son contenu.
 *
 * Lit `site/seo.json` (nom, dépôt, base, pages par langue et leur description
 * courte) et, dans le dossier publié :
 *   - fixe la meta description (la courte, au plus 160 caractères) ;
 *   - ajoute ce qui manque : canonical, hreflang entre langues, Open Graph,
 *     données structurées SoftwareApplication rattachées au site du hub ;
 *   - écrit sitemap.xml et llms.txt.
 * N'ajoute jamais deux fois la même chose : relancé, il ne change rien.
 *
 * Ce fichier est le même dans chaque dépôt qui l'utilise.
 * Usage : node site/seo.mjs <dossier publié>
 */
import fs from "fs";
import path from "path";

const ORIGINE = "https://nic01asfr.github.io";
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function completer(dossier, cfg) {
  const pages = cfg.pages; // [{ lang, fichier, chemin, description }]
  for (const p of pages) {
    const f = path.join(dossier, p.fichier);
    if (!fs.existsSync(f)) throw new Error(`page introuvable : ${p.fichier}`);
    fs.writeFileSync(f, completerPage(fs.readFileSync(f, "utf8"), cfg, p), "utf8");
  }
  ecrireAnnexes(dossier, cfg);
}

/** Complète une page HTML (chaîne) ; utilisable par un générateur qui compare sa sortie. */
export function completerPage(h, cfg, p) {
    const pages = cfg.pages;
    const url = (q) => ORIGINE + cfg.base + q.chemin;
    if (p.description.length > 160) throw new Error(`seo.json : description ${p.lang} trop longue (${p.description.length} > 160)`);
    const titre = (h.match(/<title>([^<]*)<\/title>/) || [])[1] || cfg.nom;
    const ajout = [];
    if (/<meta name="description"[^>]*>/.test(h)) h = h.replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(p.description)}">`);
    else ajout.push(`<meta name="description" content="${esc(p.description)}">`);
    if (!/rel="canonical"/.test(h)) ajout.push(`<link rel="canonical" href="${url(p)}">`);
    if (pages.length > 1 && !/hreflang=/.test(h)) {
      for (const q of pages) ajout.push(`<link rel="alternate" hreflang="${q.lang}" href="${url(q)}">`);
      ajout.push(`<link rel="alternate" hreflang="x-default" href="${url(pages[0])}">`);
    }
    if (!/property="og:title"/.test(h)) ajout.push(`<meta property="og:title" content="${titre}">`);
    if (!/property="og:description"/.test(h)) ajout.push(`<meta property="og:description" content="${esc(p.description)}">`);
    if (!/property="og:url"/.test(h)) ajout.push(`<meta property="og:url" content="${url(p)}">`);
    if (!/property="og:type"/.test(h)) ajout.push(`<meta property="og:type" content="website">`);
    if (!/rel="alternate" type="text\/markdown"/.test(h)) ajout.push(`<link rel="alternate" type="text/markdown" href="${ORIGINE + cfg.base}llms.txt">`);
    if (!/"@type":\s*"SoftwareApplication"/.test(h)) {
      const ld = { "@context": "https://schema.org", "@type": "SoftwareApplication", name: cfg.nom, description: p.description, url: url(p),
        applicationCategory: "DeveloperApplication", codeRepository: cfg.depot, inLanguage: p.lang,
        ...(cfg.licence ? { license: `https://spdx.org/licenses/${cfg.licence}.html` } : {}),
        isPartOf: { "@type": "WebSite", name: "nic01asFr", url: ORIGINE + "/" } };
      ajout.push(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`);
    }
    if (ajout.length) h = h.replace("</head>", ajout.join("\n") + "\n</head>");
    return h;
}

/** sitemap.xml (sauf si la vitrine écrit déjà le sien : cfg.sitemap === false) et llms.txt s'il manque. */
export function ecrireAnnexes(dossier, cfg) {
  const pages = cfg.pages;
  const url = (p) => ORIGINE + cfg.base + p.chemin;
  if (cfg.sitemap !== false) fs.writeFileSync(path.join(dossier, "sitemap.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n` +
    pages.map((p) => `  <url><loc>${url(p)}</loc>${pages.length > 1 ? pages.map((q) => `<xhtml:link rel="alternate" hreflang="${q.lang}" href="${url(q)}"/>`).join("") : ""}</url>`).join("\n") +
    "\n</urlset>\n", "utf8");
  if (!fs.existsSync(path.join(dossier, "llms.txt")) || cfg.llmsRemplace) {
    const l = [`# ${cfg.nom}`, "", ...pages.map((p) => `> ${p.description}`), "",
      `- Dépôt / Repository: ${cfg.depot}`, ...pages.map((p) => `- Vitrine (${p.lang}): ${url(p)}`), ...(cfg.licence ? [`- Licence: ${cfg.licence}`] : []),
      `- Hub: ${ORIGINE}/ · ${ORIGINE}/api/reseau.json`, "", "La documentation technique est dans le README du dépôt. / The technical documentation is in the repository README.", ""];
    fs.writeFileSync(path.join(dossier, "llms.txt"), l.join("\n"), "utf8");
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const dossier = process.argv[2];
  if (!dossier) { console.error("usage : node site/seo.mjs <dossier publié>"); process.exit(2); }
  const cfg = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "seo.json"), "utf8"));
  completer(dossier, cfg);
  console.log(`[seo] ${cfg.pages.length} page(s) complétée(s), sitemap.xml et llms.txt dans ${dossier}`);
}
