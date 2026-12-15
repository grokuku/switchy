/**
 * Duplication d'un fournisseur — `POST /api/providers/:id/duplicate`.
 *
 * La copie est faite CÔTÉ SERVEUR : la clé d'API est recopiée en base et
 * n'apparaît JAMAIS dans une réponse (vue publique `apiKey.configured`). Aucun
 * appel réseau : `fetch` n'est pas sollicité par cette route.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { admin, makeTestEnv, seedProvider, type TestEnv } from "./helpers.js";
import { getProvider } from "../src/catalog-store.js";

let env: TestEnv;

/** Clé de test FACTICE (aucune valeur réelle, jamais affichée dans un rapport). */
const SOURCE_KEY = "k-test-duplicate-0001";

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => env.cleanup());

async function seedBoulot(overrides: Record<string, unknown> = {}): Promise<void> {
  await seedProvider(env.app, {
    id: "boulot",
    label: "Boulot",
    type: "openai-compatible",
    baseUrl: "https://llm.boulot.example/v1",
    nativeUrl: "https://llm.boulot.example",
    systemOneUrl: "https://llm.boulot.example/v1/systemone",
    maxConcurrency: 3,
    enabled: true,
    apiKey: SOURCE_KEY,
    ...overrides,
  });
}

function providerOf(res: request.Response): Record<string, unknown> {
  const body = res.body as { provider?: Record<string, unknown> };
  return body.provider ?? {};
}

describe("duplication d'un fournisseur", () => {
  it("crée un NOUVEAU fournisseur : id neuf, même clé en base, mêmes type/baseUrl/URLs/parallélisme", async () => {
    await seedBoulot();

    const res = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    expect(res.status).toBe(201);

    const copyId = String(providerOf(res).id);
    expect(copyId).not.toBe("boulot");
    expect(copyId.startsWith("boulot")).toBe(true);

    // Le même secret est CONSERVÉ en base (jamais renvoyé par l'API).
    const stored = getProvider(copyId);
    expect(stored).not.toBeNull();
    expect(stored?.apiKey).toBe(SOURCE_KEY);
    expect(stored?.type).toBe("openai-compatible");
    expect(stored?.baseUrl).toBe("https://llm.boulot.example/v1");
    expect(stored?.nativeUrl).toBe("https://llm.boulot.example");
    expect(stored?.systemOneUrl).toBe("https://llm.boulot.example/v1/systemone");
    expect(stored?.maxConcurrency).toBe(3);
    expect(stored?.enabled).toBe(true);
  });

  it("la réponse n'expose JAMAIS la clé (vue publique : apiKey.configured, pas de secret)", async () => {
    await seedBoulot();

    const res = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    expect(res.status).toBe(201);

    // Aucune trace du secret, sous aucune forme, dans la réponse sérialisée.
    expect(res.text).not.toContain(SOURCE_KEY);
    const copy = providerOf(res);
    const apiKey = copy.apiKey as { configured?: boolean; preview?: string } | undefined;
    expect(apiKey && typeof apiKey).toBe("object");
    expect(apiKey?.configured).toBe(true);
    expect(typeof apiKey?.preview).toBe("string");
    expect(apiKey?.preview).not.toContain(SOURCE_KEY);

    // La LISTE ne l'expose pas davantage.
    const list = await admin(env.app).get("/api/providers");
    expect(list.status).toBe(200);
    expect(list.text).not.toContain(SOURCE_KEY);
  });

  it("le libellé est suffixé « (copie) » en français", async () => {
    await seedBoulot();

    const res = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    expect(res.status).toBe(201);
    expect(providerOf(res).label).toBe("Boulot (copie)");
  });

  it("le fournisseur SOURCE est inchangé (id, libellé, clé, dates)", async () => {
    await seedBoulot();
    const before = getProvider("boulot");
    expect(before).not.toBeNull();

    const res = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    expect(res.status).toBe(201);

    const after = getProvider("boulot");
    expect(after).toEqual(before);
    // Et la copie est un enregistrement DISTINCT (pas un alias de la source).
    expect(String(providerOf(res).id)).not.toBe("boulot");
  });

  it("deux duplications successives produisent deux id DISTINCTS (aucune collision)", async () => {
    await seedBoulot();

    const first = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    const second = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const firstId = String(providerOf(first).id);
    const secondId = String(providerOf(second).id);
    expect(firstId).not.toBe(secondId);

    const list = await admin(env.app).get("/api/providers");
    const ids = (list.body.providers as { id: string }[]).map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("boulot");
    expect(ids).toContain(firstId);
    expect(ids).toContain(secondId);
  });

  it("source inexistante → 404", async () => {
    const res = await admin(env.app).post("/api/providers/inexistant/duplicate").send({});
    expect(res.status).toBe(404);
    expect(res.body && res.body.code).toBe("NOT_FOUND");
  });

  it("source SANS clé : la copie se fait quand même (apiKey.configured: false)", async () => {
    await seedBoulot({ id: "sans-cle", label: "Sans clé", apiKey: null });

    const res = await admin(env.app).post("/api/providers/sans-cle/duplicate").send({});
    expect(res.status).toBe(201);
    const copy = providerOf(res);
    expect((copy.apiKey as { configured?: boolean }).configured).toBe(false);
    expect(getProvider(String(copy.id))?.apiKey).toBeUndefined();
    expect(res.text).not.toContain("apiKey\":\"");
  });

  it("la copie reste éditable (PUT) : le type y est toujours immuable comme ailleurs", async () => {
    await seedBoulot();
    const res = await admin(env.app).post("/api/providers/boulot/duplicate").send({});
    const copyId = String(providerOf(res).id);

    const put = await admin(env.app)
      .put(`/api/providers/${encodeURIComponent(copyId)}`)
      .send({ label: "Boulot bis", baseUrl: "https://autre.boulot.example/v1" });
    expect(put.status).toBe(200);
    expect((put.body.provider as { label: string }).label).toBe("Boulot bis");
    // La clé copiée a survécu à l'édition (champ absent = inchangé).
    expect(getProvider(copyId)?.apiKey).toBe(SOURCE_KEY);
  });

  it("dupliquer avec type=openai-responses : la copie a ce type ET la même clé (en base), la source garde le sien", async () => {
    await seedBoulot();

    const res = await admin(env.app)
      .post("/api/providers/boulot/duplicate")
      .send({ type: "openai-responses", label: "Boulot responses" });
    expect(res.status).toBe(201);

    const copy = providerOf(res);
    expect(copy.type).toBe("openai-responses");
    expect(copy.label).toBe("Boulot responses");

    // Même clé en BASE (jamais renvoyée), et le type de la SOURCE n'a pas bougé.
    const stored = getProvider(String(copy.id));
    expect(stored?.apiKey).toBe(SOURCE_KEY);
    expect(stored?.type).toBe("openai-responses");
    expect(res.text).not.toContain(SOURCE_KEY);
    expect(getProvider("boulot")?.type).toBe("openai-compatible");
    expect(getProvider("boulot")?.label).toBe("Boulot");
  });

  it("surcharges : id, baseUrl et maxConcurrency fournis sont appliqués à la copie", async () => {
    await seedBoulot();

    const res = await admin(env.app).post("/api/providers/boulot/duplicate").send({
      id: "boulot-responses",
      baseUrl: "https://responses.boulot.example/v1",
      maxConcurrency: 7,
      nativeUrl: "",
    });
    expect(res.status).toBe(201);
    expect(providerOf(res).id).toBe("boulot-responses");

    const stored = getProvider("boulot-responses");
    expect(stored?.baseUrl).toBe("https://responses.boulot.example/v1");
    expect(stored?.maxConcurrency).toBe(7);
    expect(stored?.nativeUrl).toBeUndefined();
    expect(stored?.apiKey).toBe(SOURCE_KEY);
    // La source n'a rien perdu de ses propres URL.
    expect(getProvider("boulot")?.nativeUrl).toBe("https://llm.boulot.example");
  });

  it("type invalide en surcharge → 400 (aucune copie créée)", async () => {
    await seedBoulot();

    const res = await admin(env.app)
      .post("/api/providers/boulot/duplicate")
      .send({ type: "nimporte-quoi" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("type:");

    const list = await admin(env.app).get("/api/providers");
    expect((list.body.providers as { id: string }[]).map((p) => p.id)).toEqual(["boulot"]);
    expect(getProvider("boulot")?.type).toBe("openai-compatible");
  });

  it("champ hors liste blanche (apiKey) → 400 : on ne réécrit pas la clé par la duplication", async () => {
    await seedBoulot();

    const res = await admin(env.app)
      .post("/api/providers/boulot/duplicate")
      .send({ apiKey: "autre-cle-interdite" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("not allowed when duplicating");
    // Et AUCUNE trace de la valeur refusée dans la réponse.
    expect(res.text).not.toContain("autre-cle-interdite");
  });

  it("id de surcharge déjà pris → 409", async () => {
    await seedBoulot();

    const res = await admin(env.app)
      .post("/api/providers/boulot/duplicate")
      .send({ id: "boulot" });
    expect(res.status).toBe(409);
    expect(getProvider("boulot")?.apiKey).toBe(SOURCE_KEY);
  });

  it("la route hérite de la garde SESSION : une clé d'API est refusée (401)", async () => {
    await seedBoulot();
    const res = await request(env.app)
      .post("/api/providers/boulot/duplicate")
      .set("X-API-Key", "switchy_test_tool_key_0000000000000000")
      .send({});
    expect(res.status).toBe(401);
    expect(getProvider("boulot-copie")).toBeNull();
  });
});
