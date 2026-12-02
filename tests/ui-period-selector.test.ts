/**
 * Sélecteur de DURÉE de l'onglet « Activité » (statique, sans navigateur).
 *
 * Verrouille quatre règles :
 *   1. c'est un VRAI groupe de boutons (`role="group"` + `<button aria-pressed>`),
 *      pas des `<div>` cliquables — l'état actif est porté par `aria-pressed` ET
 *      par `is-active` ;
 *   2. les quatre fenêtres de l'API sont proposées (`24h`, `7d`, `30d`, `90d`),
 *      `24 h` étant la fenêtre par défaut ;
 *   3. la fenêtre choisie est TRANSMISE à `GET /api/dashboard?window=…` et le
 *      poll de 30 s la CONSERVE (il ne repasse jamais silencieusement à 24 h) ;
 *   4. tous les libellés de période viennent d'une fonction UNIQUE
 *      (`periodLabel`) — aucune chaîne « 24 h » en dur dans les blocs.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let js = "";
let html = "";

beforeEach(async () => {
  env = makeTestEnv();
  js = (await request(env.app).get("/app.js")).text;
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

/** Table des fenêtres, telle qu'écrite dans le script. */
function windowsSource(): string {
  const start = js.indexOf("const DASHBOARD_WINDOWS = [");
  expect(start, "const DASHBOARD_WINDOWS").toBeGreaterThan(-1);
  const end = js.indexOf("];", start);
  return js.slice(start, end + 2);
}

/**
 * Exécute la VRAIE fonction de libellé (aucune copie de sa logique) avec la
 * table des fenêtres du script : si quelqu'un renomme « 7 j » en « 7 jrs », ce
 * test le voit.
 */
function makePeriodLabel(): (windowId?: string) => string {
  const source = `${windowsSource()}
    let dashboardWindow = "24h";
    function periodLabel(windowId) ${bodyOf("periodLabel")}
    return periodLabel;`;
  return new Function(source)() as (windowId?: string) => string;
}

describe("Sélecteur de durée — structure et accessibilité", () => {
  it("le conteneur est un groupe accessible, pas une suite de <div> cliquables", () => {
    const group = /<div[^>]*id="activity-period"[^>]*>/.exec(html)?.[0] ?? "";
    expect(group).toContain('role="group"');
    expect(group).toContain('aria-label="Période des agrégats"');
    // Placé dans la barre d'actions de l'onglet, à côté de « Rafraîchir ».
    const actions = html.slice(html.indexOf('<div class="panel-head-actions">'));
    const head = actions.slice(0, actions.indexOf("</header>"));
    expect(head).toContain('id="activity-period"');
    expect(head).toContain('id="activity-reload"');
    // Le groupe précède le bouton de rafraîchissement (sélecteur puis action).
    expect(head.indexOf('id="activity-period"')).toBeLessThan(head.indexOf('id="activity-reload"'));
  });

  it("propose les quatre fenêtres de l'API, 24 h par défaut", () => {
    const body = bodyOf("renderPeriodSelector");
    // Vrais boutons, état actif annoncé.
    expect(body).toContain('h("button"');
    expect(body).toContain('"aria-pressed"');
    expect(body).toContain('"data-window": win.id');
    expect(body).toContain('type: "button"');
    expect(body).not.toContain('h("div"');

    const source = windowsSource();
    for (const id of ["24h", "7d", "30d", "90d"]) expect(source, id).toContain(`id: "${id}"`);
    expect(js).toContain('const DASHBOARD_DEFAULT_WINDOW = "24h"');
    expect(js).toContain("let dashboardWindow = DASHBOARD_DEFAULT_WINDOW");
  });

  it("l'état actif est reflété SANS recréer les boutons (focus clavier conservé)", () => {
    const body = bodyOf("syncPeriodSelector");
    expect(body).toContain('querySelectorAll("[data-window]")');
    expect(body).toContain("classList.toggle(\"is-active\"");
    expect(body).toContain('setAttribute("aria-pressed"');
    // Un `replaceChildren` ici détruirait le bouton qui a le focus.
    expect(body).not.toContain("replaceChildren");
    // Le sélecteur n'est construit qu'une fois, au câblage des barres d'outils.
    expect(bodyOf("wireToolbars")).toContain("renderPeriodSelector()");
  });

  it("chaque bouton reçoit un gestionnaire de clic (souris ET clavier)", () => {
    const body = bodyOf("renderPeriodSelector");
    expect(body).toContain("on: { click: () => selectDashboardWindow(win.id) }");
    const select = bodyOf("selectDashboardWindow");
    expect(select).toContain("DASHBOARD_WINDOWS.some(");
    expect(select).toContain("dashboardWindow = windowId");
    expect(select).toContain("syncPeriodSelector()");
    expect(select).toContain("loadDashboard({ force: true })");
  });
});

describe("Sélecteur de durée — fenêtre transmise et conservée", () => {
  it("`loadDashboard` transmet la fenêtre courante à l'API", () => {
    const body = bodyOf("loadDashboard");
    expect(body).toContain("const asked = dashboardWindow");
    expect(body).toContain("`/api/dashboard?window=${encodeURIComponent(asked)}`");
  });

  it("le poll de 30 s CONSERVE la fenêtre sélectionnée", () => {
    const body = bodyOf("startAggregatesRefresh");
    expect(body).toContain("loadDashboard()");
    // Aucun retour en arrière : le poll n'écrit jamais `dashboardWindow`.
    expect(body).not.toContain("dashboardWindow =");
    expect(body).toContain("AGGREGATES_REFRESH_MS");
  });

  it("une réponse périmée (fenêtre changée entre-temps) n'écrase pas l'affichage", () => {
    const body = bodyOf("loadDashboard");
    expect(body).toContain("const token = ++dashboardRequest");
    expect(body).toContain("if (token !== dashboardRequest) return");
  });

  it("« Rafraîchir » relit la fenêtre courante", () => {
    const body = bodyOf("wireToolbars");
    expect(body).toContain("loadDashboard({ force: true })");
  });
});

describe("Libellés dynamiques — une seule source", () => {
  it("la fonction de libellé rend le libellé court de chaque fenêtre", () => {
    const periodLabel = makePeriodLabel();
    expect(periodLabel("24h")).toBe("24 h");
    expect(periodLabel("7d")).toBe("7 j");
    expect(periodLabel("30d")).toBe("30 j");
    expect(periodLabel("90d")).toBe("90 j");
    // Défaut (fenêtre courante non passée) et valeur inconnue → 24 h.
    expect(periodLabel()).toBe("24 h");
    expect(periodLabel("n-importe-quoi")).toBe("24 h");
  });

  it("les blocs à période n'écrivent plus « 24 h » en dur", () => {
    expect(bodyOf("renderSummaryBlock")).toContain("`Appels · ${periodLabel()}`");
    expect(bodyOf("renderSummaryBlock")).toContain("`Tokens · ${periodLabel()}`");
    expect(bodyOf("renderTokensBlock")).toContain("`Tokens · ${periodLabel()}`");
    expect(bodyOf("renderKeyBlock")).toContain("text: periodLabel()");
    // Le titre de chaque graphique porte aussi la période.
    expect(bodyOf("paintChart")).toContain("text: periodLabel()");
  });

  it("aucun libellé littéral de période ne subsiste dans le script", () => {
    // On ignore les commentaires : seul le code exécuté compte.
    const code = js
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    for (const literal of ["Appels · 24 h", "Tokens · 24 h", "« 24 h »"]) {
      expect(code, literal).not.toContain(literal);
    }
    // Les libellés n'apparaissent QUE dans la table des fenêtres.
    expect(code.match(/"24 h"/g) ?? []).toHaveLength(1);
  });

  it("le statut des agrégats nomme la période relue", () => {
    expect(bodyOf("loadDashboard")).toContain("`Agrégats ${periodLabel(asked)} à ");
  });
});
