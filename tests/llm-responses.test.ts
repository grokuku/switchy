/**
 * API « Responses » — `POST /v1/responses`, relais TEL QUEL vers
 * `{provider.baseUrl}/responses`.
 *
 * Le client (SDK Pi-Web, `api: "openai-responses"`) PARLE DÉJÀ ce format :
 * Switchy ne traduit RIEN. Ce que cette suite verrouille (aucun réseau :
 * `fetch` est mocké) :
 *   - une clé d'API (ou une session) ⇒ 200, et l'amont reçoit
 *     `{baseUrl}/responses` avec `model = step.model` (le nom du SERVICE envoyé
 *     par le client n'atteint jamais le fournisseur) ;
 *   - le corps « Responses » est relayé INTACT (`input`, `tools` à plat,
 *     `tool_choice`, `include`, `store`, `max_output_tokens`,
 *     `prompt_cache_key`…) — aucune conversion, aucun champ `messages` ;
 *   - le niveau de réflexion du service est IMPOSÉ sous
 *     `reasoning: { effort }` ; `step.reasoning = "off"` ⇒ le champ `reasoning`
 *     est OMIS (jamais `effort: "none"` — c'est le 400 d'origine) ;
 *   - le flux SSE « Responses » est relayé OCTET POUR OCTET (aucune
 *     transformation, aucun tampon), et sans `data: [DONE]` ;
 *   - le journal contient une ligne (service, fournisseur, modèle, statut 200,
 *     `stream: true`, tokens) avec l'`usage` « Responses »
 *     (`input_tokens` / `output_tokens` / `total_tokens` /
 *     `output_tokens_details.reasoning_tokens`) ;
 *   - l'auth est celle de Switchy (401 sans clé ni session), la clé du CLIENT
 *     ne sort jamais, la clé du FOURNISSEUR est ajoutée ;
 *   - repli (principal 503 → étape suivante), 404 service inconnu, 400 `model`
 *     absent, 503 service désactivé ;
 *   - NON-RÉGRESSION : `POST /v1/chat/completions` reçoit toujours
 *     `reasoning_effort` et streame comme avant.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import {
  admin,
  api,
  makeTestEnv,
  installMockFetch,
  seedProvider,
  seedService,
  sessionHeaders,
  jsonResponse,
  sseResponse,
  type TestEnv,
} from "./helpers.js";
import { buildUpstreamBody, instrumentStream, normalizeUsage, upstreamUrl } from "../src/llm/relay.js";
import type { ProviderRecord, ServiceStep } from "../src/catalog-store.js";

let env: TestEnv;
let mock: ReturnType<typeof installMockFetch> | null = null;

beforeEach(() => {
  env = makeTestEnv();
  mock = null;
});

afterEach(() => {
  mock?.restore();
  env.cleanup();
});

/** Étape de service avec un niveau de réflexion explicite (ou aucun). */
function stepWith(providerId: string, model: string, reasoning?: string) {
  return { providerId, model, ...(reasoning === undefined ? {} : { reasoning }) };
}

function readLog(): Array<Record<string, unknown>> {
  const file = join(env.dir, "calls.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Fournisseur « passerelle » + service `GPT6.3Astra` (pas de repli par défaut). */
async function seedResponses(
  options: { reasoning?: string; fallback?: boolean; serviceEnabled?: boolean } = {},
): Promise<void> {
  await seedProvider(env.app, {
    id: "gateway",
    label: "Ubi Local AI Gateway",
    type: "openai-compatible",
    baseUrl: "http://gateway.local/v1",
    apiKey: "sk-FOURNISSEUR_SECRET",
  });
  if (options.fallback) {
    await seedProvider(env.app, {
      id: "secours",
      label: "Secours",
      type: "openai-compatible",
      baseUrl: "https://secours.example/v1",
      apiKey: "sk-SECOURS_SECRET",
    });
  }
  await seedService(env.app, {
    name: "GPT6.3Astra",
    description: "service « Responses »",
    principal: stepWith("gateway", "gpt-6.3-astra", options.reasoning ?? "medium"),
    fallbacks: options.fallback ? [stepWith("secours", "gpt-6.3-astra-secours", options.reasoning ?? "medium")] : [],
    contextWindow: 128000,
    maxOutputTokens: 4096,
    vision: false,
    enabled: options.serviceEnabled ?? true,
  });
}

/** Corps d'une requête « Responses » telle que l'envoie le SDK Pi-Web. */
function responsesBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    model: "GPT6.3Astra",
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "bonjour" }] }],
    stream: true,
    store: false,
    tools: [
      {
        type: "function",
        name: "read_file",
        description: "lit un fichier",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    ],
    tool_choice: "auto",
    max_output_tokens: 256,
    reasoning: { effort: "high", summary: "auto" },
    include: ["reasoning.encrypted_content"],
    prompt_cache_key: "cache-42",
    ...overrides,
  };
}

/** Flux SSE « Responses » : AUCUN `data: [DONE]`, l'usage est dans `response.completed`. */
const RESPONSES_CHUNKS = [
  `event: response.created\ndata: ${JSON.stringify({
    type: "response.created",
    response: { id: "resp_1", model: "gpt-6.3-astra", status: "in_progress" },
  })}\n\n`,
  `event: response.output_item.added\ndata: ${JSON.stringify({
    type: "response.output_item.added",
    output_index: 0,
    item: { type: "function_call", name: "read_file", call_id: "call_1" },
  })}\n\n`,
  `event: response.function_call_arguments.delta\ndata: ${JSON.stringify({
    type: "response.function_call_arguments.delta",
    delta: '{"path":"README.md',
  })}\n\n`,
  `event: response.output_text.delta\ndata: ${JSON.stringify({
    type: "response.output_text.delta",
    delta: "salut",
  })}\n\n`,
  `event: response.completed\ndata: ${JSON.stringify({
    type: "response.completed",
    response: {
      id: "resp_1",
      model: "gpt-6.3-astra",
      status: "completed",
      usage: {
        input_tokens: 120,
        output_tokens: 30,
        total_tokens: 150,
        output_tokens_details: { reasoning_tokens: 12 },
      },
    },
  })}\n\n`,
];

describe("POST /v1/responses — relais du format « Responses »", () => {
  it("avec une clé d'API ⇒ 200 et l'amont reçoit `{baseUrl}/responses` avec `model = step.model`", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await api(env.app).post("/v1/responses").send(responsesBody());

    expect(res.status).toBe(200);
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0].url).toBe("http://gateway.local/v1/responses");
    expect(mock.calls[0].init.method).toBe("POST");
    // La clé du FOURNISSEUR est ajoutée, celle du CLIENT ne sort jamais.
    expect(mock.calls[0].init.headers?.authorization).toBe("Bearer sk-FOURNISSEUR_SECRET");
    expect(mock.calls[0].init.headers?.["x-api-key"]).toBeUndefined();
    expect(mock.calls[0].init.headers?.["content-type"]).toBe("application/json");

    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as Record<string, unknown>;
    // `model` = modèle réel de l'étape, PAS le nom du service.
    expect(sent.model).toBe("gpt-6.3-astra");
    // Corps « Responses » relayé INTACT (aucune conversion, aucun `messages`).
    const client = responsesBody();
    for (const key of [
      "input",
      "stream",
      "store",
      "tools",
      "tool_choice",
      "max_output_tokens",
      "include",
      "prompt_cache_key",
    ]) {
      expect(sent[key]).toEqual(client[key]);
    }
    expect(sent.messages).toBeUndefined();
    expect(sent.reasoning_effort).toBeUndefined();
  });

  it("`step.reasoning = medium` ⇒ `reasoning: { effort: \"medium\" }` (l'effort du client est écrasé)", async () => {
    await seedResponses({ reasoning: "medium" });
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await api(env.app).post("/v1/responses").send(responsesBody());
    expect(res.status).toBe(200);

    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as Record<string, unknown>;
    // Le client demandait `high` : Switchy IMPOSE le niveau du service.
    expect(sent.reasoning).toEqual({ effort: "medium", summary: "auto" });
    expect(sent.reasoning_effort).toBeUndefined();
  });

  it("`step.reasoning = off` ⇒ AUCUN champ `reasoning` (surtout pas `effort: \"none\"`)", async () => {
    await seedResponses({ reasoning: "off" });
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await api(env.app).post("/v1/responses").send(responsesBody());
    expect(res.status).toBe(200);

    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as Record<string, unknown>;
    expect("reasoning" in sent).toBe(false);
    expect(sent.reasoning).toBeUndefined();
    expect(sent.reasoning_effort).toBeUndefined();
    expect(mock.calls[0].init.body ?? "").not.toContain("none");
  });

  it("filet 400 « reasoning.effort » ⇒ niveaux appris + UN réessai avec le niveau le plus proche", async () => {
    await seedResponses({ reasoning: "high" });
    let calls = 0;
    mock = installMockFetch(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse(
            {
              error: {
                message:
                  "Invalid value for 'reasoning.effort': 'high'. Supported values are: 'low', 'medium'.",
              },
            },
            { status: 400 },
          )
        : sseResponse(RESPONSES_CHUNKS);
    });

    const res = await api(env.app).post("/v1/responses").send(responsesBody());
    expect(res.status).toBe(200);
    expect(res.text).toBe(RESPONSES_CHUNKS.join(""));
    expect(mock.calls).toHaveLength(2);

    const first = JSON.parse(mock.calls[0].init.body ?? "{}") as Record<string, unknown>;
    expect(first.reasoning).toMatchObject({ effort: "high" });
    const second = JSON.parse(mock.calls[1].init.body ?? "{}") as Record<string, unknown>;
    // `high` refusé, `medium` = plus fort niveau supporté sous `high`.
    expect(second.reasoning).toMatchObject({ effort: "medium" });
    expect(second.reasoning_effort).toBeUndefined();
    // Le corps du client reste intact (aucune conversion).
    expect(second.input).toEqual(responsesBody().input);

    const log = readLog();
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ attempt: 0, result: "error", status: 400, reasoning: "high" });
    expect(log[1]).toMatchObject({
      attempt: 0,
      result: "ok",
      status: 200,
      reasoning: "medium",
      reasoningRetry: true,
      reasoningDegraded: true,
    });
    expect(log[0].callId).toBe(log[1].callId);
  });

  it("étape sans niveau fourni ⇒ le catalogue la stocke `off` ⇒ AUCUN champ `reasoning`", async () => {
    await seedProvider(env.app, {
      id: "gateway",
      label: "Gateway",
      type: "openai-compatible",
      baseUrl: "http://gateway.local/v1",
      apiKey: "sk-FOURNISSEUR_SECRET",
    });
    await seedService(env.app, {
      name: "GPT6.3Astra",
      description: "",
      principal: { providerId: "gateway", model: "gpt-6.3-astra" },
      fallbacks: [],
      contextWindow: 128000,
      maxOutputTokens: 4096,
      vision: false,
    });
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await api(env.app).post("/v1/responses").send(responsesBody());
    expect(res.status).toBe(200);
    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as Record<string, unknown>;
    // Le catalogue normalise l'absence de niveau en `off` (`catalog-store.ts`) :
    // réflexion éteinte ⇒ le champ `reasoning` n'est pas émis.
    expect("reasoning" in sent).toBe(false);
  });

  it("le flux SSE amont est relayé OCTET POUR OCTET (aucune transformation)", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await api(env.app).post("/v1/responses").send(responsesBody());

    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.text).toBe(RESPONSES_CHUNKS.join(""));
    // Le flux « Responses » ne comporte AUCUN `[DONE]` : rien n'est ajouté.
    expect(res.text).not.toContain("[DONE]");
  });

  it("journalise une ligne : service, modèle, statut 200 et tokens de l'`usage` Responses", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    await api(env.app).post("/v1/responses").send(responsesBody());

    const log = readLog();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      service: "GPT6.3Astra",
      provider: "gateway",
      model: "gpt-6.3-astra",
      result: "ok",
      status: 200,
      stream: true,
      tokens: { promptTokens: 120, completionTokens: 30, totalTokens: 150, reasoningTokens: 12 },
    });
    expect(typeof log[0].durationMs).toBe("number");
    expect(typeof log[0].callId).toBe("string");
    // Nom de la clé (attribution), JAMAIS sa valeur.
    expect(typeof log[0].keyName).toBe("string");
    // ⚠️ La ligne ne contient JAMAIS la clé du fournisseur.
    expect(JSON.stringify(log[0])).not.toContain("FOURNISSEUR_SECRET");
  });

  it("réponse NON streamée : le corps JSON du fournisseur est relayé tel quel et journalisé", async () => {
    await seedResponses();
    const upstream = {
      id: "resp_2",
      model: "gpt-6.3-astra",
      status: "completed",
      output_text: "salut",
      usage: { input_tokens: 40, output_tokens: 8, total_tokens: 48 },
    };
    mock = installMockFetch(() => jsonResponse(upstream));

    const res = await api(env.app)
      .post("/v1/responses")
      .send(responsesBody({ stream: false }));

    expect(res.status).toBe(200);
    expect(res.body).toEqual(upstream);
    expect(readLog()[0]).toMatchObject({
      service: "GPT6.3Astra",
      status: 200,
      stream: false,
      tokens: { promptTokens: 40, completionTokens: 8, totalTokens: 48 },
    });
  });

  it("garde : sans clé ni session ⇒ 401 `UNAUTHORIZED` (aucun appel amont)", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await request(env.app).post("/v1/responses").send(responsesBody());

    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
    expect(mock.calls).toHaveLength(0);
  });

  it("garde : une clé d'API suffit (route CHAT) — et une session d'admin aussi", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const withKey = await api(env.app).post("/v1/responses").send(responsesBody());
    expect(withKey.status).toBe(200);

    const withSession = await request(env.app)
      .post("/v1/responses")
      .set(sessionHeaders(env.app))
      .send(responsesBody());
    expect(withSession.status).toBe(200);
    expect(mock.calls).toHaveLength(2);
  });

  it("`model` absent ⇒ 400 VALIDATION_ERROR (aucun appel amont)", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const res = await api(env.app).post("/v1/responses").send({ input: "bonjour" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
    expect(JSON.stringify(res.body.errors)).toContain("POST /v1/responses");
    expect(mock.calls).toHaveLength(0);
  });

  it("service inconnu ⇒ 404 ; service désactivé ⇒ 503", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    const unknown = await api(env.app)
      .post("/v1/responses")
      .send(responsesBody({ model: "fantome" }));
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("NOT_FOUND");

    env.cleanup();
    env = makeTestEnv();
    await seedResponses({ serviceEnabled: false });
    const disabled = await api(env.app).post("/v1/responses").send(responsesBody());
    expect(disabled.status).toBe(503);
    expect(disabled.body.code).toBe("SERVICE_DISABLED");
    expect(mock.calls).toHaveLength(0);
  });

  it("repli : 503 sur le principal ⇒ l'étape suivante répond (même `callId`, corps inchangé)", async () => {
    await seedResponses({ fallback: true });
    mock = installMockFetch((url) =>
      url.includes("secours")
        ? sseResponse(RESPONSES_CHUNKS)
        : jsonResponse({ error: "overloaded" }, { status: 503 }),
    );

    const res = await api(env.app).post("/v1/responses").send(responsesBody());

    expect(res.status).toBe(200);
    expect(res.text).toBe(RESPONSES_CHUNKS.join(""));
    expect(mock.calls.map((c) => c.url)).toEqual([
      "http://gateway.local/v1/responses",
      "https://secours.example/v1/responses",
    ]);
    const fallbackSent = JSON.parse(mock.calls[1].init.body ?? "{}") as Record<string, unknown>;
    expect(fallbackSent.model).toBe("gpt-6.3-astra-secours");
    expect(fallbackSent.input).toEqual(responsesBody().input);
    const log = readLog();
    expect(log).toHaveLength(2);
    expect(log[0].callId).toBe(log[1].callId);
    expect(log[0]).toMatchObject({ result: "error", status: 503 });
    expect(log[1]).toMatchObject({ result: "ok", status: 200 });
  });

  it("non-régression : `POST /v1/chat/completions` envoie toujours `reasoning_effort` et streame", async () => {
    await seedResponses({ reasoning: "medium" });
    const chunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ];
    mock = installMockFetch(() => sseResponse(chunks));

    const res = await api(env.app)
      .post("/v1/chat/completions")
      .send({ model: "GPT6.3Astra", stream: true, messages: [{ role: "user", content: "salut" }] });

    expect(res.status).toBe(200);
    expect(res.text).toBe(chunks.join(""));
    expect(mock.calls[0].url).toBe("http://gateway.local/v1/chat/completions");
    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as Record<string, unknown>;
    expect(sent).toEqual({
      model: "gpt-6.3-astra",
      stream: true,
      messages: [{ role: "user", content: "salut" }],
      reasoning_effort: "medium",
    });
    // Aucune fuite du vocabulaire « Responses » dans le chemin chat.
    expect(sent.reasoning).toBeUndefined();
    expect(sent.input).toBeUndefined();
  });
});

describe("briques « Responses » (unitaires)", () => {
  const provider = {
    id: "gateway",
    label: "Gateway",
    type: "openai-compatible",
    baseUrl: "http://gateway.local/v1",
    enabled: true,
  } as unknown as ProviderRecord;

  it("`upstreamUrl(provider, \"responses\")` = `{baseUrl}/responses`, MÊME baseUrl que le chat", () => {
    expect(upstreamUrl(provider, "responses")).toBe("http://gateway.local/v1/responses");
    expect(upstreamUrl(provider, "chat")).toBe("http://gateway.local/v1/chat/completions");
  });

  it("`buildUpstreamBody` : `off` ⇒ champ `reasoning` OMIS, jamais `effort: \"none\"`", () => {
    const step = { providerId: "gateway", model: "m", reasoning: "off" } as unknown as ServiceStep;
    const out = buildUpstreamBody({ model: "svc", input: "x", reasoning: { effort: "high" } }, step, provider, "responses");
    expect(out.model).toBe("m");
    expect(out.input).toBe("x");
    expect("reasoning" in out).toBe(false);
    expect(out.reasoning_effort).toBeUndefined();
  });

  it("`buildUpstreamBody` : `medium` ⇒ `reasoning.effort = \"medium\"`, `summary` du client conservé", () => {
    const step = { providerId: "gateway", model: "m", reasoning: "medium" } as unknown as ServiceStep;
    const out = buildUpstreamBody(
      { model: "svc", input: "x", reasoning: { effort: "high", summary: "auto" } },
      step,
      provider,
      "responses",
    );
    expect(out.reasoning).toEqual({ effort: "medium", summary: "auto" });
    expect(out.reasoning_effort).toBeUndefined();
  });

  it("`buildUpstreamBody` : sans niveau (`reasoning` absent de l'étape) ⇒ pass-through du corps", () => {
    const step = { providerId: "gateway", model: "m" } as unknown as ServiceStep;
    const out = buildUpstreamBody(
      { model: "svc", input: "x", reasoning: { effort: "high", summary: "auto" } },
      step,
      provider,
      "responses",
    );
    expect(out.reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  it("`normalizeUsage` couvre `output_tokens_details.reasoning_tokens` (usage « Responses »)", () => {
    expect(
      normalizeUsage({
        input_tokens: 120,
        output_tokens: 30,
        total_tokens: 150,
        output_tokens_details: { reasoning_tokens: 12 },
      }),
    ).toEqual({ promptTokens: 120, completionTokens: 30, totalTokens: 150, reasoningTokens: 12 });
    // `completion_tokens_details` (chat) prime toujours, et reste inchangé.
    expect(
      normalizeUsage({
        prompt_tokens: 5,
        completion_tokens: 2,
        total_tokens: 7,
        completion_tokens_details: { reasoning_tokens: 1 },
      }),
    ).toEqual({ promptTokens: 5, completionTokens: 2, totalTokens: 7, reasoningTokens: 1 });
  });

  it("instrumentStream : `response.completed` vaut fin de l'amont (le client peut couper après)", async () => {
    const encoder = new TextEncoder();
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"type":"response.output_text.delta","delta":"sa"}\n\n'));
        controller.enqueue(
          encoder.encode(
            'data: {"type":"response.completed","response":{"usage":{"input_tokens":9,"output_tokens":4}}}\n\n',
          ),
        );
        // Jamais fermé : le lecteur ne verra pas `done` avant l'annulation.
      },
    });
    const reports: Array<{ aborted: boolean; bytes: number; usage?: unknown }> = [];
    const relayed = instrumentStream(source, () => false, (report) => reports.push(report));
    const reader = relayed.getReader();
    await reader.read();
    await reader.read();
    await reader.cancel();

    expect(reports).toHaveLength(1);
    expect(reports[0].aborted).toBe(false);
    expect(reports[0].usage).toEqual({ promptTokens: 9, completionTokens: 4 });
  });
});

// Le tableau de bord (lecture admin) consomme le journal : un appel « Responses »
// y entre comme n'importe quel autre appel chat.
describe("tableau de bord — un appel « Responses » est compté comme un appel chat", () => {
  it("activité + tokens par service et par fournisseur", async () => {
    await seedResponses();
    mock = installMockFetch(() => sseResponse(RESPONSES_CHUNKS));

    await api(env.app).post("/v1/responses").send(responsesBody());

    const dashboard = await admin(env.app).get("/api/dashboard");
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.activity.calls).toBe(1);
    expect(dashboard.body.tokens.byService["GPT6.3Astra"].prompt).toBe(120);
    expect(dashboard.body.tokens.byProvider.gateway.prompt).toBe(120);
  });
});
