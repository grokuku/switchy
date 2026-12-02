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
 *      au poll de 30 s (aucun clignotement) et une frame `call` n'y touche pas.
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
      ["lines", "ms", "latency", "latencySeries"],
      ["hbars", "appels", "byKey", "keyLegend"],
    ] as const) {
      expect(body, ctor).toContain(`paintChart(parts.${block}, "${ctor}", ${series}, {`);
      expect(body, unit).toContain(`unit: "${unit}"`);
    }
    // Un bloc par graphe, dans l'ordre de la rangée.
    expect(bodyOf("buildChartsRow")).toContain('h("div", { class: "dash-row dash-row--charts" })');
    expect(bodyOf("buildChartsRow")).toContain(
      "row.append(callsBlock.block, tokensBlock.block, latencyBlock.block, byKeyBlock.block)",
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
    for (const name of ["paintCharts", "paintChart", "chartBlock", "buildChartsRow", "legendItem"]) {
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
      "const blocks = [summaryHost, chartsHost, row, recentHost].filter(Boolean)",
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
    expect(paint).toContain("const state = seriesState(legend)");
    expect(paint).toContain("block.empty.textContent = state");
    expect(paint).toContain("block.empty.hidden = state === null");
    expect(paint).toContain("block.host.hidden = state !== null");
    // Le graphique masqué ne réserve pas de place.
    expect(declarationsFor(".chart-host[hidden]")).toMatch(/display:\s*none/);
  });

  it("la légende est composée par l'hôte avec les couleurs de la brique", () => {
    const item = bodyOf("legendItem");
    expect(item).toContain("charts.toneColor(tone)");
    expect(item).toContain('swatch.style.setProperty("--swatch"');
    // Chaque graphique déclare ses séries ET sa légende depuis la même liste.
    expect(bodyOf("paintChart")).toContain("legend.map((entry) => legendItem(entry.name, entry.tone, seriesTotal(entry.values)))");
    expect(declarationsFor(".chart-legend__swatch--ok")).toMatch(/--swatch:\s*var\(--switchy-ok\)/);
    expect(declarationsFor(".chart-legend__swatch--danger")).toMatch(/--swatch:\s*var\(--switchy-danger\)/);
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
    expect(bodyOf("paintCharts")).toContain("return parts.row");
  });

  it("une frame `call` n'alimente que « Derniers appels »", () => {
    const body = bodyOf("applyLiveFrame");
    expect(body).toContain("paintRecent(false)");
    for (const forbidden of ["paintCharts", "paintChart(", "renderDashboard", "loadDashboard"]) {
      expect(body, forbidden).not.toContain(forbidden);
    }
  });

  it("la rangée de graphiques est la seule rangée non élastique du tableau", () => {
    expect(declarationsFor(".dash > .dash-row--charts")).toMatch(/flex:\s*0 0 auto/);
    expect(declarationsFor(".dash-row--charts")).toMatch(/grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
    // Aucune hauteur en pixels : la carte grandit avec son SVG.
    expect(declarationsFor(".chart-card")).not.toMatch(/(^|;)\s*height:\s*\d+px/);
  });
});
