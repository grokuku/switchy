/**
 * Graphiques du tableau de bord (statique, sans navigateur).
 *
 * Le projet n'embarque pas de DOM de test : ces règles portent sur le script et
 * la feuille servis. Elles verrouillent ce qui ne doit JAMAIS régresser :
 *
 *   1. les QUATRE constructeurs de la brique `HolafCharts` sont réellement
 *      appelés (un par graphique) — aucun tracé SVG n'est écrit à la main ;
 *   2. `configure({ injectStyles: false })` est appelé : le CSS de la brique est
 *      déjà servi par `<link>`, la brique ne doit pas injecter un `<style>` ;
 *   3. `null` (trou) est transmis TEL QUEL à la brique — jamais `|| 0` : un
 *      créneau sans donnée n'est pas un créneau à zéro ;
 *   4. chaque graphique a un état vide ÉCRIT (pas un cadre blanc muet) et un
 *      bandeau de couverture conditionné par `coverage.complete` ;
 *   5. le rafraîchissement passe par `handle.update()` : les `<svg>` survivent
 *      au poll de 30 s (aucun clignotement) et une frame `call` n'y touche pas ;
 *   6. la légende, l'infobulle et la taille de texte viennent de la BRIQUE
 *      (holaf-charts 0.5.0 : `legend`, `tooltip`, `fontSizePx` — l'hôte ne
 *      recompose plus de légende à la main.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let js = "";
let css = "";
let html = "";

beforeEach(async () => {
  env = makeTestEnv();
  js = (await request(env.app).get("/app.js")).text;
  css = (await request(env.app).get("/styles.css")).text;
  html = (await request(env.app).get("/")).text;
});

afterEach(() => env.cleanup());

/** Corps d'une fonction déclarée par `function nom(...) { … }`. */
function bodyOf(name: string): string {
  const start = js.indexOf(`function ${name}(`);
  expect(start, `fonction ${name}`).toBeGreaterThan(-1);
  const open = js.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < js.length; i++) {
    if (js[i] === "{") depth++;
    else if (js[i] === "}") {
      depth--;
      if (depth === 0) return js.slice(open, i + 1);
    }
  }
  throw new Error(`corps non terminé : ${name}`);
}

/** Déclarations d'un sélecteur CSS exact. */
function declarationsFor(selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].split(",").map((part) => part.trim()).includes(selector))
    .map((match) => match[2])
    .join("\n");
}

/** Le script SANS les commentaires (seul le code exécuté compte). */
function codeOnly(): string {
  return js
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
}

describe("Graphiques — la brique fait tout le tracé", () => {
  it("appelle les quatre constructeurs de HolafCharts, un par graphique", () => {
    const body = bodyOf("paintCharts");
    for (const [ctor, unit, block, series] of [
      ["barsStacked", "appels", "calls", "callSeries"],
      ["stackedArea", "tokens", "tokens", "tokenSeries"],
      ["hbars", "appels", "byKey", "keyLegend"],
    ] as const) {
      expect(body, ctor).toContain(`paintChart(parts.${block}, "${ctor}", ${series}, {`);
      expect(body, unit).toContain(`unit: "${unit}"`);
    }
    // Le graphique « Latence » a DEUX vues (bascule C ⇄ B) : il passe par
    // `paintLatency`, qui appelle la brique avec `barsGrouped` (défaut) ou
    // `lines` (points + deux axes) — jamais un tracé maison.
    expect(body).toContain("paintLatency(parts.latency, latencySeries, latencyLabels)");
    const latency = bodyOf("paintLatency");
    expect(latency).toContain('paintChart(block, "barsGrouped", series, {');
    expect(latency).toContain('paintChart(block, "lines", series, {');
    expect(latency).toContain('unit: "ms"');
    // Un bloc par graphe, dans l'ordre de la rangée 1.
    expect(bodyOf("buildChartsRow")).toContain('h("div", { class: "dash-row dash-row--trends" })');
    expect(bodyOf("buildChartsRow")).toContain(
      "trends.append(callsBlock.block, tokensBlock.block, latencyBlock.block)",
    );
    // La brique est résolue une fois, depuis la globale déjà chargée.
    expect(js).toContain("const charts = window.HolafCharts || null");
  });

  it("configure la brique SANS injection de styles (CSS déjà servi par <link>)", () => {
    expect(js).toContain("charts.configure({ injectStyles: false })");
    expect(html).toContain('href="vendor/holaf/holaf-charts.css"');
    // Aucune feuille de la brique n'est injectée par le script.
    expect(codeOnly()).not.toContain("holaf-chart-style");
  });

  it("n'écrit AUCUN SVG de graphique à la main dans app.js", () => {
    // Un seul `createElementNS` subsiste : l'utilitaire `svgEl` de la
    // sparkline EXISTANTE de la carte « En ce moment » (hors périmètre).
    expect((codeOnly().match(/createElementNS/g) ?? [])).toHaveLength(1);
    for (const name of ["paintCharts", "paintChart", "chartBlock", "buildChartsRow"]) {
      const body = bodyOf(name);
      expect(body, name).not.toContain("createElementNS");
      expect(body, name).not.toContain("svgEl(");
      expect(body, name).not.toContain("document.createElement");
    }
  });

  it("la brique absente ne laisse pas de cadre vide", () => {
    const body = bodyOf("paintCharts");
    expect(body).toContain("if (!charts || typeof charts.barsStacked !== \"function\") return null");
    // `renderDashboard` n'insère que ce qui existe.
    expect(bodyOf("renderDashboard")).toContain(
      "const blocks = [summaryHost, chartRows && chartRows.trends, panelsRow, bottomRow].filter(Boolean)",
    );
  });
});

describe("Graphiques — `null` préservé jusqu'à la brique", () => {
  it("la conversion de valeur ne fabrique JAMAIS un zéro", () => {
    const body = bodyOf("seriesValue");
    expect(body).toContain("typeof raw === \"number\" && Number.isFinite(raw) ? raw : null");
    // Aucun `|| 0` (ni équivalent) dans la fabrication des séries.
    const charts = bodyOf("paintCharts");
    expect(charts).not.toContain("|| 0");
    expect(charts).not.toMatch(/Number\([^)]*\)\s*\|\|/);
  });

  it("un seau `null` du backend reste `null` dans la série", () => {
    const body = bodyOf("paintCharts");
    // Tokens et latence : seau `null` → trou, valeurs sinon telles quelles.
    expect(body).toContain("bucket ? seriesValue(bucket.prompt) : null");
    expect(body).toContain("bucket ? seriesValue(bucket.completion) : null");
    expect(body).toContain("bucket ? seriesValue(bucket.avgMs) : null");
    expect(body).toContain("bucket ? seriesValue(bucket.maxMs) : null");
    // Un `0` explicite des compteurs d'appels traverse intact.
    expect(body).toContain("bucket ? seriesValue(bucket.ok) : null");
    expect(body).toContain("bucket ? seriesValue(bucket.aborted) : null");
    expect(body).toContain("bucket ? seriesValue(bucket.error) : null");
  });

  it("les trois séries temporelles partagent les étiquettes du backend", () => {
    const body = bodyOf("paintCharts");
    for (const part of ["calls", "tokens", "latency"]) {
      expect(body, part).toContain(`seriesLabels(data.${part})`);
      expect(body, part).toContain(`seriesBuckets(data.${part})`);
    }
  });

  it("la répartition par clé vient de `series.byKey`", () => {
    const body = bodyOf("paintCharts");
    expect(body).toContain("Array.isArray(data.byKey) ? data.byKey : []");
    expect(body).toContain("row ? seriesValue(row.calls) : null");
  });
});

describe("Graphiques — état vide, légende et unités", () => {
  it("une série sans valeur affiche un texte, jamais un cadre muet", () => {
    const state = bodyOf("seriesState");
    // Que des trous → « aucune donnée » ; que des zéros → « rien à représenter ».
    expect(state).toContain('"Aucune donnée sur cette période."');
    expect(state).toContain('"Rien à représenter sur cette période."');
    const paint = bodyOf("paintChart");
    expect(paint).toContain("const state = seriesState(series)");
    expect(paint).toContain("block.empty.textContent = state");
    expect(paint).toContain("block.empty.hidden = state === null");
    expect(paint).toContain("block.host.hidden = state !== null");
    // Le graphique masqué ne réserve pas de place.
    expect(declarationsFor(".chart-host[hidden]")).toMatch(/display:\s*none/);
  });

  it("la légende est celle de la brique : `legend: true` sur les quatre graphes", () => {
    // Une SEULE déclaration d'options, partagée : impossible d'en oublier un.
    expect(js).toContain("const chartOptions = { fontSizePx: 11, legend: true, tooltip: true }");
    // 3 graphes dans `paintCharts` + les 2 vues du graphe « Latence ».
    const spreads = (bodyOf("paintCharts").match(/\.\.\.chartOptions,/g) ?? []).length;
    expect(spreads).toBe(3);
    expect((bodyOf("paintLatency").match(/\.\.\.chartOptions,/g) ?? []).length).toBe(2);
    // Chaque spec de la rangée porte bien les options communes (ordre 1→3).
    for (const ctor of ["barsStacked", "stackedArea", "hbars"]) {
      const call = new RegExp(`paintChart\\(parts\\.\\w+, "${ctor}", \\w+, \\{\\s*\\.\\.\\.chartOptions,`);
      expect(bodyOf("paintCharts")).toMatch(call);
    }
    for (const ctor of ["barsGrouped", "lines"]) {
      const call = new RegExp(`paintChart\\(block, "${ctor}", series, \\{\\s*\\.\\.\\.chartOptions,`);
      expect(bodyOf("paintLatency")).toMatch(call);
    }
    // Le CSS de la brique (servi par `<link>`) porte la légende et l'infobulle :
    // elles vivent en HTML dans le conteneur, JAMAIS dans le `<svg>`.
    expect(html).toContain('href="vendor/holaf/holaf-charts.css"');
    // ⚠️ La hauteur de la légende est déduite de la boîte de l'hôte : sans cela,
    // le `<svg>` (dont la hauteur de repère est calculée pour remplir l'hôte)
    // la pousserait sous le bord et `overflow: hidden` la rognerait.
    expect(bodyOf("fitCharts")).toContain('querySelector(".holaf-chart__legend")');
    expect(bodyOf("fitCharts")).toContain("const avail = rect.height / zoomFactor - legendHeight");
  });

  it("n'a plus AUCUNE légende maison (ni balisage, ni fonction, ni CSS)", () => {
    // La brique en fournit une depuis 0.2.0 : la doubler était redondant.
    expect(codeOnly()).not.toContain("chart-legend");
    expect(codeOnly()).not.toContain("legendItem");
    expect(codeOnly()).not.toContain("seriesTotal");
    expect(css).not.toContain(".chart-legend");
    // `chartBlock` ne crée plus que le titre : aucune liste dans l'en-tête.
    expect(bodyOf("chartBlock")).not.toContain('h("ul"');
    expect(bodyOf("chartBlock")).toContain('return { block, titleEl, host, empty, handle: null, title }');
  });

  it("chaque graphique porte un titre avec sa période et son unité", () => {
    expect(bodyOf("chartBlock")).toContain('h("h3", { class: "dash-title" })');
    expect(bodyOf("paintChart")).toContain('h("b", { class: "chart-period", text: periodLabel() })');
    // L'unité est passée à la brique (elle la dessine en légende d'axe).
    const paint = bodyOf("paintChart");
    expect(paint).toContain("block.handle = charts[type](block.host, spec)");
  });
});

describe("Graphiques — couverture honnête", () => {
  it("le bandeau n'apparaît que si la période dépasse l'historique", () => {
    const body = bodyOf("paintCoverage");
    expect(body).toContain("if (!info || info.complete === true)");
    expect(body).toContain("banner.hidden = true");
    expect(body).toContain("Données disponibles depuis le ${formatDate(info.from)}");
    expect(body).toContain('info.reason === "no-data"');
    // Le bandeau existe dans le balisage, masqué par défaut.
    const banner = /<p[^>]*id="dash-coverage"[^>]*>/.exec(html)?.[0] ?? "";
    expect(banner).toContain("hidden");
    expect(banner).toContain('role="status"');
    expect(declarationsFor(".dash-coverage")).toMatch(/font-size:\s*10px/);
  });

  it("la couverture est peinte à chaque rendu des agrégats", () => {
    expect(bodyOf("renderDashboard")).toContain("paintCoverage(data.coverage)");
    // Et effacée quand il n'y a plus de données du tout.
    expect(bodyOf("renderDashboard")).toContain("paintCoverage(null)");
  });
});

describe("Graphiques — rafraîchissement sans clignotement", () => {
  it("le handle est réutilisé (`update`) au lieu d'être recréé", () => {
    const body = bodyOf("paintChart");
    expect(body).toContain("if (!block.handle) block.handle = charts[type](block.host, spec)");
    expect(body).toContain("else block.handle.update(spec)");
    // La rangée elle-même est PERSISTANTE d'un rendu à l'autre.
    expect(js).toContain("let chartsRow = null");
    expect(bodyOf("paintCharts")).toContain("const parts = chartsRow || buildChartsRow()");
    // Le bloc de répartition par clé est PERSISTANT lui aussi : la rangée 2 est
    // reconstruite autour de lui, son `<svg>` survit donc au rafraîchissement.
    expect(bodyOf("paintCharts")).toContain("return { trends: parts.trends, byKey: parts.byKey.block }");
  });

  it("une frame `call` n'alimente que « Derniers appels »", () => {
    const body = bodyOf("applyLiveFrame");
    expect(body).toContain("paintRecent(false)");
    for (const forbidden of ["paintCharts", "paintChart(", "renderDashboard", "loadDashboard"]) {
      expect(body, forbidden).not.toContain(forbidden);
    }
  });

  it("les graphes occupent la rangée 1 et suivent la place réelle (aucune hauteur figée)", () => {
    // Rangée 1 : trois colonnes égales, la plus forte des trois rangées.
    expect(declarationsFor(".dash-row--trends")).toMatch(
      /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
    );
    // Le corps de la carte de graphique est une colonne flex : la place laissée
    // par la rangée descend jusqu'à l'hôte du SVG.
    expect(declarationsFor(".chart-card .chart-body")).toMatch(/flex:\s*1 1 auto/);
    expect(declarationsFor(".chart-host")).toMatch(/flex:\s*1 1 auto/);
    // ⚠️ `overflow: hidden` sur l'hôte : sans lui, la hauteur naturelle du SVG
    // remonterait comme minimum de piste et la rangée refuserait de rétrécir.
    expect(declarationsFor(".chart-host")).toMatch(/overflow:\s*hidden/);
    // Aucune hauteur en pixels : la carte grandit avec son SVG.
    expect(declarationsFor(".chart-card")).not.toMatch(/(^|;)\s*height:\s*\d+px/);
  });

  it("la hauteur de repère du graphique est déduite de la boîte, pas figée", () => {
    // `fitCharts()` calcule le repère (`1000 × height`) pour ATTEINDRE une
    // hauteur rendue cible, en ARRONDISSANT VERS LE BAS : la hauteur rendue
    // vaut `largeur × repère / 1000`, donc arrondir au plus proche faisait
    // dépasser l'hôte de 0,2 à 0,3 px (mesuré) — dépassement que seul
    // `overflow: hidden` de l'hôte masquait, c'est-à-dire du rognage.
    expect(bodyOf("fitCharts")).toContain("height = Math.floor((target * 1000 * 100) / width) / 100");
    // …et retombe sur la hauteur naturelle du bloc quand la boîte est inutilisable.
    expect(bodyOf("fitCharts")).toContain("let height = block.baseHeight");
    // La place MESURÉE n'est utilisable que si la rangée a une hauteur IMPOSÉE
    // (grille pondérée) ; ailleurs la cible se déduit des largeurs.
    expect(bodyOf("fitCharts")).toContain('getComputedStyle(dash).display === "grid"');
    expect(bodyOf("fitCharts")).toContain("target = Math.min(...boxes.map((box) => box.avail))");
    expect(bodyOf("fitCharts")).toContain("box.block.baseHeight * box.width");
    // Rendu complet appelé une fois les cartes dans le document (mesure).
    expect(bodyOf("renderDashboard")).toContain("host.replaceChildren(...blocks)");
    expect(bodyOf("renderDashboard")).toContain("scheduleFit()");
    expect(js).toContain('window.addEventListener("resize", () => scheduleFit())');
  });

  it("les trois graphes de la rangée 1 ont la MÊME hauteur rendue", () => {
    // Une cible COMMUNE par groupe : la carte la plus étroite donne la hauteur
    // rendue, chaque carte en déduit SON repère — une carte deux fois plus
    // large (sous 1600 px) n'est donc plus deux fois plus haute.
    expect(bodyOf("chartGroups")).toContain(
      "[chartsRow.calls, chartsRow.tokens, chartsRow.latency]",
    );
    const body = bodyOf("fitCharts");
    expect(body).toContain("for (const group of chartGroups())");
    expect(body).toContain("let target = 0");
    expect(body).toContain("for (const { block, width } of boxes)");
    // Aucune hauteur en pixels figée côté feuille : le corps reste élastique.
    expect(declarationsFor(".chart-card .chart-body")).toMatch(/flex:\s*1 1 auto/);
  });

  it("aucune carte de graphique ne déborde : recalcul sur la place RÉELLE", () => {
    // Le déclencheur est un `ResizeObserver` sur l'hôte : il voit l'apparition
    // du bandeau de couverture, un changement de thème ou de polices, là où
    // l'évènement `resize` de la fenêtre ne voit rien.
    expect(js).toContain("new ResizeObserver(() => scheduleFit())");
    expect(js).toContain("boxObserver.observe(el)");
    expect(bodyOf("observeCharts")).toContain("observeBox(block.host)");
    // Le bandeau de couverture est peint AVANT la mesure : il retire de la
    // hauteur à la rangée 1, mesurer avant lui rognait le bas des graphes.
    const render = bodyOf("renderDashboard");
    expect(render.indexOf("paintCoverage(data.coverage)")).toBeGreaterThan(-1);
    expect(render.indexOf("paintCoverage(data.coverage)")).toBeLessThan(
      render.indexOf("scheduleFit()"),
    );
    // Le thème est aussi un déclencheur (polices ⇒ hauteurs).
    expect(bodyOf("applyTheme")).toContain("scheduleFit()");
    // Aucun agrandissement par transformation : une seule règle `zoom:`
    // subsiste dans la feuille (verrouillée par ui-layout), et jamais ici.
    expect(js).not.toContain("transform: scale");
  });

  it("la coupure de « Derniers appels » est propre (jamais de demi-ligne)", () => {
    const body = bodyOf("fitCallsRows");
    // Nombre ENTIER de lignes visibles, hauteur de ligne = place / n.
    expect(body).toContain("Math.floor(room / rowHeight)");
    expect(body).toContain('card.style.setProperty("--calls-row-h"');
    // La hauteur posée est retirée avant chaque mesure (aucune dérive).
    expect(body).toContain('card.style.removeProperty("--calls-row-h")');
    // Rien n'est figé quand toutes les lignes tiennent.
    expect(body).toContain("if (visible <= 0 || visible >= total) return");
    // Et la feuille honore la variable, avec la hauteur naturelle en repli.
    expect(declarationsFor(".calls-table td")).toMatch(/height:\s*var\(--calls-row-h,\s*22px\)/);
    // Le recalcul suit les changements de place de la carte et du tableau.
    expect(bodyOf("observeCharts")).toContain("observeBox(dashHosts.recent)");
    expect(bodyOf("paintRecent")).toContain("scheduleFit()");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("Graphique « Latence » — deux vues (C par défaut) + bouton bascule", () => {
  /** Source d'une fonction déclarée par `function nom(...) { … }`. */
  function fnSrc(name: string): string {
    const start = js.indexOf(`function ${name}(`);
    expect(start, `fonction ${name}`).toBeGreaterThan(-1);
    const open = js.indexOf("{", start);
    return js.slice(start, open + bodyOf(name).length);
  }
  /** Le bloc `LATENCY_CAPS = [...]` tel qu'écrit dans app.js. */
  function capsSrc(): string {
    const m = /const LATENCY_CAPS = (\[[^\]]*\]);/.exec(js);
    expect(m, "LATENCY_CAPS").not.toBeNull();
    return m![1];
  }
  /** Le bloc `LATENCY_MODE_KEY = "…";` tel qu'écrit dans app.js. */
  function keySrc(): string {
    const m = /const LATENCY_MODE_KEY = ("[^"]*");/.exec(js);
    expect(m, "LATENCY_MODE_KEY").not.toBeNull();
    return `const LATENCY_MODE_KEY = ${m![1]};`;
  }

  it("la vue par défaut est la variante C (barres groupées par heure)", () => {
    // `latencyMode()` ne renvoie « points » que sur la valeur stockée exacte :
    // tout le reste (stockage vide, valeur inconnue, stockage indisponible) ⇒
    // « bars » (variante C), la plus lisible pour des heures éparses.
    const api = new Function(
      "window",
      `${keySrc()}\n${fnSrc("latencyMode")}\n${fnSrc("saveLatencyMode")}\nreturn { latencyMode, saveLatencyMode };`,
    )({ localStorage: { getItem: () => null, setItem: () => {} } });
    expect(api.latencyMode()).toBe("bars");
    // Le branchement par défaut de `paintLatency` est bien `barsGrouped`.
    const latency = bodyOf("paintLatency");
    expect(latency).toContain('if (latencyMode() === "points")');
    expect(latency).toContain('paintChart(block, "lines", series, {');
    expect(latency).toContain('paintChart(block, "barsGrouped", series, {');
    expect(latency.indexOf('"lines"')).toBeLessThan(latency.indexOf('"barsGrouped"'));
  });

  it("le choix est mémorisé dans `switchy.latency.chartMode` et relu au démarrage", () => {
    const store = new Map<string, string>();
    const win = {
      localStorage: {
        getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
        setItem: (k: string, v: string) => void store.set(k, v),
      },
    };
    const api = new Function(
      "window",
      `${keySrc()}\n${fnSrc("latencyMode")}\n${fnSrc("saveLatencyMode")}\nreturn { latencyMode, saveLatencyMode };`,
    )(win);
    expect(store.size).toBe(0);
    api.saveLatencyMode("points");
    expect(store.get("switchy.latency.chartMode")).toBe("points");
    expect(api.latencyMode()).toBe("points");
    api.saveLatencyMode("bars");
    expect(store.get("switchy.latency.chartMode")).toBe("bars");
    // Valeur inconnue / corrompue ⇒ défaut ; valeur écrite inconnue ⇒ « bars ».
    store.set("switchy.latency.chartMode", "camembert");
    expect(api.latencyMode()).toBe("bars");
    api.saveLatencyMode("camembert");
    expect(store.get("switchy.latency.chartMode")).toBe("bars");
    // Stockage indisponible (mode privé strict) : aucune exception, défaut.
    const broken = new Function(
      "window",
      `${keySrc()}\n${fnSrc("latencyMode")}\n${fnSrc("saveLatencyMode")}\nreturn { latencyMode, saveLatencyMode };`,
    )({
      localStorage: {
        getItem: () => {
          throw new Error("refusé");
        },
        setItem: () => {
          throw new Error("refusé");
        },
      },
    });
    expect(broken.latencyMode()).toBe("bars");
    expect(() => broken.saveLatencyMode("points")).not.toThrow();
  });

  it("le bouton bascule est un vrai <button type=button> dans l'en-tête de la carte", () => {
    const btn = bodyOf("latencyToggleButton");
    expect(btn).toContain('h("button", {');
    expect(btn).toContain('attrs: { type: "button" }');
    expect(btn).toContain('class: "chart-toggle"');
    expect(btn).toContain('on: { click: () => toggleLatencyView(chartsRow && chartsRow.latency) }');
    // Posé dans l'en-tête de LA CARTE « Latence », et sur elle seule.
    const row = bodyOf("buildChartsRow");
    expect(row).toContain('const latencyBlock = chartBlock("Latence", latencyToggleButton())');
    expect(row).toContain("latencyBlock.toggle = latencyBlock.block.querySelector(\".chart-toggle\")");
    expect((row.match(/latencyToggleButton\(\)/g) ?? []).length).toBe(1);
    const block = bodyOf("chartBlock");
    expect(block).toContain("if (extra) head.append(extra)");
    // Libellés courts + aria/title explicites (jamais un bouton muet).
    expect(js).toContain('short: "Barres"');
    expect(js).toContain('short: "Points"');
    expect(js).toContain("Vue : barres par heure — cliquer pour afficher les points et deux axes");
    expect(js).toContain("Vue : points et deux axes — cliquer pour afficher les barres par heure");
    const sync = bodyOf("syncLatencyToggle");
    expect(sync).toContain("btn.textContent = meta.short");
    expect(sync).toContain('btn.setAttribute("aria-label", meta.aria)');
    expect(sync).toContain('btn.setAttribute("title", meta.aria)');
    expect(sync).toContain('btn.setAttribute("data-mode", mode)');
    // Le bouton est mis à jour à CHAQUE rendu du graphique.
    expect(bodyOf("paintLatency")).toContain("syncLatencyToggle(block)");
    // Il a un style (petit bouton discret de l'en-tête, focus visible).
    expect(declarationsFor(".chart-toggle")).toMatch(/cursor:\s*pointer/);
    expect(declarationsFor(".chart-toggle:focus-visible")).toMatch(/outline:/);
  });

  it("le clic redessine CETTE carte seulement — sans rechargement ni appel API", () => {
    const body = bodyOf("toggleLatencyView");
    // Bascule + mémorisation.
    expect(body).toContain('saveLatencyMode(latencyMode() === "bars" ? "points" : "bars")');
    // Re-rendu depuis la DERNIÈRE série reçue (aucune requête).
    expect(body).toContain("paintLatency(block, block.seriesData, Array.isArray(block.labels) ? block.labels : [])");
    expect(body).toContain("scheduleFit()");
    // Interdits : ni rechargement, ni nouvel appel réseau, ni autre graphique.
    for (const forbidden of [
      "fetch(",
      "loadDashboard",
      "renderDashboard",
      "paintCharts",
      "location",
      "reload",
      "paintChart(parts.",
    ]) {
      expect(body, forbidden).not.toContain(forbidden);
    }
    // `paintLatency` mémorise les étiquettes : sans elles, le re-rendu au clic
    // perdrait l'axe X.
    expect(bodyOf("paintLatency")).toContain("block.labels = labels");
  });

  it("changer de TYPE recrée l'instance de la brique ; à type égal, `update()` suffit", () => {
    const body = bodyOf("paintChart");
    expect(body).toContain("if (block.handle && block.type !== type) {");
    expect(body).toContain("block.handle.destroy();");
    expect(body).toContain("if (!block.handle) block.handle = charts[type](block.host, spec)");
    expect(body).toContain("else block.handle.update(spec)");
    // L'ancien handle est détruit AVANT d'en créer un autre (jamais d'update
    // d'un handle `lines` avec un spec `barsGrouped`).
    expect(body.indexOf("block.handle.destroy();")).toBeLessThan(
      body.indexOf("block.handle = charts[type](block.host, spec)"),
    );
  });

  it("variante C : `barsGrouped`, plafond d'échelle dérivé des données", () => {
    const latency = bodyOf("paintLatency");
    expect(latency).toContain("ticks: LATENCY_TICKS");
    expect(latency).toContain("yCap: latencyCap(series)");
    // Paliers lisibles 6 / 12 / 30 / 60 s : 60 s / 6 graduations = 10 s.
    expect(capsSrc()).toContain("60000");
    expect(capsSrc()).toContain("6000");
    expect(bodyOf("latencyCap")).toContain("for (const cap of LATENCY_CAPS) if (max <= cap) return cap");
    // Règle : plus grand maximum FINI → premier palier ≥ lui ; au-delà, 60 s.
    const latencyCap = new Function(
      `const LATENCY_CAPS = ${capsSrc()};${fnSrc("latencyCap")};return latencyCap;`,
    )() as (series: Array<{ values: unknown[] }>) => number;
    expect(latencyCap([{ values: [null, null] }])).toBe(6000);
    expect(latencyCap([{ values: [4200, null] }])).toBe(6000);
    expect(latencyCap([{ values: [6000] }])).toBe(6000);
    expect(latencyCap([{ values: [6100, 400000] }])).toBe(60000);
    expect(latencyCap([{ values: [7000] }])).toBe(12000);
    expect(latencyCap([{ values: [30000] }])).toBe(30000);
    expect(latencyCap([{ values: [30001] }])).toBe(60000);
    // Un trou n'est jamais compté comme 0 ni comme une valeur, et une valeur
    // non finie est ignorée.
    expect(latencyCap([{ values: [null, 30000] }])).toBe(30000);
    expect(latencyCap([{ values: [Number.NaN, Infinity, 5000] }])).toBe(6000);
    expect(latencyCap([])).toBe(6000);
  });

  it("variante B : `lines` avec marqueurs ET deux axes (moyenne / maximum)", () => {
    const latency = bodyOf("paintLatency");
    expect(latency).toContain("points: true");
    expect(latency).toContain('axes: { left: "moyenne · ms", right: "maximum · ms" }');
    // La série « maximum » reste en pointillé (comme dans le mockup B).
    expect(bodyOf("paintCharts")).toContain('name: "maximum", tone: "warn", dashed: true');
    expect(latency).toContain("dashed: Boolean(entry.dashed)");
  });

  it("`null` reste un trou dans les DEUX vues (jamais un zéro)", () => {
    const latency = bodyOf("paintLatency");
    expect(latency).not.toContain("|| 0");
    expect(latency).not.toMatch(/Number\([^)]*\)\s*\|\|/);
    const charts = bodyOf("paintCharts");
    expect(charts).toContain("bucket ? seriesValue(bucket.avgMs) : null");
    expect(charts).toContain("bucket ? seriesValue(bucket.maxMs) : null");
    // Les valeurs traversent TELLES QUELLES dans les deux vues.
    expect(latency).toContain("values: entry.values");
  });
});
