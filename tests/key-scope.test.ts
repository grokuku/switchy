/**
 * PORTÉE DES CLÉS D'API — « une clé ne sert qu'à utiliser les modèles » (Lot A).
 *
 * Matrice EXHAUSTIVE, dans les deux sens :
 *
 *   | Catégorie | Route                                            | Clé | Session |
 *   |-----------|--------------------------------------------------|-----|---------|
 *   | PUBLIC    | GET /health, /api/session{,/login}                |  —  |    —    |
 *   | CHAT      | /v1/*, /api/llm/:service, /api/system/:service    | 200 |   200   |
 *   | ADMIN     | /api/providers|services|settings|keys|calls|      | 401 |   200   |
 *   |           | /api/dashboard|native                            |     |         |
 *
 * Une clé n'a AUCUN accès d'administration : il n'existe PAS de « clé admin »,
 * donc aucune escalade possible par une clé. Le direct WebSocket `/ws/activity`
 * suit la même règle (couvert par `live-hub.test.ts`).
 *
 * Aucun accès réseau : le fournisseur est mocké (`installMockFetch`).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import {
  admin,
  createApiKey,
  installMockFetch,
  jsonResponse,
  makeTestEnv,
  seedProvider,
  seedService,
  sessionHeaders,
  step,
  type TestEnv,
} from "./helpers.js";
import { DEFAULT_ADMIN_PASSWORD } from "../src/session-store.js";
import { attachActivityWs, resetUpgradeRateLimit } from "../src/live/ws.js";

let env: TestEnv;
let key: string;
let mock: ReturnType<typeof installMockFetch> | null = null;

beforeEach(async () => {
  env = makeTestEnv();
  key = await createApiKey(env.app, "outil-de-test");
  mock = null;
});

afterEach(() => {
  mock?.restore();
  env.cleanup();
});

/** En-tête de clé (le contrat des OUTILS : ni cookie, ni CSRF). */
const asKey = (test: request.Test) => test.set("X-API-Key", key);

/** Routes d'ADMINISTRATION : méthode + chemin + corps éventuel. */
const ADMIN_CALLS: Array<{ method: "get" | "post" | "put" | "delete"; path: string; body?: unknown }> = [
  { method: "get", path: "/api/providers" },
  { method: "post", path: "/api/providers", body: { id: "p9", label: "P9", type: "openai-compatible", baseUrl: "https://p9.example/v1" } },
  { method: "put", path: "/api/providers/p9", body: { label: "P9 bis" } },
  { method: "delete", path: "/api/providers/p9" },
  { method: "get", path: "/api/services" },
  { method: "post", path: "/api/services", body: { name: "chat", principal: step("p9", "m"), fallbacks: [] } },
  { method: "put", path: "/api/services/chat", body: { enabled: false } },
  { method: "delete", path: "/api/services/chat" },
  { method: "post", path: "/api/services/chat/test", body: { stepIndex: 0 } },
  { method: "get", path: "/api/settings" },
  { method: "post", path: "/api/settings", body: { settings: { SWITCHY_CONCURRENCY: "9" } } },
  { method: "get", path: "/api/keys" },
  { method: "post", path: "/api/keys", body: { name: "escalade" } },
  { method: "delete", path: "/api/keys/switchyk_inconnu" },
  { method: "get", path: "/api/calls" },
  { method: "get", path: "/api/dashboard" },
  { method: "get", path: "/api/native/p9/api/tags" },
  { method: "post", path: "/api/native/p9/api/chat", body: { model: "m", messages: [] } },
];

describe("une CLÉ d'API n'administre RIEN", () => {
  it.each(ADMIN_CALLS)("$method $path → 401 SESSION_REQUIRED", async ({ method, path, body }) => {
    const res = await asKey(request(env.app)[method](path)).send(body as never);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_REQUIRED");
    expect(res.headers["content-type"]).toMatch(/application\/json/);
  });

  it("aucune écriture n'est appliquée : le catalogue reste vide", async () => {
    await asKey(request(env.app).post("/api/providers")).send({
      id: "p9",
      label: "P9",
      type: "openai-compatible",
      baseUrl: "https://p9.example/v1",
    });
    const health = await request(env.app).get("/health");
    expect(health.body.providers).toBe(0);
    expect(health.body.services).toBe(0);
  });

  it("la clé ne peut pas changer le baseUrl d'un fournisseur (exfiltration de secret)", async () => {
    await seedProvider(env.app, {
      id: "p1",
      label: "P1",
      type: "openai-compatible",
      baseUrl: "https://p1.example/v1",
      apiKey: "sk-P1",
    });
    const res = await asKey(request(env.app).put("/api/providers/p1")).send({ baseUrl: "https://attaquant.example/v1" });
    expect(res.status).toBe(401);
    const list = await admin(env.app).get("/api/providers");
    const provider = (list.body.providers as Array<{ id: string; baseUrl: string }>).find((p) => p.id === "p1");
    expect(provider?.baseUrl).toBe("https://p1.example/v1");
  });
});

describe("la SESSION administre (200)", () => {
  it("GET /api/providers et GET /api/dashboard → 200", async () => {
    const providers = await admin(env.app).get("/api/providers");
    expect(providers.status).toBe(200);
    expect(Array.isArray(providers.body.providers)).toBe(true);

    const dashboard = await admin(env.app).get("/api/dashboard");
    expect(dashboard.status).toBe(200);
  });

  it("PARCOURS HTTP RÉEL : login (mot de passe + CSRF) → /api/providers et /api/dashboard", async () => {
    const agent = request.agent(env.app);
    const state = await agent.get("/api/session");
    const login = await agent
      .post("/api/session/login")
      .set("X-CSRF-Token", state.body.csrfToken as string)
      .send({ password: DEFAULT_ADMIN_PASSWORD });
    expect(login.status).toBe(200);

    expect((await agent.get("/api/providers")).status).toBe(200);
    expect((await agent.get("/api/dashboard")).status).toBe(200);
    // Et la clé, elle, reste refusée sur ces mêmes routes.
    expect((await asKey(request(env.app).get("/api/providers"))).status).toBe(401);
  });
});

describe("une CLÉ d'API utilise les MODÈLES (200)", () => {
  async function seedChat(): Promise<void> {
    await seedProvider(env.app, {
      id: "p1",
      label: "P1",
      type: "openai-compatible",
      baseUrl: "https://p1.example/v1",
      apiKey: "sk-P1",
    });
    await seedService(env.app, {
      name: "chat",
      description: "service de test",
      principal: step("p1", "model-a"),
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
  }

  it("GET /v1/models → 200 (les services activés, jamais un secret)", async () => {
    await seedChat();
    const res = await asKey(request(env.app).get("/v1/models"));
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).toContain("chat");
    expect(JSON.stringify(res.body)).not.toContain("p1.example");
  });

  it("GET /v1/models/:id → 200", async () => {
    await seedChat();
    const res = await asKey(request(env.app).get("/v1/models/chat"));
    expect(res.status).toBe(200);
    expect(res.body.id).toBe("chat");
  });

  it("POST /v1/chat/completions → 200", async () => {
    await seedChat();
    mock = installMockFetch(() =>
      jsonResponse({ id: "c1", choices: [{ index: 0, message: { role: "assistant", content: "ok" } }] }),
    );
    const res = await asKey(request(env.app).post("/v1/chat/completions")).send({
      model: "chat",
      messages: [{ role: "user", content: "bonjour" }],
    });
    expect(res.status).toBe(200);
    expect(res.body.choices[0].message.content).toBe("ok");
  });

  it("POST /api/llm/:service → 200", async () => {
    await seedChat();
    mock = installMockFetch(() =>
      jsonResponse({ id: "c2", choices: [{ index: 0, message: { role: "assistant", content: "ok" } }] }),
    );
    const res = await asKey(request(env.app).post("/api/llm/chat")).send({
      messages: [{ role: "user", content: "bonjour" }],
    });
    expect(res.status).toBe(200);
  });

  it("POST /api/system/:service et POST /v1/systemone → 200", async () => {
    await seedChat();
    const systemOne = {
      model: "chat",
      state: { ticket: "remboursement" },
      questions: { refund: { type: "noul", instructions: "Le client demande-t-il un remboursement ?" } },
    };
    mock = installMockFetch(() => jsonResponse({ answers: { refund: { answer: true } } }));
    const viaService = await asKey(request(env.app).post("/api/system/chat")).send({
      ...systemOne,
      model: undefined,
    });
    expect(viaService.status).toBe(200);

    mock.restore();
    mock = installMockFetch(() => jsonResponse({ answers: { refund: { answer: true } } }));
    const viaRoot = await asKey(request(env.app).post("/v1/systemone")).send(systemOne);
    expect(viaRoot.status).toBe(200);
  });
});

describe("PUBLIC — inchangé", () => {
  it("GET /health et GET /api/session restent ouverts", async () => {
    expect((await request(env.app).get("/health")).status).toBe(200);
    const session = await request(env.app).get("/api/session");
    expect(session.status).toBe(200);
    expect(session.body.authenticated).toBe(false);
  });
});

// ────────────────────────────────────────────────────────────────────────────
// `WS /ws/activity` — le direct de l'onglet « Activité » est lui aussi une vue
// d'ADMINISTRATION : le handshake exige la SESSION. Vérifié sur une VRAIE socket
// (l'interface n'a rien à changer : `new WebSocket(url)` d'une page same-origin
// envoie le cookie de session automatiquement).
// ────────────────────────────────────────────────────────────────────────────

/** Handshake WebSocket brut ; renvoie les octets de réponse (en-têtes compris). */
function rawHandshake(port: number, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => {
      socket.write(
        [
          "GET /ws/activity HTTP/1.1",
          "Host: 127.0.0.1",
          "Upgrade: websocket",
          "Connection: Upgrade",
          "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version: 13",
          ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
          "",
          "",
        ].join("\r\n"),
      );
    });
    let data = "";
    const done = () => {
      socket.destroy();
      resolve(data);
    };
    socket.on("data", (chunk: Buffer) => {
      data += chunk.toString("latin1");
      done();
    });
    socket.on("error", reject);
    socket.setTimeout(3000, done);
  });
}

describe("WS /ws/activity — session obligatoire", () => {
  it("une CLÉ est refusée (401 SESSION_REQUIRED), une SESSION est acceptée (101)", async () => {
    resetUpgradeRateLimit();
    const server = createServer(env.app);
    const detach = attachActivityWs(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      const anonymous = await rawHandshake(port, {});
      expect(anonymous).toContain("401");
      expect(anonymous).toContain("SESSION_REQUIRED");

      const viaKey = await rawHandshake(port, { "X-API-Key": key });
      expect(viaKey).toContain("401");
      expect(viaKey).toContain("SESSION_REQUIRED");

      const viaSession = await rawHandshake(port, { Cookie: sessionHeaders(env.app).Cookie });
      expect(viaSession).toContain("101");
      expect(viaSession).toContain("Sec-WebSocket-Accept");
    } finally {
      detach();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
