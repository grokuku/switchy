/**
 * Clés d'API des OUTILS — PORTÉE : « une clé ne sert qu'à utiliser les modèles ».
 *
 * ⚠️ CHANGEMENT DE CONTRAT VOULU (Lot A « portée des clés ») : une clé d'API
 * n'authentifie PLUS les routes d'administration (`/api/providers`, `/api/services`,
 * `/api/settings`, `/api/keys`, `/api/calls`, `/api/dashboard`, `/api/native`) —
 * celles-ci exigent la SESSION du navigateur (401 `SESSION_REQUIRED`, voir
 * `key-scope.test.ts` pour la matrice complète). Ce n'est PAS un affaiblissement
 * de la protection : c'est un RÉTRÉCISSEMENT des droits d'une clé (avant, une clé
 * valait administrateur). La session d'administration, elle, est testée par
 * `session.test.ts` ; le parcours de connexion HTTP complet aussi.
 *
 * Ce fichier couvre : l'API n'est jamais ouverte, et la clé reste le contrat des
 * routes CHAT (aucun cookie, aucun CSRF) — exactement comme avant.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { admin, makeTestEnv, createApiKey, installMockFetch, jsonResponse, type TestEnv } from "./helpers.js";

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => env.cleanup());

describe("clés d'API — plus de mode amorçage", () => {
  it("sans clé ni session → 401 JSON (l'API n'est jamais ouverte)", async () => {
    const res = await request(env.app).get("/v1/models");
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
    expect(res.headers["content-type"]).toMatch(/application\/json/);
  });

  it("sans clé ni session → les routes d'administration répondent 401 SESSION_REQUIRED", async () => {
    const res = await request(env.app).get("/api/providers");
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_REQUIRED");
    expect(res.headers["content-type"]).toMatch(/application\/json/);
  });
});

describe("clés d'API — routes CHAT (contrat des outils, inchangé)", () => {
  it("sans clé → 401 ; avec la bonne clé → 200 sur /v1/models", async () => {
    const key = await createApiKey(env.app, "yuki");

    const missing = await request(env.app).get("/v1/models");
    expect(missing.status).toBe(401);

    const bad = await request(env.app).get("/v1/models").set("X-API-Key", "switchy_deadbeef");
    expect(bad.status).toBe(401);

    const ok = await request(env.app).get("/v1/models").set("X-API-Key", key);
    expect(ok.status).toBe(200);

    const bearer = await request(env.app).get("/v1/models").set("Authorization", `Bearer ${key}`);
    expect(bearer.status).toBe(200);
  });

  it("la clé relaie un chat SANS cookie ni jeton CSRF (aucun en-tête d'ambiance)", async () => {
    const key = await createApiKey(env.app, "pi-web");
    await admin(env.app)
      .post("/api/providers")
      .send({ id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    await admin(env.app).post("/api/services").send({
      name: "chat",
      principal: { providerId: "p1", model: "m", reasoning: "off" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    const mock = installMockFetch(() =>
      jsonResponse({ id: "c1", choices: [{ index: 0, message: { role: "assistant", content: "ok" } }] }),
    );
    try {
      const res = await request(env.app)
        .post("/v1/chat/completions")
        .set("X-API-Key", key)
        .send({ model: "chat", messages: [{ role: "user", content: "bonjour" }] });
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).toContain("ok");
    } finally {
      mock.restore();
    }
  });

  it("clé d'environnement acceptée sur le chat (SWITCHY_API_KEY)", async () => {
    const other = makeTestEnv({ SWITCHY_API_KEY: "switchy_env_bootstrap_key" });
    try {
      const missing = await request(other.app).get("/v1/models");
      expect(missing.status).toBe(401);

      const ok = await request(other.app).get("/v1/models").set("X-API-Key", "switchy_env_bootstrap_key");
      expect(ok.status).toBe(200);
    } finally {
      other.cleanup();
    }
  });
});

describe("gestion des clés — réservée à la SESSION", () => {
  it("la clé n'est renvoyée qu'à la création ; l'aperçu est masqué ensuite", async () => {
    const secret = await createApiKey(env.app, "pi-web");
    expect(secret).toMatch(/^switchy_[0-9a-f]{32}$/);

    const list = await admin(env.app).get("/api/keys");
    expect(list.status).toBe(200);
    expect(list.body.keys).toHaveLength(1);
    expect(list.body.keys[0].keyPreview).toMatch(/…$/);
    expect(JSON.stringify(list.body)).not.toContain(secret);
    expect(JSON.stringify(list.body)).not.toContain("scrypt:");
  });

  it("création HTTP d'une clé par la SESSION ; une CLÉ ne peut pas en créer une autre", async () => {
    const existing = await createApiKey(env.app, "yuki");
    const viaKey = await request(env.app)
      .post("/api/keys")
      .set("X-API-Key", existing)
      .send({ name: "escalade" });
    expect(viaKey.status).toBe(401);
    expect(viaKey.body.code).toBe("SESSION_REQUIRED");

    const viaSession = await admin(env.app).post("/api/keys").send({ name: "pi-web" });
    expect(viaSession.status).toBe(201);
    expect(viaSession.body.secret).toMatch(/^switchy_[0-9a-f]{32}$/);
  });

  it("révocation d'une clé inconnue → 404 (et le secret jamais réaffiché)", async () => {
    const res = await admin(env.app).delete("/api/keys/switchyk_inconnu");
    expect(res.status).toBe(404);
  });

  it("une CLÉ ne peut pas révoquer une autre clé → 401 SESSION_REQUIRED", async () => {
    const key = await createApiKey(env.app, "outil");
    const victim = await createApiKey(env.app, "victime");
    const res = await request(env.app)
      .delete(`/api/keys/${victim}`)
      .set("X-API-Key", key);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_REQUIRED");
  });
});

describe("clé d'API et écriture de configuration", () => {
  it("une clé n'écrit PLUS les réglages → 401 SESSION_REQUIRED (contrat INVERSÉ)", async () => {
    const key = await createApiKey(env.app, "pi-web");
    const res = await request(env.app)
      .post("/api/settings")
      .set("X-API-Key", key)
      .send({ settings: { SWITCHY_CONCURRENCY: "7" } });
    // Avant ce lot : 200 (la clé valait administrateur, sans CSRF ni garde-fou).
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_REQUIRED");

    // Rien n'a été écrit : la valeur par défaut est intacte.
    const settings = await admin(env.app).get("/api/settings");
    const concurrency = (settings.body.groups as Array<{ settings: Array<{ name: string; value: string }> }>)
      .flatMap((group) => group.settings)
      .find((setting) => setting.name === "SWITCHY_CONCURRENCY");
    expect(concurrency?.value).toBe("3");
  });

  it("la SESSION écrit les réglages (avec son jeton CSRF) → 200", async () => {
    const viaSession = await admin(env.app).post("/api/settings").send({ settings: { SWITCHY_CONCURRENCY: "7" } });
    expect(viaSession.status).toBe(200);
    expect(viaSession.body.updated).toContain("SWITCHY_CONCURRENCY");
  });
});
