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

/** Bloc `grid-template-areas` de la ligne d'étape (ligne « modèle »). */
function stepAreas(): string {
  const start = css.indexOf(".step-editor-row {");
  expect(start).toBeGreaterThanOrEqual(0);
  const block = css.slice(start, css.indexOf("}", start));
  return block;
}

describe("③ mise en page : la réflexion est sur la ligne du MODÈLE", () => {
  it("la ligne d'étape place `reasoning` à côté de `model`, plus à côté de `provider`", () => {
    const block = stepAreas();
    expect(block).toContain('"model model model model reasoning reasoning"');
    // ⚠️ La ligne du fournisseur ne porte PLUS la réflexion.
    expect(block).not.toContain('"on grip role provider reasoning tools"');
    expect(block).toContain('"on grip role provider provider provider tools"');
  });

  it("les zones nommées restent toutes affectées (aucun contrôle orphelin)", () => {
    const block = stepAreas();
    for (const area of ["on", "grip", "role", "provider", "reasoning", "tools", "model", "hint"]) {
      expect(block).toContain(area);
    }
  });

  it("l'ordre du DOM (lecture, tabulation) reste fournisseur → modèle → réflexion", () => {
    expect(js).toContain("li.append(providerSel, model.root, reasoningSel, tools.wrap, hint);");
    // Le sélecteur de réflexion est construit APRÈS le sélecteur de modèle.
    const modelPickerAt = js.indexOf("const model = createModelPicker({");
    const reasoningAt = js.indexOf('reasoningSel.className = "step-reasoning-select"');
    expect(modelPickerAt).toBeGreaterThan(0);
    expect(reasoningAt).toBeGreaterThan(modelPickerAt);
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
