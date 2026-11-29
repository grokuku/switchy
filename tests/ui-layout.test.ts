/**
 * Mise en page — PLEINE LARGEUR exigée (préférence utilisateur : jamais de
 * colonne étroite centrée).
 *
 * Vérification statique du CSS servi (pas de navigateur) : les règles sont
 * extraites par bloc `sélecteur { … }` — le test reste vert tant que les
 * déclarations attendues sont présentes, sans figer l'ordre ni le formatage.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

/** Retourne les déclarations du (ou des) bloc(s) dont la liste de sélecteurs contient `selector`. */
function declarationsFor(css: string, selector: string): string {
  // Les commentaires CSS peuvent précéder un sélecteur : on les retire d'abord.
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const bodies: string[] = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.trim());
    if (selectors.includes(selector)) bodies.push(m[2]);
  }
  return bodies.join("\n");
}

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => env.cleanup());

describe("Mise en page — pleine largeur", () => {
  it("`.content` occupe toute la largeur (aucun max-width centré)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const content = declarationsFor(css, ".content");
    expect(content).toMatch(/width:\s*100%/);
    expect(content).not.toMatch(/max-width/);
    expect(content).not.toMatch(/margin:\s*0\s+auto/);
  });

  it("`.panel` aussi (aucune colonne étroite par section)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const panel = declarationsFor(css, ".panel");
    expect(panel).toMatch(/width:\s*100%/);
    expect(panel).not.toMatch(/max-width/);
  });
});

/**
 * Uniformité des cartes (fournisseurs ET services, même gabarit `.item-card`).
 *
 * Régression historique : `.card + .card { margin-top }` (prévu pour des cartes
 * EMPILÉES) s'appliquait aussi dans la grille — les cartes 2..n étaient donc
 * poussées vers le bas alors que la 1re ne l'était pas : la 1re carte paraissait
 * plus grande et son contenu décalé. Ces vérifications statiques verrouillent :
 *   – l'exclusion des cartes de grille de la marge d'empilement ;
 *   – le titre sur une seule ligne (hauteur d'en-tête constante).
 */
describe("Mise en page — cartes de grille uniformes", () => {
  it("la marge d'empilement ne fuit pas dans la grille", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    // Plus aucune règle d'empilement visant n'importe quelle carte…
    expect(declarationsFor(css, ".card + .card")).toBe("");
    // …mais l'empilement des vraies cartes empilées (onglet Réglages) subsiste.
    expect(declarationsFor(css, ".card + .card:not(.item-card)")).toMatch(
      /margin-top:\s*var\(--switchy-gap\)/,
    );
    // Et les cartes de grille sont explicitement sans marge.
    expect(declarationsFor(css, ".cards-grid > .item-card")).toMatch(/margin:\s*0/);
  });

  it("le titre d'une carte reste sur UNE ligne (hauteur d'en-tête constante)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const title = declarationsFor(css, ".item-title");
    expect(title).toMatch(/white-space:\s*nowrap/);
    expect(title).toMatch(/text-overflow:\s*ellipsis/);
    expect(title).toMatch(/flex:\s*1 1 100%/);
  });

  it("la grille étire les cartes d'une même ligne (aucun align-items divergent)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const grid = declarationsFor(css, ".cards-grid");
    expect(grid).toMatch(/display:\s*grid/);
    expect(grid).toMatch(/grid-template-columns:\s*repeat\(auto-fill/);
    expect(grid).not.toMatch(/align-items:\s*(start|end|center)/);
  });
});

/**
 * Onglet « Activité » — REMPLIT la hauteur de la fenêtre (aucun vide sous le
 * pied de page, aucun défilement de page à partir du FullHD).
 *
 * Cause historique du vide : `#app-shell` était un bloc de hauteur NATURELLE
 * (≈ 801 px) dans un `body` déjà haut de la fenêtre — les ~279 px restants
 * s'affichaient SOUS le pied de page, et rien ne les absorbait. Le correctif
 * est ADAPTATIF (aucune hauteur en pixels) : la coquille fait la hauteur de la
 * fenêtre en `dvh`, le contenu est élastique et se répartit entre la rangée
 * des trois cartes et « Derniers appels » ; sur un écran trop court, c'est la
 * PAGE qui défile (les cartes ne sont ni comprimées ni rognées).
 */
describe("Mise en page — la coquille remplit la fenêtre", () => {
  it("`#app-shell` fait la hauteur de la fenêtre en colonne flex (`dvh`)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const shell = declarationsFor(css, "#app-shell");
    expect(shell).toMatch(/display:\s*flex/);
    expect(shell).toMatch(/flex-direction:\s*column/);
    // `dvh` (et non `vh` seul : il ment sur mobile quand la barre d'URL bouge).
    expect(shell).toMatch(/min-height:\s*100dvh/);
    // `min-height` et non `height` : le contenu plus haut que l'écran doit
    // pouvoir faire défiler la PAGE.
    expect(shell).not.toMatch(/(^|;)\s*height:/);
  });

  it("en-tête et pied de page gardent leur hauteur naturelle", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    expect(declarationsFor(css, ".topbar")).toMatch(/flex:\s*0 0 auto/);
    expect(declarationsFor(css, ".footer")).toMatch(/flex:\s*0 0 auto/);
  });

  it("le contenu est élastique SANS pouvoir être comprimé sous sa hauteur", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const content = declarationsFor(css, ".content");
    // `1 0 auto` = absorbe le surplus, ne rétrécit jamais (sinon : contenu rogné).
    expect(content).toMatch(/flex:\s*1 0 auto/);
    expect(content).toMatch(/min-height:\s*0/);
    expect(content).toMatch(/flex-direction:\s*column/);
    expect(content).not.toMatch(/(^|;)\s*height:\s*\d+px/);
  });

  it("l'onglet Activité se répartit la hauteur : KPI naturel, cartes élastiques", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const panel = declarationsFor(css, "#panel-activity");
    expect(panel).toMatch(/display:\s*flex/);
    expect(panel).toMatch(/flex-direction:\s*column/);
    expect(panel).toMatch(/flex:\s*1 0 auto/);
    expect(panel).toMatch(/min-height:\s*0/);

    const dash = declarationsFor(css, ".dash");
    expect(dash).toMatch(/display:\s*flex/);
    expect(dash).toMatch(/flex-direction:\s*column/);
    expect(dash).toMatch(/flex:\s*1 0 auto/);
    expect(dash).toMatch(/min-height:\s*0/);
    // Aucune hauteur figée : tout est relatif.
    expect(dash).not.toMatch(/(^|;)\s*height:\s*\d+px/);

    // Le bandeau de KPI ne s'étire pas ; les deux bandes de cartes si.
    expect(declarationsFor(css, ".dash > .kpi-grid")).toMatch(/flex:\s*0 0 auto/);
    expect(declarationsFor(css, ".dash > .dash-row--top")).toMatch(/flex:\s*1\.1 0 auto/);
    expect(declarationsFor(css, ".dash > .calls-card")).toMatch(/flex:\s*1 0 auto/);
  });

  it("chaque carte garde son en-tête en haut et son corps élastique", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const block = declarationsFor(css, ".dash-block");
    expect(block).toMatch(/display:\s*flex/);
    expect(block).toMatch(/flex-direction:\s*column/);
    expect(block).toMatch(/min-height:\s*0/);
    expect(declarationsFor(css, ".dash-body")).toMatch(/flex:\s*1 0 auto/);
  });

  it("le tableau « Derniers appels » prend la hauteur et la répartit entre les lignes", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    // Le conteneur doit être une colonne flex : un `height: 100%` sur le
    // <table> ne serait pas résolu dans ce contexte.
    const wrap = declarationsFor(css, ".calls-card .table-wrap");
    expect(wrap).toMatch(/display:\s*flex/);
    expect(wrap).toMatch(/flex:\s*1 0 auto/);
    expect(declarationsFor(css, ".calls-table")).toMatch(/flex:\s*1 0 auto/);
    // Les 22 px des cellules restent un PLANCHER : les lignes ne s'écrasent pas.
    expect(declarationsFor(css, ".calls-table td")).toMatch(/height:\s*22px/);
  });

  it("aucun `overflow: hidden` ne rogne le contenu de l'onglet", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    for (const selector of ["#app-shell", ".content", "#panel-activity", ".dash", ".dash-block", ".calls-card"]) {
      expect(declarationsFor(css, selector), selector).not.toMatch(/overflow(-y)?:\s*hidden/);
    }
  });
});

/**
 * Échelle d'interface au-delà du FullHD — TOUT grandit proportionnellement.
 *
 * Demande utilisateur : « j'aurais aimé que le texte soit zoomé aussi quand la
 * fenêtre est plus grande que du fullHD parce que ça devient difficile à lire ».
 * La mise en page remplissait déjà la fenêtre, mais la police restait à 15 px :
 * les boîtes s'aéraient au lieu de grossir.
 *
 * Choix verrouillés ici (mesurés au navigateur, cf. rapport) :
 *   – `zoom` sur la coquille (jamais `transform: scale()`, qui ne touche que le
 *     rendu et fausserait `getBoundingClientRect` / `scrollHeight`) ;
 *   – facteur = min(largeur/1920, hauteur/1080), PLANCHER 1 et PLAFOND 1.6 ;
 *   – `min-height` de la coquille divisé par le facteur (sinon, zoomée par k,
 *     elle mesurerait k × 100dvh et la PAGE défile : c'est le piège n°1) ;
 *   – tout est sous `@supports` : sans `zoom`, sans trigonométrie CSS ou sans
 *     `dvh`, le bloc est ignoré et l'affichage reste celui d'avant (échelle 1).
 */
/** Corps des blocs `@supports` du CSS (accolades équilibrées), avec leur préambule. */
function supportsBlocks(css: string): { guard: string; body: string }[] {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: { guard: string; body: string }[] = [];
  for (const m of clean.matchAll(/@supports([^{]*)\{/g)) {
    let depth = 1;
    let i = (m.index ?? 0) + m[0].length;
    while (i < clean.length && depth > 0) {
      if (clean[i] === "{") depth += 1;
      else if (clean[i] === "}") depth -= 1;
      i += 1;
    }
    blocks.push({ guard: m[1], body: clean.slice((m.index ?? 0) + m[0].length, i - 1) });
  }
  return blocks;
}

describe("Mise en page — échelle d'interface au-delà du FullHD", () => {
  it("le facteur est le min() des deux ratios, borné à [1 ; 1.6]", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const scaleBlock = supportsBlocks(css).find((b) => /--ui-scale:\s*clamp\(/.test(b.body));
    expect(scaleBlock, "bloc @supports portant --ui-scale").toBeTruthy();
    const body = scaleBlock!.body;
    // Plancher 1 (jamais de réduction sous le FullHD) et plafond 1.6.
    expect(body).toMatch(/--ui-scale:\s*clamp\(\s*1\s*,/);
    expect(body).toMatch(/,\s*1\.6\s*\)/);
    // Les DEUX ratios, et leur minimum : une fenêtre large mais courte ne doit
    // pas grossir une mise en page déjà plus haute que la fenêtre.
    expect(body).toMatch(/min\(\s*tan\(atan2\(100vw,\s*1920px\)\)/);
    expect(body).toMatch(/tan\(atan2\(100dvh,\s*1080px\)\)/);
    // Repli statique : échelle 1 tant que le navigateur ne sait pas faire mieux.
    expect(declarationsFor(css, ":root")).toMatch(/--ui-scale:\s*1\s*;/);
  });

  it("l'échelle passe par `zoom` sur la coquille, jamais par `transform: scale()`", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const scaleBlock = supportsBlocks(css).find((b) => /#app-shell\s*\{/.test(b.body));
    expect(scaleBlock, "bloc @supports portant #app-shell").toBeTruthy();
    const shell = declarationsFor(scaleBlock!.body, "#app-shell");
    expect(shell).toMatch(/zoom:\s*var\(--ui-scale\)/);
    // Le CSS SANS ses commentaires : on ne cherche pas `transform: scale()`
    // dans la prose, seulement dans les déclarations réelles.
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(declarations).not.toMatch(/transform:\s*scale\(/);
  });

  it("le `min-height: 100dvh` de la coquille est compensé par le facteur", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const shell = declarationsFor(
      supportsBlocks(css).find((b) => /#app-shell\s*\{/.test(b.body))!.body,
      "#app-shell",
    );
    // Zoomée par k, la coquille mesurerait k × 100dvh sans cette division :
    // la page défilerait alors qu'elle tient dans la fenêtre.
    expect(shell).toMatch(/min-height:\s*calc\(100dvh\s*\/\s*var\(--ui-scale\)\)/);
    // La hauteur de référence (`100dvh`, non compensée) reste la règle de base.
    expect(declarationsFor(css, "#app-shell")).toMatch(/min-height:\s*100dvh/);
  });

  it("dégradation : le zoom est sous `@supports` (zoom + dvh), donc inerte ailleurs", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const scaleBlock = supportsBlocks(css).find((b) => /--ui-scale:\s*clamp\(/.test(b.body));
    expect(scaleBlock!.guard).toMatch(/zoom:/);
    expect(scaleBlock!.guard).toMatch(/100dvh/);
    // Le calcul (`clamp`) et son application (`zoom`) vivent dans le MÊME bloc :
    // une compensation appliquée sans le zoom (ou l'inverse) viderait la coquille.
    expect(scaleBlock!.body).toMatch(/zoom:\s*var\(--ui-scale\)/);
    expect(scaleBlock!.body).toMatch(/min-height:\s*calc\(100dvh\s*\/\s*var\(--ui-scale\)\)/);
  });

  it("garde-fou : l'échelle n'introduit aucun `overflow` rognant", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    for (const block of supportsBlocks(css)) {
      expect(block.body).not.toMatch(/overflow(-[xy])?:\s*hidden/);
      expect(block.body).not.toMatch(/overflow(-[xy])?:\s*clip/);
      // Aucune hauteur/largeur en dur : tout doit rester relatif à la fenêtre.
      expect(block.body).not.toMatch(/(^|[;{])\s*(width|height):\s*\d+px/);
    }
  });

  it("modales et écran de connexion suivent la même échelle (compensée)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const blocks = supportsBlocks(css);
    const overlay = blocks.find((b) => /\.holaf-modal-overlay\s*\{/.test(b.body));
    expect(overlay, "bloc @supports de la modale").toBeTruthy();
    // Selecteurs plus spécifiques que vendor/holaf/holaf-modal.css (chargé après).
    const overlayBody = declarationsFor(overlay!.body, "body > .holaf-modal-overlay");
    expect(overlayBody).toMatch(/zoom:\s*var\(--ui-scale\)/);
    expect(overlayBody).toMatch(/width:\s*calc\(100vw\s*\/\s*var\(--ui-scale\)\)/);
    expect(overlayBody).toMatch(/height:\s*calc\(100dvh\s*\/\s*var\(--ui-scale\)\)/);

    const login = declarationsFor(css, ".login-screen");
    // La règle de base garde 100vh ; la version zoomée est compensée…
    expect(blocks.some((b) => /min-height:\s*calc\(100vh\s*\/\s*var\(--ui-scale\)\)/.test(b.body))).toBe(true);
    // …et le `.login-screen { min-height: 100vh }` de base est toujours là.
    expect(login).toMatch(/min-height:\s*100vh/);
  });
});
