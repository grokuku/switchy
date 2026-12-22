/**
 * Renommage d'un service — `POST /api/services/:name/rename`.
 *
 * Le NOM d'un service est l'IDENTIFIANT que les clients envoient (`model:
 * "Deepseek-Slow"` sur `/v1/chat/completions` et `/v1/responses`). La route
 * renomme EN PLACE : étapes, capacités, priorité, rolling, `enabled`,
 * `createdAt` et l'ordre de la liste sont intacts. Aucun appel réseau réel.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { admin, api, makeTestEnv, seedProvider, seedService, step, type TestEnv } from "./helpers.js";
import { getService, listServices } from "../src/catalog-store.js";

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => env.cleanup());

async function seedServices(): Promise<void> {
  await seedProvider(env.app, {
    id: "ollama-pro",
    label: "Ollama Pro",
    type: "openai-compatible",
    baseUrl: "https://ollama.example/v1",
    apiKey: "k-test-service-rename-0001",
  });
  await seedService(env.app, {
    name: "Deepseek-Slow",
    description: "Le lent, pour les brouillons",
    principal: { ...step("ollama-pro", "deepseek-v4:70b"), reasoning: "high" },
    fallbacks: [{ ...step("ollama-pro", "deepseek-v4:8b"), reasoning: "low" }],
    contextWindow: 200000,
    maxOutputTokens: 16384,
    vision: true,
    prioritaire: true,
    rolling: true,
  });
  await seedService(env.app, {
    name: "Autre-Service",
    principal: step("ollama-pro", "autre/modele"),
    contextWindow: 128000,
    maxOutputTokens: 8192,
  });
}

function serviceOf(res: request.Response): Record<string, unknown> {
  const body = res.body as { service?: Record<string, unknown> };
  return body.service ?? {};
}

describe("renommage d'un service", () => {
  it("renomme : 200, le nom change et RIEN d'autre", async () => {
    await seedServices();
    const before = getService("Deepseek-Slow");
    expect(before).not.toBeNull();

    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek-Rapide" });
    expect(res.status).toBe(200);
    expect(serviceOf(res).name).toBe("Deepseek-Rapide");

    // L'ANCIEN nom a disparu du catalogue, le nouveau y est.
    expect(getService("Deepseek-Slow")).toBeNull();
    const after = getService("Deepseek-Rapide");
    expect(after).not.toBeNull();

    // Tout le reste est INTACT.
    expect(after?.description).toBe("Le lent, pour les brouillons");
    expect(after?.principal).toEqual(before?.principal);
    expect(after?.fallbacks).toEqual(before?.fallbacks);
    expect(after?.contextWindow).toBe(200000);
    expect(after?.maxOutputTokens).toBe(16384);
    expect(after?.vision).toBe(true);
    expect(after?.prioritaire).toBe(true);
    expect(after?.rolling).toBe(true);
    expect(after?.enabled).toBe(before?.enabled);
    expect(after?.createdAt).toBe(before?.createdAt);
    expect(typeof after?.updatedAt).toBe("string");
  });

  it("l'ordre du catalogue est préservé (même position, pas renvoyé en fin)", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek-Rapide" });
    expect(res.status).toBe(200);
    expect(listServices().map((s) => s.name)).toEqual(["Deepseek-Rapide", "Autre-Service"]);
  });

  it("service inexistant → 404 NOT_FOUND", async () => {
    await seedServices();
    const res = await admin(env.app).post("/api/services/inexistant/rename").send({ name: "Peu-Importe" });
    expect(res.status).toBe(404);
    expect(res.body && res.body.code).toBe("NOT_FOUND");
  });

  it("nom DÉJÀ pris → 409 CONFLICT (aucun écrasement)", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Autre-Service" });
    expect(res.status).toBe(409);
    expect(res.body && res.body.code).toBe("CONFLICT");
    // Les deux services sont intacts.
    expect(getService("Deepseek-Slow")).not.toBeNull();
    expect(getService("Autre-Service")).not.toBeNull();
    expect(listServices()).toHaveLength(2);
  });

  it("nom INVALIDE (parenthèses) → 400 VALIDATION_ERROR", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek (rapide)" });
    expect(res.status).toBe(400);
    expect(res.body && res.body.code).toBe("VALIDATION_ERROR");
    expect(getService("Deepseek-Slow")).not.toBeNull();
  });

  it("nom manquant ou vide → 400 VALIDATION_ERROR", async () => {
    await seedServices();
    const missing = await admin(env.app).post("/api/services/Deepseek-Slow/rename").send({});
    expect(missing.status).toBe(400);
    expect(missing.body && missing.body.code).toBe("VALIDATION_ERROR");
    const empty = await admin(env.app).post("/api/services/Deepseek-Slow/rename").send({ name: "  " });
    expect(empty.status).toBe(400);
    expect(getService("Deepseek-Slow")).not.toBeNull();
  });

  it("nom trop long (> 63) → 400 VALIDATION_ERROR", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "a".repeat(64) });
    expect(res.status).toBe(400);
    expect(res.body && res.body.code).toBe("VALIDATION_ERROR");
  });

  it("champ hors liste blanche → 400 (ex. `description`)", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek-Rapide", description: "non" });
    expect(res.status).toBe(400);
    expect(res.body && res.body.code).toBe("VALIDATION_ERROR");
    expect(String(res.text)).toContain("description");
  });

  it("renommer vers le nom ACTUEL → 200 sans changement (idempotent)", async () => {
    await seedServices();
    const before = getService("Deepseek-Slow");
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek-Slow" });
    expect(res.status).toBe(200);
    expect(serviceOf(res).name).toBe("Deepseek-Slow");
    expect(getService("Deepseek-Slow")).toEqual(before);
  });

  it("le service renommé est ensuite appelable SOUS LE NOUVEAU NOM (/v1/models)", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek-Rapide" });
    expect(res.status).toBe(200);

    const models = await api(env.app).get("/v1/models");
    expect(models.status).toBe(200);
    const ids = (models.body as { data?: Array<{ id?: string }> }).data?.map((m) => m.id) ?? [];
    expect(ids).toContain("Deepseek-Rapide");
    expect(ids).not.toContain("Deepseek-Slow");
  });

  it("aucun secret dans la réponse, et route réservée à la SESSION (clé d'API refusée)", async () => {
    await seedServices();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/rename")
      .send({ name: "Deepseek-Rapide" });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain("k-test-service-rename-0001");

    const anon = await request(env.app).post("/api/services/Deepseek-Slow/rename").send({ name: "X-Y" });
    expect(anon.status).toBe(401);
  });
});
