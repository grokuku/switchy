/**
 * Bouton « Renommer » des cartes de SERVICE (onglet Services) — vérifications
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

describe("interface — renommage d'un service", () => {
  it("la carte de service porte un bouton-icône « Renommer » (libellé français)", () => {
    expect(source).toContain('iconButton("edit", "Renommer"');
    expect(source).toContain('"data-focus-key": `service:${s.name}:rename`');
    // Le bouton est bien dans les actions de la CARTE de service.
    const card = source.slice(source.indexOf("function renderServiceCard"));
    expect(card.slice(0, card.indexOf("card.append(foot)"))).toContain('iconButton("edit", "Renommer"');
  });

  it("le clic ouvre un flux DÉDIÉ (pas le formulaire d'édition, où le nom reste figé)", () => {
    expect(source).toContain("function renameService(service)");
    expect(source).toContain('modalId: "service-rename"');
    // Le nom reste figé dans le formulaire d'édition : le renommage a son flux.
    expect(source).toContain("if (editing) nameInput.disabled = true;");
  });

  it("l'AVERTISSEMENT est explicite : le nom est l'identifiant des clients, l'ancien nom ne répondra plus", () => {
    expect(source).toContain("⚠ Renommer ce service change le nom que les clients utilisent");
    expect(source).toContain("l'ancien nom ne répondra plus");
    expect(source).toContain("Pi-Web, Yuki");
    expect(source).toContain("L'historique d'appels n'est pas déplacé");
    // Encadré dédié, repérable à l'œil (et stylé).
    expect(source).toContain('class: "rename-warning"');
  });

  it("le nom actuel est PRÉ-REMPLI et modifiable dans le flux de renommage", () => {
    expect(source).toMatch(/function renameService\(service\)[\s\S]*?const nameInput = inputText\(service\.name\);/);
    expect(source).toMatch(/function renameService\(service\)[\s\S]*?"nouveau nom du service"/);
  });

  it("l'appel part sur POST /api/services/:name/rename avec le nouveau nom", () => {
    expect(source).toMatch(/\/api\/services\/\$\{encodeURIComponent\(service\.name\)\}\/rename/);
    const at = source.indexOf("/api/services/${encodeURIComponent(service.name)}/rename");
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 200)).toContain('method: "POST"');
    expect(source).toMatch(/function renameService\(service\)[\s\S]*?body: \{ name: wanted \}/);
  });

  it("après succès : liste rechargée et carte renommée mise en évidence", () => {
    expect(source).toContain("state.renamedServiceName");
    expect(source).toContain("is-renamed");
    const fn = source.slice(source.indexOf("function renameService(service)"));
    expect(fn.slice(0, fn.indexOf("function highlightServiceCard"))).toContain("await loadServices();");
    expect(fn.slice(0, fn.indexOf("function highlightServiceCard"))).toContain("highlightServiceCard(nextName);");
  });

  it("en cas de refus (409 / 400 / 404), l'erreur est affichée en FRANÇAIS et rien ne change", () => {
    expect(source).toContain("Ce nom est déjà utilisé par un autre service");
    expect(source).toContain("Nom refusé : lettres, chiffres, espace, point, souligné ou tiret");
    expect(source).toContain("Ce service n'existe plus");
    // Le refus relance l'erreur : la modale reste ouverte, aucun rechargement.
    const fn = source.slice(source.indexOf("function renameService(service)"));
    const body = fn.slice(0, fn.indexOf("function highlightServiceCard"));
    expect(body.indexOf("throw new Error(`Ce nom est déjà utilisé")).toBeLessThan(body.indexOf("await loadServices();"));
  });

  it("la feuille de style garde la mise en évidence et porte l'encadré d'avertissement", async () => {
    const css = await request(env.app).get("/styles.css");
    expect(css.status).toBe(200);
    expect(css.text).toContain(".item-card.is-renamed");
    expect(css.text).toContain(".rename-warning");
  });
});
