/**
 * Bouton « Dupliquer » de l'onglet Fournisseurs — vérifications STATIQUES
 * (la source servie de `public/app.js`, pas de navigateur). Aucun accès réseau.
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

describe("interface — duplication d'un fournisseur", () => {
  it("la carte fournisseur porte un bouton-icône « Dupliquer » (libellé français)", () => {
    // Le bouton est un vrai <button> (iconButton), avec aria-label/title explicites.
    expect(source).toContain('iconButton("copy", "Dupliquer"');
    expect(source).toContain('"data-focus-key": `provider:${p.id}:duplicate`');
  });

  it("le clic appelle POST /api/providers/:id/duplicate", () => {
    expect(source).toContain("/duplicate`");
    expect(source).toMatch(/\/api\/providers\/\$\{encodeURIComponent\(provider\.id\)\}\/duplicate/);
    // La méthode HTTP envoyée est bien POST.
    const calls = source.split("/duplicate`");
    expect(calls.length).toBeGreaterThan(1);
    expect(calls[1].slice(0, 120)).toContain('method: "POST"');
  });

  it("après la duplication, la liste est rechargée et la nouvelle carte est signalée", () => {
    expect(source).toContain("function duplicateProvider(provider)");
    expect(source).toContain("await loadProviders();");
    // Mise en évidence de la copie (classe CSS sur la carte).
    expect(source).toContain("is-duplicated");
    expect(source).toContain("data-provider-id");
  });

  it("le bouton ouvre le formulaire PRÉ-REMPLI (libellé suffixé « (copie) », type modifiable)", () => {
    expect(source).toContain("openProviderForm(provider, { duplicate: true })");
    // Libellé pré-rempli en français, id suggéré.
    expect(source).toContain("(copie)");
    expect(source).toContain("suggestedCopyId");
    // La clé n'est pas demandée en duplication (elle est recopiée par le serveur).
    expect(source).toContain("clé recopiée de la source");
  });

  it("le type « openai-responses » est sélectionnable dans le formulaire", () => {
    expect(source).toContain('value: "openai-responses"');
  });

  it("la feuille de style définit la mise en évidence (animation brève, respecte reduced-motion)", async () => {
    const css = await request(env.app).get("/styles.css");
    expect(css.status).toBe(200);
    expect(css.text).toContain(".item-card.is-duplicated");
    expect(css.text).toContain("provider-duplicated-flash");
  });
});
