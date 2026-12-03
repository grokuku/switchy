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
 * Barres fixes + zone centrale défilante — la PAGE ne défile jamais.
 *
 * Exigence utilisateur : « la barre du bas (tout comme celle du haut) doit être
 * fixe […] et je ne veux pas qu'elles soient par-dessus l'affichage central, je
 * veux que ça définisse la zone d'affichage central ».
 *
 * Structure retenue (aucune superposition) : `#app-shell` à hauteur FIXE
 * (`height`, jamais `min-height` — sinon la coquille grandit avec son contenu,
 * la page défile et le pied de page sort de l'écran), barres et contenu sont
 * des FRÈRES FLEX : `.topbar` / `.footer` en `flex: 0 0 auto` (jamais
 * `sticky`/`fixed`), `.content` en `flex: 1 1 auto` + `min-height: 0` +
 * `overflow-y: auto`. C'est donc la ZONE CENTRALE qui défile, encadrée par deux
 * barres toujours visibles et jamais recouvrantes.
 */
describe("Mise en page — barres fixes et zone centrale défilante", () => {
  it("`#app-shell` fait la hauteur FIXE de la fenêtre (`height`, pas `min-height`)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const shell = declarationsFor(css, "#app-shell");
    expect(shell).toMatch(/display:\s*flex/);
    expect(shell).toMatch(/flex-direction:\s*column/);
    // `dvh` (et non `vh` seul : il ment sur mobile quand la barre d'URL bouge).
    expect(shell).toMatch(/height:\s*100dvh/);
    // ⚠️ VERROU : `min-height` rendrait la coquille élastique — la page
    // défilerait et le pied de page quitterait l'écran.
    expect(shell).not.toMatch(/min-height/);
    // Et rien ne doit pouvoir déborder de la coquille.
    expect(shell).toMatch(/overflow:\s*hidden/);
  });

  it("`html` et `body` sont bornés à la fenêtre et ne défilent pas", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const html = declarationsFor(css, "html");
    expect(html).toMatch(/height:\s*100%/);
    expect(html).toMatch(/overflow:\s*hidden/);
    const body = declarationsFor(css, "body");
    expect(body).toMatch(/height:\s*100%/);
    expect(body).toMatch(/overflow:\s*hidden/);
    // `min-height` sur `body` laisserait la page grandir (barre du bas dehors).
    expect(body).not.toMatch(/min-height/);
  });

  it("en-tête et pied de page : hauteur naturelle, JAMAIS `fixed` ni `sticky`", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    for (const selector of [".topbar", ".footer"]) {
      const decls = declarationsFor(css, selector);
      expect(decls, selector).toMatch(/flex:\s*0 0 auto/);
      // Une barre `fixed`/`sticky` passerait PAR-DESSUS le contenu.
      expect(decls, selector).not.toMatch(/position:\s*(fixed|sticky)/);
      expect(decls, selector).not.toMatch(/(^|;)\s*top:/);
    }
  });

  it("`.content` est la SEULE zone défilante (`overflow-y: auto` + `min-height: 0`)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const content = declarationsFor(css, ".content");
    // `1 1 auto` = prend la hauteur restante ET peut rétrécir : sans le
    // rétrécissement, le contenu déborderait sur le pied de page.
    expect(content).toMatch(/flex:\s*1 1 auto/);
    expect(content).toMatch(/min-height:\s*0/);
    expect(content).toMatch(/overflow-y:\s*auto/);
    expect(content).toMatch(/overflow-x:\s*hidden/);
    expect(content).toMatch(/flex-direction:\s*column/);
    // Aucune hauteur figée : la zone prend ce que les barres laissent.
    expect(content).not.toMatch(/(^|;)\s*height:\s*\d+px/);
  });

  it("l'onglet Activité se répartit la hauteur : KPI naturel, trois rangées pondérées", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const panel = declarationsFor(css, "#panel-activity");
    expect(panel).toMatch(/display:\s*flex/);
    expect(panel).toMatch(/flex-direction:\s*column/);
    expect(panel).toMatch(/flex:\s*1 0 auto/);
    expect(panel).toMatch(/min-height:\s*0/);

    const dash = declarationsFor(css, ".dash");
    expect(dash).toMatch(/display:\s*flex/);
    expect(dash).toMatch(/flex-direction:\s*column/);
    // `1 1 auto` (et non `1 0 auto`) : le bloc se répartit la hauteur
    // DISPONIBLE — indispensable pour que les poids des rangées fassent foi
    // au lieu de la hauteur naturelle du contenu.
    expect(dash).toMatch(/flex:\s*1 1 auto/);
    expect(dash).toMatch(/min-height:\s*0/);
    // Aucune hauteur figée : tout est relatif.
    expect(dash).not.toMatch(/(^|;)\s*height:\s*\d+px/);

    // Le bandeau de KPI ne s'étire pas ; il ouvre la grille pondérée.
    expect(declarationsFor(css, ".dash > .kpi-grid")).toMatch(/flex:\s*0 0 auto/);
    expect(dash).toMatch(/grid-template-rows:\s*auto\s+minmax\(0,\s*[\d.]+fr\)/);

    // Les trois rangées sont des grilles de cartes élastiques.
    for (const row of [".dash-row--trends", ".dash-row--panels", ".dash-row--bottom"]) {
      expect(declarationsFor(css, row), row).toMatch(/grid-template-columns:/);
      expect(declarationsFor(css, ".dash-row"), ".dash-row").toMatch(/min-height:\s*0/);
    }
  });

  it("chaque carte garde son en-tête en haut et son corps élastique", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const block = declarationsFor(css, ".dash-block");
    expect(block).toMatch(/display:\s*flex/);
    expect(block).toMatch(/flex-direction:\s*column/);
    expect(block).toMatch(/min-height:\s*0/);
    expect(declarationsFor(css, ".dash-body")).toMatch(/flex:\s*1 0 auto/);
  });

  it("le tableau « Derniers appels » prend la hauteur disponible et défile au-delà", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    // Le corps de la carte RÉTRÉCIT (`1 1 auto`) sous sa hauteur naturelle :
    // c'est ce qui fait passer le débordement dans le conteneur défilant.
    expect(declarationsFor(css, ".calls-card .dash-body")).toMatch(/flex:\s*1 1 auto/);
    const wrap = declarationsFor(css, ".calls-card .table-wrap");
    expect(wrap).toMatch(/display:\s*flex/);
    expect(wrap).toMatch(/flex:\s*1 1 auto/);
    expect(wrap).toMatch(/min-height:\s*0/);
    // Le tableau garde son contenu et se répartit la hauteur quand il y en a :
    // au-delà, c'est la CARTE qui défile (`overflow-y: auto`, jamais `hidden`).
    expect(wrap).toMatch(/overflow-y:\s*auto/);
    expect(declarationsFor(css, ".calls-table")).toMatch(/flex:\s*1 0 auto/);
    // Les 22 px des cellules restent un PLANCHER (repli de la variable posée par
    // `fitCallsRows()` quand la zone n'est pas un multiple de la ligne) : les
    // lignes ne s'écrasent jamais et la coupure reste nette.
    expect(declarationsFor(css, ".calls-table td")).toMatch(/height:\s*var\(--calls-row-h,\s*22px\)/);
  });

  it("aucun `overflow: hidden` ne rogne le CONTENU de l'onglet", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    // La coquille, elle, EST en `overflow: hidden` (barres fixes) : ce sont les
    // panneaux et les cartes qui ne doivent jamais rogner leur contenu.
    for (const selector of ["#panel-activity", ".dash", ".dash-block", ".calls-card", ".content"]) {
      expect(declarationsFor(css, selector), selector).not.toMatch(/overflow(-y)?:\s*hidden/);
    }
    // Contre-épreuve explicite du nouveau contrat.
    expect(declarationsFor(css, "#app-shell")).toMatch(/overflow:\s*hidden/);
    expect(declarationsFor(css, ".content")).toMatch(/overflow-y:\s*auto/);
  });
});

/**
 * Échelle d'interface au-delà du FullHD — ONGLET « ACTIVITÉ » SEULEMENT.
 *
 * Demande utilisateur : « j'aurais aimé que le texte soit zoomé aussi quand la
 * fenêtre est plus grande que du fullHD parce que ça devient difficile à lire »
 * — puis restriction explicite : l'échelle ne vaut QUE pour l'onglet Activité,
 * le reste de l'application doit rester à l'échelle 1.
 *
 * Choix verrouillés ici (mesurés au navigateur, cf. rapport) :
 *   – `zoom: var(--ui-scale)` sur `#panel-activity` UNIQUEMENT (jamais
 *     `transform: scale()`, qui ne touche que le rendu et fausserait
 *     `getBoundingClientRect` / `scrollHeight`) ;
 *   – facteur = min(largeur/1920, hauteur/1080), PLANCHER 1 et PLAFOND 1.6,
 *     calculé une seule fois sur `:root` ;
 *   – hauteur du panneau zoomé divisée par le facteur
 *     (`min-height: calc(100% / var(--ui-scale))`) : sans elle, le panneau
 *     mesurerait k × la zone disponible et déborderait ;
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

describe("Mise en page — échelle d'interface au-delà du FullHD (Activité seule)", () => {
  /** Toutes les déclarations `zoom:` du CSS (blocs `@supports` compris). */
  function zoomRules(css: string): { selectors: string[]; declarations: string }[] {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const bodies = [clean, ...supportsBlocks(css).map((b) => b.body)];
    const rules: { selectors: string[]; declarations: string }[] = [];
    for (const body of bodies) {
      for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (/zoom:\s*[^;]+/.test(m[2])) {
          const rule = { selectors: m[1].split(",").map((s) => s.trim()), declarations: m[2] };
          // Le corps d'un `@supports` est scanné deux fois (CSS entier + bloc) :
          // on ne garde qu'une occurrence par règle.
          if (!rules.some((r) => r.selectors.join(",") === rule.selectors.join(",") && r.declarations === rule.declarations)) {
            rules.push(rule);
          }
        }
      }
    }
    return rules;
  }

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

  it("le `zoom` est sur `#panel-activity`, jamais sur la coquille ni en `transform: scale()`", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const scaleBlock = supportsBlocks(css).find((b) => /#panel-activity\s*\{/.test(b.body));
    expect(scaleBlock, "bloc @supports portant #panel-activity").toBeTruthy();
    const panel = declarationsFor(scaleBlock!.body, "#panel-activity");
    expect(panel).toMatch(/zoom:\s*var\(--ui-scale\)/);
    // ⚠️ VERROU : la coquille n'est plus zoomée (barre du haut, pied de page et
    // autres onglets restent à l'échelle 1).
    expect(declarationsFor(css, "#app-shell")).not.toMatch(/zoom:/);
    expect(scaleBlock!.body).not.toMatch(/#app-shell\s*\{/);
    // Le CSS SANS ses commentaires : on ne cherche pas `transform: scale()`
    // dans la prose, seulement dans les déclarations réelles.
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(declarations).not.toMatch(/transform:\s*scale\(/);
  });

  it("la hauteur du panneau zoomé est compensée par le facteur", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const panel = declarationsFor(
      supportsBlocks(css).find((b) => /#panel-activity\s*\{/.test(b.body))!.body,
      "#panel-activity",
    );
    // Zoomé par k, le panneau mesurerait k × la zone disponible sans cette
    // division. Mesuré à 2560×1346 : 1206,5 px rendus pour 1206,5 px de zone
    // (facteur 1,2463 ; hauteur de mise en page 968 px × 1,2463).
    expect(panel).toMatch(/min-height:\s*calc\(100%\s*\/\s*var\(--ui-scale\)\)/);
    // `min-height` et non `height` : au-delà de la zone disponible, c'est
    // `.content` qui défile — le panneau n'est jamais rogné.
    expect(panel).not.toMatch(/(^|;)\s*height:\s*calc/);
  });

  it("dégradation : le zoom est sous `@supports` (zoom + dvh), donc inerte ailleurs", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    const scaleBlock = supportsBlocks(css).find((b) => /--ui-scale:\s*clamp\(/.test(b.body));
    expect(scaleBlock!.guard).toMatch(/zoom:/);
    expect(scaleBlock!.guard).toMatch(/100dvh/);
    // Le calcul (`clamp`) et son application (`zoom`) vivent dans le MÊME bloc :
    // une compensation appliquée sans le zoom (ou l'inverse) déformerait le panneau.
    expect(scaleBlock!.body).toMatch(/zoom:\s*var\(--ui-scale\)/);
    expect(scaleBlock!.body).toMatch(/min-height:\s*calc\(100%\s*\/\s*var\(--ui-scale\)\)/);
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

  it("modales et écran de connexion restent à l'échelle 1 (aucun zoom)", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    // Une SEULE règle porte `zoom:` dans tout le fichier : le panneau Activité.
    const rules = zoomRules(css);
    expect(rules.length, "nombre de règles avec zoom").toBe(1);
    expect(rules[0].selectors).toEqual(["#panel-activity"]);
    expect(rules[0].declarations).toMatch(/zoom:\s*var\(--ui-scale\)/);
    // Ni la connexion, ni les overlays de modale, ni la coquille.
    expect(declarationsFor(css, ".login-screen")).not.toMatch(/zoom:/);
    for (const block of supportsBlocks(css)) {
      expect(block.body).not.toMatch(/\.holaf-modal-overlay[^{]*\{[^{}]*zoom:/);
      expect(block.body).not.toMatch(/\.holaf-modal-root[^{]*\{[^{}]*zoom:/);
      expect(block.body).not.toMatch(/\.login-screen[^{]*\{[^{}]*zoom:/);
    }
  });
});
