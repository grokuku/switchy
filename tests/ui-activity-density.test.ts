/**
 * Onglet « Activité » — grille en TROIS rangées, dense.
 *
 * Verrouille la structure servie (le projet n'embarque pas de DOM de test) :
 * huit KPI dans le bandeau, puis
 *   – rangée 1 : appels dans le temps · tokens dans le temps · latence ;
 *   – rangée 2 : répartition par clé · synthèse de la période (« 24 h ») · tokens ;
 *   – rangée 3 : « En ce moment » (1/3) · « Derniers appels » (2/3).
 * On y verrouille aussi la répartition VERTICALE (poids explicites, favorables
 * aux graphes, sans aucune hauteur en pixels), le plafond d'affichage des
 * appels récents et le défilement INTERNE de cette carte.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";
import { DASHBOARD_RECENT_LIMIT } from "../src/llm/dashboard.js";

let env: TestEnv;
let js = "";
let css = "";

beforeEach(async () => {
  env = makeTestEnv();
  js = (await request(env.app).get("/app.js")).text;
  css = (await request(env.app).get("/styles.css")).text;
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

/** Déclarations d'un sélecteur CSS exact (blocs `@media` / `@supports` compris). */
function declarationsFor(selector: string): string {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].split(",").map((part) => part.trim()).includes(selector))
    .map((match) => match[2])
    .join("\n");
}

describe("Activité — bandeau et grille en trois rangées", () => {
  it("expose les huit KPI du bandeau, dont tokens et concurrence", () => {
    const body = bodyOf("renderSummaryBlock");
    expect((body.match(/dashboardStat\(/g) ?? [])).toHaveLength(8);
    // Les libellés à période sont DYNAMIQUES (sélecteur de durée) ; ceux qui
    // n'en portent pas restent littéraux.
    expect(body).toContain("`Appels · ${periodLabel()}`");
    expect(body).toContain("`Tokens · ${periodLabel()}`");
    for (const label of [
      "Réussite",
      "Replis",
      "Sautés charge",
      "Affinité cache",
      "Latence moy. / max",
      "En cours / attente",
    ]) {
      expect(body, label).toContain(`"${label}"`);
    }
    expect(declarationsFor(".kpi-grid")).toMatch(/grid-template-columns:\s*repeat\(8,\s*minmax\(0,\s*1fr\)\)/);
  });

  it("range les cartes dans TROIS rangées, dans l'ordre séries → chiffres → direct/appels", () => {
    const body = bodyOf("renderDashboard");

    // Rangée 1 : la rangée PERSISTANTE des trois séries temporelles.
    expect(bodyOf("buildChartsRow")).toContain('h("div", { class: "dash-row dash-row--trends" })');
    expect(bodyOf("buildChartsRow")).toContain(
      "trends.append(callsBlock.block, tokensBlock.block, latencyBlock.block)",
    );

    // Rangée 2 : répartition par clé (bloc persistant) PUIS « 24 h » et « Tokens ».
    expect(body).toContain('h("div", { class: "dash-row dash-row--panels" })');
    expect(body).toMatch(
      /panelsRow\.append\(\s*\.\.\.\[chartRows && chartRows\.byKey, keyHost, renderTokensBlock\(data\.tokens\)\]/,
    );

    // Rangée 3 : direct (1/3) puis appels (2/3).
    expect(body).toContain('h("div", { class: "dash-row dash-row--bottom" })');
    expect(body).toContain("bottomRow.append(liveHost, recentHost)");

    // Ordre des rangées dans le DOM : KPI → rangée 1 → rangée 2 → rangée 3.
    const order = /const blocks = \[([^\]]*)\]/.exec(body)?.[1] ?? "";
    expect(order.replace(/\s/g, "")).toBe(
      "summaryHost,chartRows&&chartRows.trends,panelsRow,bottomRow",
    );
    expect(body).toContain("host.replaceChildren(...blocks)");
    // Plus aucune rangée de l'ancienne disposition.
    expect(js).not.toContain("dash-row--top");
    expect(js).not.toContain("dash-row--charts");
  });

  it("fait trois colonnes ÉGALES aux rangées 1 et 2, et 1fr / 2fr à la rangée du bas", () => {
    // `minmax(0, 1fr)` et non `1fr` : sans minimum nul une piste refuse de
    // descendre sous la largeur minimale de son contenu (débordement).
    expect(declarationsFor(".dash-row--trends")).toMatch(
      /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
    );
    expect(declarationsFor(".dash-row--panels")).toMatch(
      /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/,
    );
    // « En ce moment » 1/3, « Derniers appels » 2/3 : à parts égales le direct
    // serait troué de vide et le tableau étouffé.
    expect(declarationsFor(".dash-row--bottom")).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*2fr\)/,
    );
  });

  it("pondère les rangées (graphes > chiffres > bas) SANS hauteur en pixels", () => {
    const weights = /grid-template-rows:\s*auto\s+minmax\(0,\s*([\d.]+)fr\)\s+minmax\(min-content,\s*([\d.]+)fr\)\s+minmax\(0,\s*([\d.]+)fr\)/.exec(
      declarationsFor(".dash"),
    );
    expect(weights, "poids des trois rangées").toBeTruthy();
    const [, row1, row2, row3] = weights!.map(Number);
    // Rangée 1 (graphes) la plus forte ; rangée 2 (chiffres) protégée par son
    // `min-content` ; rangée 3 (tableau qui défile) la plus faible.
    expect(row1).toBeGreaterThan(row2);
    expect(row2).toBeGreaterThan(row3);

    for (const selector of [
      ".dash",
      ".dash-row",
      ".dash-row--trends",
      ".dash-row--panels",
      ".dash-row--bottom",
    ]) {
      const declarations = declarationsFor(selector);
      expect(declarations, selector).not.toMatch(/(^|;)\s*height:\s*\d+px/);
      expect(declarations, selector).toMatch(/min-height:\s*0|minmax\(0|min-content/);
    }
    // La chaîne flex/grid laisse chaque carte rétrécir (aucun rognage).
    expect(declarationsFor(".dash-block")).toMatch(/min-height:\s*0/);
  });

  it("borne le tableau à huit appels et laisse la CARTE défiler en interne", () => {
    // Douze lignes côté serveur (inchangé) : le plafond d'AFFICHAGE est client.
    expect(DASHBOARD_RECENT_LIMIT).toBe(12);
    expect(js).toContain("const RECENT_LIMIT = 8");
    expect(bodyOf("renderRecentBlock")).toContain(".slice(0, RECENT_LIMIT)");

    // La carte ne prend plus la hauteur de son contenu : c'est la rangée qui la
    // donne, et le tableau défile au-delà (demande utilisateur explicite).
    const wrap = declarationsFor(".calls-card .table-wrap");
    expect(wrap).toMatch(/overflow-y:\s*auto/);
    expect(wrap).toMatch(/min-height:\s*0/);
    expect(declarationsFor(".calls-card .dash-body")).toMatch(/flex:\s*1 1 auto/);
    // ⚠️ `overflow-y: auto` n'est PAS un rognage : le contenu reste atteignable.
    for (const selector of ["#panel-activity", ".dash", ".dash-block", ".calls-card"]) {
      expect(declarationsFor(selector), selector).not.toMatch(/overflow(-y)?:\s*(hidden|clip)/);
    }

    // La densité des lignes garde son plancher de 22 px (repli de `--calls-row-h`,
    // que `fitCallsRows()` ne pose que pour obtenir une coupure NETTE).
    expect(declarationsFor(".calls-table td")).toMatch(/height:\s*var\(--calls-row-h,\s*22px\)/);
    expect(declarationsFor(".calls-table td")).toMatch(/line-height:\s*14px/);
  });

  it("garde le badge de motif, son infobulle et le code HTTP", () => {
    const row = bodyOf("recentRow");
    expect(row).toContain("reason-badge");
    expect(row).toContain("reasonTitle(entry)");
    expect(js).toContain("const REASON_LABELS = {");
    expect(bodyOf("resultBadge")).toContain("entry.status");
  });

  it("garde la densité verticale de l'onglet et son en-tête sur une seule rangée", () => {
    // Marge verticale du contenu plus serrée que l'horizontale.
    expect(declarationsFor(".content")).toMatch(/padding:\s*clamp\(12px,\s*1\.7vw,\s*18px\)/);
    expect(declarationsFor("#panel-activity .panel-head")).toMatch(/margin-bottom:\s*7px/);
    // En-tête : titre à gauche, contrôles à droite, centrés verticalement, et
    // JAMAIS de troncature du titre (le groupe de contrôles passe à la ligne).
    const head = declarationsFor("#panel-activity > .panel-head");
    expect(head).toMatch(/align-items:\s*center/);
    expect(head).toMatch(/flex-wrap:\s*wrap/);
    expect(head).not.toMatch(/overflow/);
    expect(declarationsFor("#panel-activity .panel-head-text")).toMatch(/flex:\s*0 0 auto/);
    // Le paragraphe de sous-titre a été retiré : aucun texte résiduel.
    expect(declarationsFor("#panel-activity .panel-hint")).toBe("");
  });

  it("ne porte toujours qu'UNE seule règle `zoom:` (le panneau Activité)", () => {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
    // `@supports (zoom: …)` est une CONDITION, pas une déclaration : on ne
    // compte que les déclarations à l'intérieur des blocs.
    const declarations = [...clean.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
    const zoomDecls = declarations.filter((body) => /(^|;|\s)zoom:\s*[^;]+/.test(body));
    expect(zoomDecls).toHaveLength(1);
    expect(zoomDecls[0]).toMatch(/zoom:\s*var\(--ui-scale\)/);
    const selector = [...clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) =>
      /(^|;|\s)zoom:\s*[^;]+/.test(m[2]),
    )?.[1];
    expect((selector ?? "").trim()).toBe("#panel-activity");
  });
});

describe("Activité — direct incrémental sous la nouvelle structure", () => {
  it("une frame live ne reconstruit pas toute la carte En ce moment", () => {
    const body = bodyOf("paintLiveBlock");
    expect(body).toContain("if (!list || !sameShape)");
    expect(body).toContain('querySelector(".cap-count")');
    expect(body).toContain('querySelector(".kpi-live-value")');
    expect(bodyOf("applyLiveFrame")).toContain("paintLiveBlock(isSnapshot)");
  });

  it("une frame live ne réécrit que la cellule en cours de chaque clé", () => {
    const body = bodyOf("paintKeyBlock");
    expect(body).toContain('querySelector("td.key-inflight")');
    expect(body).toContain("if (!tbody || !sameShape)");
  });

  it("une frame call prépende une ligne et plafonne le corps du tableau", () => {
    const body = bodyOf("paintRecent");
    expect(body).toContain("tbody.prepend(recentRow(entry))");
    expect(body).toContain("while (tbody.children.length > RECENT_LIMIT)");
  });
});
