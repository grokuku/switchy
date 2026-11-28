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
