/**
 * Duplication d'un service — `POST /api/services/:name/duplicate`.
 *
 * La copie est faite CÔTÉ SERVEUR : la DÉFINITION COMPLÈTE de la source est
 * recopiée (étapes `principal`/`fallbacks` : provider, modèle, réflexion,
 * `enabled` ; capacités ; `vision` tri-état ; `prioritaire` ; `rolling` ;
 * `enabled`). Seuls le NOM et les dates sont neufs. Un service ne porte aucun
 * secret : la réponse est le service lui-même (`{ service }`). Aucun appel
 * réseau : `fetch` n'est pas sollicité par cette route.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { admin, makeTestEnv, seedProvider, seedService, step, type TestEnv } from "./helpers.js";
import { getService, listServices } from "../src/catalog-store.js";

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => env.cleanup());

async function seedDeepseek(): Promise<void> {
  await seedProvider(env.app, {
    id: "ollama-pro",
    label: "Ollama Pro",
    type: "openai-compatible",
    baseUrl: "https://ollama.example/v1",
    apiKey: "k-test-service-duplicate-0001",
  });
  await seedProvider(env.app, {
    id: "openrouter",
    label: "OpenRouter",
    type: "openai-compatible",
    baseUrl: "https://openrouter.example/v1",
  });
  await seedService(env.app, {
    name: "Deepseek-Slow",
    description: "Le lent, pour les brouillons",
    principal: { ...step("ollama-pro", "deepseek-v4:70b"), reasoning: "high" },
    fallbacks: [
      { ...step("openrouter", "deepseek/deepseek-v4"), reasoning: "low" },
      { ...step("ollama-pro", "deepseek-v4:8b"), reasoning: "off", enabled: false },
    ],
    contextWindow: 200000,
    maxOutputTokens: 16384,
    vision: true,
    prioritaire: true,
    rolling: true,
    enabled: false,
  });
}

function serviceOf(res: request.Response): Record<string, unknown> {
  const body = res.body as { service?: Record<string, unknown> };
  return body.service ?? {};
}

describe("duplication d'un service", () => {
  it("crée un NOUVEAU service : nom neuf, définition complète recopiée", async () => {
    await seedDeepseek();

    const res = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(res.status).toBe(201);

    const copyName = String(serviceOf(res).name);
    expect(copyName).not.toBe("Deepseek-Slow");
    expect(copyName).toBe("Deepseek-Slow-copie");

    // Le catalogue porte VRAIMENT la copie, avec la définition complète.
    const stored = getService(copyName);
    expect(stored).not.toBeNull();
    expect(stored?.description).toBe("Le lent, pour les brouillons");
    expect(stored?.principal).toEqual({ providerId: "ollama-pro", model: "deepseek-v4:70b", reasoning: "high", enabled: true });
    expect(stored?.fallbacks).toHaveLength(2);
    expect(stored?.fallbacks[0]).toEqual({
      providerId: "openrouter",
      model: "deepseek/deepseek-v4",
      reasoning: "low",
      enabled: true,
    });
    // L'étape désactivée le RESTE dans la copie (le réglage par étape est copié).
    expect(stored?.fallbacks[1].enabled).toBe(false);
    expect(stored?.contextWindow).toBe(200000);
    expect(stored?.maxOutputTokens).toBe(16384);
    expect(stored?.vision).toBe(true);
    expect(stored?.prioritaire).toBe(true);
    expect(stored?.rolling).toBe(true);
    expect(stored?.enabled).toBe(false);
  });

  it("la réponse ne contient AUCUN secret (pas de clé de fournisseur)", async () => {
    await seedDeepseek();

    const res = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(res.status).toBe(201);
    expect(res.text).not.toContain("k-test-service-duplicate-0001");
    expect(Object.prototype.hasOwnProperty.call(serviceOf(res), "apiKey")).toBe(false);

    const list = await admin(env.app).get("/api/services");
    expect(list.status).toBe(200);
    expect(list.text).not.toContain("k-test-service-duplicate-0001");
  });

  it("le service SOURCE est inchangé (même nom, mêmes étapes, mêmes dates)", async () => {
    await seedDeepseek();
    const before = getService("Deepseek-Slow");
    expect(before).not.toBeNull();

    const res = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(res.status).toBe(201);

    const after = getService("Deepseek-Slow");
    expect(after).toEqual(before);
    // La copie est un enregistrement DISTINCT (pas un alias de la source).
    expect(String(serviceOf(res).name)).not.toBe("Deepseek-Slow");
  });

  it("modifier la copie ne touche pas la source (étapes non partagées)", async () => {
    await seedDeepseek();
    const res = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(res.status).toBe(201);
    const copyName = String(serviceOf(res).name);

    const put = await admin(env.app)
      .put(`/api/services/${encodeURIComponent(copyName)}`)
      .send({ principal: { providerId: "openrouter", model: "autre/modele", reasoning: "off" } });
    expect(put.status).toBe(200);

    const source = getService("Deepseek-Slow");
    expect(source?.principal.model).toBe("deepseek-v4:70b");
    expect(getService(copyName)?.principal.model).toBe("autre/modele");
  });

  it("deux duplications successives produisent deux noms DISTINCTS (aucune collision)", async () => {
    await seedDeepseek();

    const first = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    const second = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(serviceOf(first).name).toBe("Deepseek-Slow-copie");
    expect(serviceOf(second).name).toBe("Deepseek-Slow-copie-2");

    const names = listServices().map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain("Deepseek-Slow-copie");
    expect(names).toContain("Deepseek-Slow-copie-2");
  });

  it("source inexistante → 404", async () => {
    await seedDeepseek();
    const res = await admin(env.app).post("/api/services/inexistant/duplicate").send({});
    expect(res.status).toBe(404);
    expect(res.body && res.body.code).toBe("NOT_FOUND");
  });

  it("un NOM libre peut être fourni en surcharge (la copie le prend)", async () => {
    await seedDeepseek();

    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/duplicate")
      .send({ name: "Deepseek-Rapide", enabled: true });
    expect(res.status).toBe(201);
    expect(serviceOf(res).name).toBe("Deepseek-Rapide");
    const stored = getService("Deepseek-Rapide");
    expect(stored).not.toBeNull();
    // La surcharge `enabled` s'applique, le reste vient de la source.
    expect(stored?.enabled).toBe(true);
    expect(stored?.principal.model).toBe("deepseek-v4:70b");
  });

  it("nom de surcharge DÉJÀ pris → 409 (aucun écrasement)", async () => {
    await seedDeepseek();

    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/duplicate")
      .send({ name: "Deepseek-Slow" });
    expect(res.status).toBe(409);
    expect(res.body && res.body.code).toBe("CONFLICT");
    // La source est intacte et aucune copie n'a été créée.
    expect(listServices()).toHaveLength(1);
  });

  it("nom de surcharge INVALIDE (parenthèses) → 400", async () => {
    await seedDeepseek();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/duplicate")
      .send({ name: "Deepseek (copie)" });
    expect(res.status).toBe(400);
    expect(res.body && res.body.code).toBe("VALIDATION_ERROR");
  });

  it("champ hors liste blanche → 400 (ex. `createdAt`)", async () => {
    await seedDeepseek();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/duplicate")
      .send({ createdAt: "2000-01-01T00:00:00.000Z" });
    expect(res.status).toBe(400);
    expect(res.body && res.body.code).toBe("VALIDATION_ERROR");
    expect(String(res.text)).toContain("createdAt");
  });

  it("étape de surcharge vers un fournisseur INCONNU → 400", async () => {
    await seedDeepseek();
    const res = await admin(env.app)
      .post("/api/services/Deepseek-Slow/duplicate")
      .send({ principal: { providerId: "fantome", model: "x", reasoning: "off" } });
    expect(res.status).toBe(400);
    expect(res.body && res.body.code).toBe("VALIDATION_ERROR");
  });

  it("la copie reste éditable et supprimable comme n'importe quel service", async () => {
    await seedDeepseek();
    const res = await admin(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(res.status).toBe(201);
    const copyName = String(serviceOf(res).name);

    const put = await admin(env.app)
      .put(`/api/services/${encodeURIComponent(copyName)}`)
      .send({ description: "copie retouchée" });
    expect(put.status).toBe(200);
    expect(getService(copyName)?.description).toBe("copie retouchée");

    const del = await admin(env.app).delete(`/api/services/${encodeURIComponent(copyName)}`);
    expect(del.status).toBe(204);
    expect(getService(copyName)).toBeNull();
    expect(getService("Deepseek-Slow")).not.toBeNull();
  });

  it("une clé d'API (sans session) est refusée (route ADMIN)", async () => {
    await seedDeepseek();
    const res = await request(env.app).post("/api/services/Deepseek-Slow/duplicate").send({});
    expect(res.status).toBe(401);
  });
});
