/**
 * ③ Le sélecteur de RÉFLEXION vit à côté du MODÈLE (pas du fournisseur) —
 * vérifications STATIQUES de l'interface (aucun navigateur, aucun réseau).
 *
 * Pourquoi : le niveau de réflexion dépend du MODÈLE choisi (llama-swap publie
 * `low, medium, high, xhigh` pour `muse-glimmer` et aucun niveau pour les
 * autres). Placé à côté du FOURNISSEUR, on pouvait le régler avant même de
 * choisir un modèle — et il prétendait valoir pour tous les modèles du
 * fournisseur.
 *
 * ⚠️ `off` (« désactivée ») n'est proposé que si la liste RÉELLE le contient :
 * la valeur par défaut `off` d'une étape neuve n'est jamais réintroduite dans
 * une liste détectée qui ne l'annonce pas.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let js: string;
let css: string;

beforeEach(async () => {
  env = makeTestEnv();
  js = (await request(env.app).get("/app.js")).text;
  css = (await request(env.app).get("/styles.css")).text;
});

afterEach(() => env.cleanup());

/**
 * Retire les commentaires CSS (sinon un commentaire citant `grid-template-areas`
 * ferait échouer l'analyse statique).
 */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Bloc de la règle `.step-editor-row { … }` (les `}` internes n'existent pas). */
function stepRowBlocks(): string[] {
  const clean = stripComments(css);
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const at = clean.indexOf(".step-editor-row {", from);
    if (at < 0) break;
    const end = clean.indexOf("}", at);
    if (end < 0) break;
    blocks.push(clean.slice(at, end));
    from = end + 1;
  }
  return blocks;
}

/** Bloc principal (règle de base, hors media query). */
function stepAreas(): string {
  const blocks = stepRowBlocks();
  expect(blocks.length).toBeGreaterThan(0);
  return blocks[0];
}

/** Découpe une valeur CSS en jetons de 1er niveau (parenthèses respectées). */
function splitTracks(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** Colonnes déclarées par `grid-template-columns` (chaque colonne = 1 jeton). */
function columnsOf(block: string): string[] {
  const m = block.match(/grid-template-columns:([\s\S]*?);/);
  expect(m, "grid-template-columns introuvable").toBeTruthy();
  return splitTracks(m![1]);
}

/** Lignes de `grid-template-areas`, chacune découpée en cellules. */
function areaRowsOf(block: string): string[][] {
  const m = block.match(/grid-template-areas:([\s\S]*?);/);
  expect(m, "grid-template-areas introuvable").toBeTruthy();
  const raw = m![1].match(/"([^"]*)"/g) || [];
  return raw.map((quoted) => splitTracks(quoted.slice(1, -1).replace(/"/g, "")));
}

/** Cellules (ligne, colonne) occupées par une zone nommée. */
function cellsOf(rows: string[][], area: string): Array<{ row: number; col: number }> {
  const cells: Array<{ row: number; col: number }> = [];
  rows.forEach((row, r) => row.forEach((tok, c) => {
    if (tok === area) cells.push({ row: r, col: c });
  }));
  return cells;
}

/** Poids `fr` d'une colonne (0 si la colonne n'est pas en `fr`). */
function frOf(track: string): number {
  const m = track.match(/([\d.]+)fr/);
  return m ? Number(m[1]) : 0;
}

describe("③ mise en page : la réflexion est sur la ligne du MODÈLE", () => {
  it("COHÉRENCE : chaque ligne d'areas compte exactement autant de cellules que de colonnes", () => {
    // ⚠️ C'est ce qui manquait au lot précédent : la 1re ligne comptait 7 cellules
    // pour 6 colonnes ⇒ la déclaration ENTIÈRE était ignorée par le navigateur,
    // chaque contrôle retombait en placement automatique et plusieurs se
    // superposaient dans la même cellule (grand vide à gauche, « modèle » et
    // « réflexion » écrasés l'un sur l'autre).
    for (const block of stepRowBlocks()) {
      const cols = columnsOf(block).length;
      const rows = areaRowsOf(block);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.length).toBe(cols);
    }
  });

  it("la 1re ligne porte on · grip · role · provider · tools (et plus la réflexion)", () => {
    const rows = areaRowsOf(stepAreas());
    const line1 = rows[0];
    expect(line1[0]).toBe("on");
    expect(line1[1]).toBe("grip");
    expect(line1[2]).toBe("role");
    expect(line1).toContain("provider");
    expect(line1[line1.length - 1]).toBe("tools");
    // ⚠️ La ligne du fournisseur ne porte PLUS la réflexion.
    expect(line1).not.toContain("reasoning");
    expect(rows.join(" ")).not.toContain('"on grip role provider reasoning tools"');
    // provider est CONTIGU (rectangle) et ne partage aucune cellule avec tools.
    const provCols = cellsOf(rows, "provider").map((c) => c.col);
    expect(new Set(cellsOf(rows, "provider").map((c) => c.row)).size).toBe(1);
    expect(Math.max(...provCols) - Math.min(...provCols) + 1).toBe(provCols.length);
    expect(Math.max(...provCols)).toBeLessThan(line1.indexOf("tools"));
  });

  it("la réflexion est sur la ligne du MODÈLE, à sa DROITE, sans chevauchement", () => {
    const rows = areaRowsOf(stepAreas());
    const model = cellsOf(rows, "model");
    const reasoning = cellsOf(rows, "reasoning");
    expect(model.length).toBeGreaterThan(0);
    expect(reasoning.length).toBeGreaterThan(0);
    // Même ligne, et jamais la même cellule.
    expect(new Set(reasoning.map((c) => c.row)).size).toBe(1);
    expect(reasoning[0].row).toBe(model[0].row);
    const modelCols = model.map((c) => c.col);
    const reasoningCols = reasoning.map((c) => c.col);
    expect(reasoningCols.some((c) => modelCols.includes(c))).toBe(false);
    // La réflexion est ENTIÈREMENT à droite du modèle.
    expect(Math.min(...reasoningCols)).toBeGreaterThan(Math.max(...modelCols));
  });

  it("le champ MODÈLE garde une largeur utilisable (pas écrasé par la réflexion)", () => {
    const block = stepAreas();
    const cols = columnsOf(block);
    const rows = areaRowsOf(block);
    const modelCols = cellsOf(rows, "model").map((c) => c.col);
    const reasoningCols = cellsOf(rows, "reasoning").map((c) => c.col);
    // Le modèle s'étend sur au moins 3 colonnes, dont la colonne FLEXIBLE.
    expect(modelCols.length).toBeGreaterThanOrEqual(3);
    const modelFr = modelCols.reduce((sum, c) => sum + frOf(cols[c]), 0);
    const reasoningFr = reasoningCols.reduce((sum, c) => sum + frOf(cols[c]), 0);
    expect(modelFr).toBeGreaterThan(0);
    // …et son poids flexible reste SUPÉRIEUR à celui de la réflexion.
    expect(modelFr).toBeGreaterThan(reasoningFr);
    // La colonne du modèle a un minimum en pixels exploitable (pas 4/6 d'écran).
    const minPx = cols.reduce((sum, track) => {
      const m = track.match(/minmax\(\s*([\d.]+)px/);
      return sum + (m ? Number(m[1]) : 0);
    }, 0);
    expect(minPx).toBeGreaterThanOrEqual(250);
  });

  it("les zones nommées restent toutes affectées (aucun contrôle orphelin)", () => {
    const block = stepAreas();
    const rows = areaRowsOf(block);
    const named = new Set(rows.flat().filter((tok) => tok !== "."));
    for (const area of ["on", "grip", "role", "provider", "reasoning", "tools", "model", "hint"]) {
      expect(named.has(area), `zone « ${area} » absente de la grille`).toBe(true);
    }
    // Chaque zone a bien une règle `grid-area` (sinon le contrôle est orphelin).
    expect(css).toContain(".step-editor-row > .step-enabled-input { grid-area: on; }");
    expect(css).toContain(".step-editor-row > .step-grip { grid-area: grip; }");
    expect(css).toContain(".step-editor-row > .step-role { grid-area: role; }");
    expect(css).toContain(".step-editor-row > .step-provider-select { grid-area: provider; }");
    expect(css).toContain(".step-editor-row > .step-reasoning-select { grid-area: reasoning; }");
    expect(css).toContain(".step-editor-row > .step-tools { grid-area: tools; }");
    expect(css).toContain(".step-editor-row > .step-hint { grid-area: hint; }");
    expect(css).toContain(".step-editor-row > .model-picker {");
    expect(css).toMatch(/\.step-editor-row > \.model-picker \{[^}]*grid-area: model;/);
  });

  it("l'ordre du DOM (lecture, tabulation) reste fournisseur → modèle → réflexion", () => {
    expect(js).toContain("li.append(providerSel, model.root, reasoningSel, tools.wrap, hint);");
    // Le sélecteur de réflexion est construit APRÈS le sélecteur de modèle.
    const modelPickerAt = js.indexOf("const model = createModelPicker({");
    const reasoningAt = js.indexOf('reasoningSel.className = "step-reasoning-select"');
    expect(modelPickerAt).toBeGreaterThan(0);
    expect(reasoningAt).toBeGreaterThan(modelPickerAt);
  });

  it("mode étroit (mobile) : grille à 2 colonnes, cohérente elle aussi", () => {
    const blocks = stepRowBlocks();
    expect(blocks.length).toBeGreaterThan(1);
    const narrow = blocks.find((b) => /grid-template-areas:/.test(b) && columnsOf(b).length === 2);
    expect(narrow, "grille étroite (media query) introuvable").toBeTruthy();
    const cols = columnsOf(narrow!).length;
    const rows = areaRowsOf(narrow!);
    for (const row of rows) expect(row.length).toBe(cols);
    const named = new Set(rows.flat().filter((tok) => tok !== "."));
    for (const area of ["on", "grip", "role", "provider", "model", "reasoning", "tools", "hint"]) {
      expect(named.has(area), `zone « ${area} » absente de la grille étroite`).toBe(true);
    }
  });
});

describe("③ le sélecteur suit les niveaux du MODÈLE choisi", () => {
  it("la détection se base sur les NIVEAUX lus (`reasoningDetected`), pas sur `detected`", () => {
    expect(js).toContain("const levelsKnown =");
    expect(js).toContain("info.reasoningDetected === true");
    // L'ancien basculement direct sur `detected` a disparu.
    expect(js).not.toContain("const note = info.detected ? applyDetectedReasoning(");
  });

  it("sans niveaux connus (ou sans modèle choisi) → liste STANDARD", () => {
    expect(js).toContain("function applyStandardReasoning(select)");
    expect(js).toContain("applyStandardReasoning(reasoningSel)");
    expect(js).toContain("const STANDARD_REASONING_LEVELS = [\"off\", \"low\", \"medium\", \"high\"]");
  });

  it("`off` n'est jamais réintroduit dans une liste détectée qui ne le contient pas", () => {
    // La valeur courante n'est conservée QUE si c'est un choix réel (`preserve`),
    // jamais le défaut « off » d'une étape neuve (muse-glimmer n'a pas `off`).
    expect(js).toContain("if (preserve && current && !list.includes(current)) list.unshift(current);");
    expect(js).not.toContain("if (current && !list.includes(current)) list.unshift(current);");
    // Les options du sélecteur sont exactement les niveaux détectés.
    expect(js).toContain("const list = detected.slice();");
    expect(js).toContain("for (const value of list) select.append(h(\"option\", { value, text: reasoningLabel(value) }));");
  });

  it("changer de modèle relance la détection (le sélecteur se met à jour)", () => {
    expect(js).toContain("void detect(true);");
    expect(js).toContain("void detect(modelId !== \"\");");
  });

  it("la liste venue de la LISTE des modèles porte aussi `reasoningDetected`", () => {
    expect(js).toContain("const reasoningDetected = Array.isArray(model.reasoningLevels);");
    expect(js).toContain("return { ...model, providerId, detected, reasoningDetected };");
  });
});

describe("③ le sélecteur de réflexion est DÉSACTIVÉ tant qu'aucun modèle n'est choisi", () => {
  it("le <select> est désactivé dès que le champ modèle est vide", () => {
    // Bascule unique : `disabled` + `aria-disabled` + une infobulle explicite.
    expect(js).toContain("function setReasoningEnabled(enabled) {");
    expect(js).toContain("reasoningSel.disabled = !enabled;");
    expect(js).toContain('reasoningSel.title = enabled ? "" : "Choisissez d\'abord un modèle";');
    // État initial (étape neuve sans modèle, ou étape enregistrée sans modèle).
    expect(js).toContain("setReasoningEnabled(Boolean(step.model));");
    // Recalculé à chaque détection, sur la valeur RÉELLE du champ modèle.
    expect(js).toContain("setReasoningEnabled(Boolean(modelId));");
    // `detect` est TOUJOURS appelé au rendu (sans modèle : aucun réseau, juste
    // liste standard + désactivation) — sinon le disabled ne serait jamais posé.
    expect(js).toContain("void detect(false);");
    expect(js).not.toContain("if (step.model) void detect(false);");
  });

  it("un sélecteur désactivé n'est pas modifiable : style « inactif »", () => {
    expect(css).toContain(".step-editor-row > select:disabled {");
    const at = css.indexOf(".step-editor-row > select:disabled {");
    const block = css.slice(at, css.indexOf("}", at));
    expect(block).toContain("cursor: not-allowed");
    expect(block).toContain("opacity");
  });

  it("la valeur d'un sélecteur désactivé n'est pas envoyée (« off »)", () => {
    // Sans modèle, `readRow` renvoie « off » quel que soit l'affichage.
    expect(js).toContain('reasoningSel && !reasoningSel.disabled ? reasoningSel.value : "off"');
    expect(js).not.toContain("reasoning: reasoningSel ? reasoningSel.value : \"off\",");
  });

  it("dès qu'un modèle est choisi, le sélecteur est réactivé (même chemin)", () => {
    // Sélection dans la liste, saisie libre validée et effacement passent tous
    // par `detect` : c'est le même interrupteur qui active/désactive.
    expect(js).toContain("void detect(true);");
    expect(js).toContain('void detect(modelId !== "");');
    expect(js).toContain("function detect(userAction) {");
    // Le calcul du disabled précède le retour anticipé « aucun modèle choisi ».
    const detectAt = js.indexOf("async function detect(userAction) {");
    const enableAt = js.indexOf("setReasoningEnabled(Boolean(modelId));", detectAt);
    const earlyReturnAt = js.indexOf("applyStandardReasoning(reasoningSel);", detectAt);
    expect(enableAt).toBeGreaterThan(detectAt);
    expect(enableAt).toBeLessThan(earlyReturnAt);
  });
});
