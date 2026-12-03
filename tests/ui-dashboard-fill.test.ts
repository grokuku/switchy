/**
 * Répartition VERTICALE du tableau de bord « Activité » : les rangées
 * ABSORBENT la hauteur disponible (statique, sans navigateur).
 *
 * Deux défauts constatés par l'utilisateur sur ses propres écrans, corrigés
 * ici et verrouillés par ces règles :
 *
 *   1. en 1920×1080 une FINE BARRE de défilement apparaissait à droite. Cause
 *      mesurée : la grille pondérée n'était armée que pour
 *      `(min-width: 1920px) and (min-height: 1080px)`, c.-à-d. le FullHD
 *      EXACT. Or une fenêtre de navigateur sur un écran 1080p ne fait jamais
 *      1080 px de haut (≈ 900–990 px avec la barre d'onglets, celle d'adresse
 *      et la barre des tâches) : le mode « remplir » ne s'armait donc jamais,
 *      la grille retombait sur la colonne flex à hauteurs NATURELLES et le
 *      contenu dépassait de quelques dizaines de px ⇒ barre de défilement ;
 *   2. en 2560×1440 les trois cadres du haut restaient trop courts et du VIDE
 *      subsistait sous la dernière rangée. Cause : les rangées prenaient leur
 *      hauteur naturelle au lieu de se partager la place, et la rangée 1
 *      (graphes) n'avait pas le poids le plus fort.
 *
 * ⚠️ Aucun de ces garde-fous n'autorise à masquer un dépassement : il n'y a
 * pas d'`overflow: hidden` ajouté, et la hauteur de repère des `<svg>` est
 * arrondie VERS LE BAS pour qu'aucun tracé ne dépasse sa carte.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let css = "";
let js = "";

beforeEach(async () => {
  env = makeTestEnv();
  css = (await request(env.app).get("/styles.css")).text;
  js = (await request(env.app).get("/app.js")).text;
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
  throw new Error(`fin de ${name} introuvable`);
}

/** Déclarations du (des) bloc(s) dont la liste de sélecteurs contient `selector`. */
function declarationsFor(source: string, selector: string): string {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const bodies: string[] = [];
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = m[1].split(",").map((s) => s.trim());
    if (selectors.includes(selector)) bodies.push(m[2]);
  }
  return bodies.join("\n");
}

/** Toutes les pistes de `grid-template-rows` du tableau de bord. */
function rowTracks(): string[] {
  const dash = declarationsFor(css, ".dash");
  const row = dash.match(/grid-template-rows:\s*([^;]+);/);
  expect(row, "grid-template-rows de `.dash`").toBeTruthy();
  const tracks: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of row![1]) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === " " && depth === 0) {
      if (current) tracks.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current) tracks.push(current);
  return tracks;
}

describe("Répartition verticale du tableau de bord — les rangées absorbent la hauteur", () => {
  it("la grille pondérée n'est PAS conditionnée au FullHD exact (⇒ aucun défilement de page à 1920×1080 fenêtré)", () => {
    // Le seuil porte sur la CONTRAINTE RÉELLE (place disponible ≈ FullHD), pas
    // sur les dimensions exactes de l'écran : une fenêtre de navigateur sur un
    // écran 1080p est toujours plus courte que 1080 px.
    const gates = Array.from(css.matchAll(/@media\s*\(min-width:\s*(\d+)px\)\s*and\s*\(min-height:\s*(\d+)px\)/g));
    const fillGate = gates
      .map((m) => ({ width: Number(m[1]), height: Number(m[2]) }))
      .filter((gate) => gate.width <= 1920 && gate.height <= 1080)
      .sort((a, b) => b.height - a.height)[0];
    expect(fillGate, "seuil de la grille pondérée").toBeTruthy();
    // La hauteur exigée doit laisser passer une fenêtre de navigateur sur un
    // écran 1080p (mesuré : ≈ 900–990 px selon les barres du navigateur).
    expect(fillGate!.height).toBeLessThanOrEqual(940);
    // …et rester cohérente avec le palier trois colonnes du CSS (1600 px).
    expect(fillGate!.width).toBeGreaterThanOrEqual(1600);
    expect(fillGate!.width).toBeLessThanOrEqual(1920);
    // Aucune règle ne réintroduit un verrou à la hauteur EXACTE du FullHD.
    const codeOnly = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(codeOnly).not.toMatch(/min-height:\s*1080px\s*\)/);
  });

  it("les quatre pistes sont pondérées : le reliquat est absorbé, jamais laissé vide", async () => {
    const tracks = rowTracks();
    // Le bandeau de KPI garde sa hauteur naturelle…
    expect(tracks[0]).toBe("auto");
    // …et les TROIS rangées reçoivent un poids : aucune piste `auto`/`min-content`
    // nue, qui rendrait la hauteur au contenu et laisserait du vide en bas.
    expect(tracks).toHaveLength(4);
    for (const track of tracks.slice(1)) {
      expect(track, track).toMatch(/^minmax\(.+,\s*[\d.]+fr\)$/);
    }
  });

  it("la rangée 1 (graphes) a le poids le plus FORT, la rangée 3 le plus faible", () => {
    const weights = rowTracks()
      .slice(1)
      .map((track) => Number(track.match(/([\d.]+)fr/)![1]));
    expect(weights).toHaveLength(3);
    // Graphes > chiffres > direct/appels : c'est la demande utilisateur (les
    // graphes ont besoin de hauteur, les appels défilent en interne).
    expect(weights[0]).toBeGreaterThan(weights[1]);
    expect(weights[1]).toBeGreaterThan(weights[2]);
    // Les graphes doivent être « visiblement plus hauts » : au moins 50 % de
    // plus que la rangée 3, qui cède la place.
    expect(weights[0]).toBeGreaterThanOrEqual(weights[2] * 1.5);
  });

  it("la rangée 2 garde un plancher `min-content` (sous-tableaux jamais rognés)", () => {
    const tracks = rowTracks();
    expect(tracks[2]).toMatch(/^minmax\(min-content,\s*[\d.]+fr\)$/);
  });

  it("la rangée 3 peut céder la hauteur : plancher nul assumé, son tableau défile en interne", () => {
    expect(rowTracks()[3]).toMatch(/^minmax\(0,\s*[\d.]+fr\)$/);
    // Le corps « Derniers appels » rétrécit, le conteneur du tableau défile.
    const wrap = declarationsFor(css, ".calls-card .table-wrap");
    expect(wrap).toMatch(/overflow-y:\s*auto/);
    expect(wrap).toMatch(/min-height:\s*0/);
  });

  it("aucun `overflow: hidden` n'est ajouté pour masquer un dépassement", () => {
    // `.content` est hors liste : c'est LUI la zone défilante (`overflow-y:
    // auto`), et son `overflow-x: hidden` est antérieur à ce correctif.
    for (const selector of ["#panel-activity", ".dash", ".dash-block", ".live-card .dash-body"]) {
      expect(declarationsFor(css, selector), selector).not.toMatch(/overflow(-[xy])?:\s*(hidden|clip)/);
    }
    // La liste « En ce moment » défile (une ligne = 34 px) au lieu de sortir
    // de sa carte quand la rangée est comprimée.
    expect(declarationsFor(css, ".live-card .dash-body")).toMatch(/overflow-y:\s*auto/);
  });

  it("les hauteurs de repère des graphes sont arrondies VERS LE BAS (aucun SVG ne dépasse sa carte)", () => {
    const fit = bodyOf("fitCharts");
    // La hauteur RENDUE vaut `largeur × repère / 1000` : arrondir au plus
    // proche faisait dépasser l'hôte de 0,2 à 0,3 px (mesuré), que seul
    // `overflow: hidden` de l'hôte masquait — c'est-à-dire du rognage.
    expect(fit).toMatch(/Math\.floor\(\(target \* 1000 \* 100\) \/ width\) \/ 100/);
    expect(fit).not.toMatch(/Math\.round\(\(target \* 1000 \* 100\) \/ width\)/);
    // La cible d'une rangée de hauteur NATURELLE (sous le FullHD) est floored
    // elle aussi : même garantie à toutes les tailles.
    expect(fit).toMatch(/Math\.floor\(\(box\.block\.baseHeight \* box\.width\) \/ 1000\)/);
  });

  it("le recalcul reste piloté par `ResizeObserver` et peint avant de mesurer", () => {
    // `paintCoverage()` AVANT la mesure, puis `scheduleFit()` : le bandeau de
    // couverture (90 j) change la place disponible, il doit être peint avant.
    const render = bodyOf("renderDashboard");
    expect(render).toMatch(/paintCoverage\(/);
    expect(render.indexOf("paintCoverage(")).toBeLessThan(render.indexOf("scheduleFit("));
    expect(js).toMatch(/new ResizeObserver\(\(\) => scheduleFit\(\)\)/);
    // Toujours UNE seule règle `zoom:` dans toute la feuille, sur ce panneau.
    const zoomRules = Array.from(css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g))
      .filter((m) => /(^|;)\s*zoom:\s*[^;]+/.test(m[2]));
    expect(zoomRules).toHaveLength(1);
    expect(zoomRules[0][1]).toMatch(/#panel-activity/);
  });
});
