/**
 * Bouton « Dupliquer » des cartes de SERVICE (onglet Services) — vérifications
 * STATIQUES (la source servie de `public/app.js`, pas de navigateur). Aucun
 * accès réseau.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let source = "";

beforeEach(async () => {
  env = makeTestEnv();
  const res = await request(env.app).get("/app.js");
  expect(res.status).toBe(200);
  source = res.text;
});

afterEach(() => env.cleanup());

describe("interface — duplication d'un service", () => {
  it("la carte de service porte un bouton-icône « Dupliquer » (libellé français)", () => {
    // Vrai <button> (iconButton) : aria-label et title viennent du libellé.
    expect(source).toContain('iconButton("copy", "Dupliquer"');
    expect(source).toContain('"data-focus-key": `service:${s.name}:duplicate`');
    // Le bouton est bien dans les actions de la CARTE de service.
    const card = source.slice(source.indexOf("function renderServiceCard"));
    expect(card.slice(0, card.indexOf("card.append(foot)"))).toContain('iconButton("copy", "Dupliquer"');
  });

  it("le clic ouvre le formulaire pré-rempli en mode duplication", () => {
    expect(source).toContain("function duplicateService(service)");
    expect(source).toContain("openServiceForm(service, { duplicate: true })");
    // Nom suggéré en français, aligné sur la convention serveur (`-copie`).
    expect(source).toContain("function suggestedCopyServiceName(sourceName)");
    expect(source).toContain("const suffix = \"-copie\"");
    expect(source).toMatch(/suggestedCopyServiceName\(source\.name\)/);
  });

  it("l'enregistrement appelle POST /api/services/:name/duplicate", () => {
    expect(source).toMatch(/\/api\/services\/\$\{encodeURIComponent\(service\.name\)\}\/duplicate/);
    // La méthode HTTP envoyée est bien POST.
    const at = source.indexOf("/api/services/${encodeURIComponent(service.name)}/duplicate");
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 180)).toContain('method: "POST"');
  });

  it("après la duplication, la liste est rechargée et la nouvelle carte est signalée", () => {
    expect(source).toContain("await loadServices();");
    expect(source).toContain("state.duplicatedServiceName");
    expect(source).toContain("is-duplicated");
    expect(source).toContain("data-service-name");
  });

  it("le nom est MODIFIABLE en duplication mais FIGÉ en édition", () => {
    // En édition, le nom est l'identifiant appelé par les clients : figé.
    expect(source).toContain("if (editing) nameInput.disabled = true;");
    expect(source).toMatch(/const nameInput = inputText\(source \? \(duplicate \? suggestedCopyServiceName/);
  });

  it("la feuille de style garde la mise en évidence des copies (réutilisée)", async () => {
    const css = await request(env.app).get("/styles.css");
    expect(css.status).toBe(200);
    expect(css.text).toContain(".item-card.is-duplicated");
  });
});
