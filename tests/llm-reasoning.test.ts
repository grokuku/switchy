/**
 * Niveau de réflexion — correspondance niveau interne → `reasoning_effort`,
 * injection dans le corps sortant (règle : Switchy IMPOSE), garde-fou du rôle
 * `developer` pour Ollama. AUCUN accès réseau (`fetch` mocké pour la partie API).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { buildUpstreamBody, resolveReasoningEffort } from "../src/llm/relay.js";
import {
  closestSupportedReasoningLevel,
  isOllamaProvider,
  mentionsReasoningEffort,
  normalizeMessagesForProvider,
  normalizeReasoningLevel,
  parseSupportedReasoningValues,
  reasoningWireValue,
} from "../src/llm/reasoning.js";
import { listProviderModels, describeProviderModel } from "../src/llm/model-catalog.js";
import { detectedReasoningLevels, resetDetectedReasoningLevels } from "../src/llm/detected-levels.js";
import { getProvider, type ProviderRecord, type ReasoningLevel, type ServiceStep } from "../src/catalog-store.js";
import {
  admin,
  api,
  makeTestEnv,
  installMockFetch,
  seedProvider,
  seedService,
  jsonResponse,
  type TestEnv,
} from "./helpers.js";

function provider(over: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    id: "p",
    label: "P",
    type: "openai-compatible",
    baseUrl: "https://p.example/v1",
    enabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}
function stepS(reasoning: ReasoningLevel, model = "m"): ServiceStep {
  return { providerId: "p", model, reasoning };
}

describe("correspondance niveau → reasoning_effort", () => {
  it("off → \"none\" (seule valeur qui coupe réellement), jamais \"off\"", () => {
    expect(reasoningWireValue("off", provider())).toBe("none");
    expect(reasoningWireValue("off", provider({ type: "ollama-native" }))).toBe("none");
  });

  it("OpenAI-compatible : identité (le niveau vient de la détection)", () => {
    expect(reasoningWireValue("low", provider())).toBe("low");
    expect(reasoningWireValue("medium", provider())).toBe("medium");
    expect(reasoningWireValue("max", provider())).toBe("max");
  });

  it("Ollama : les niveaux non déclarés sont repliés sur le plus proche (jamais inventés)", () => {
    const ollama = provider({ type: "ollama-native" });
    expect(reasoningWireValue("minimal", ollama)).toBe("low");
    expect(reasoningWireValue("medium", ollama)).toBe("high");
    expect(reasoningWireValue("xhigh", ollama)).toBe("high");
    expect(reasoningWireValue("high", ollama)).toBe("high");
    expect(reasoningWireValue("max", ollama)).toBe("max");
  });

  it("normalise les synonymes d'extinction et détecte les fournisseurs Ollama", () => {
    expect(normalizeReasoningLevel("NONE")).toBe("off");
    expect(normalizeReasoningLevel(" disabled ")).toBe("off");
    expect(normalizeReasoningLevel("MAX")).toBe("max");
    expect(normalizeReasoningLevel("bidon")).toBeNull();
    expect(isOllamaProvider({ type: "ollama-native" })).toBe(true);
    expect(isOllamaProvider({ baseUrl: "https://ollama.com/v1" })).toBe(true);
    expect(isOllamaProvider({ baseUrl: "http://127.0.0.1:11434/v1" })).toBe(true);
    expect(isOllamaProvider({ baseUrl: "https://api.deepseek.com/v1" })).toBe(false);
  });
});

describe("buildUpstreamBody — Switchy IMPOSE le niveau du service", () => {
  it("pose reasoning_effort depuis step.reasoning même si le client en fournit un (écrasement)", () => {
    const out = buildUpstreamBody(
      { model: "client-model", reasoning_effort: "low", messages: [] },
      stepS("high", "service-model"),
      provider(),
    );
    expect(out.model).toBe("service-model");
    expect(out.reasoning_effort).toBe("high"); // client écrasé
  });

  it("off → \"none\" imposé (contrôle fantôme évité)", () => {
    const out = buildUpstreamBody({ messages: [] }, stepS("off"), provider());
    expect(out.reasoning_effort).toBe("none");
  });

  it("mode pass-through : aucun niveau de service → le corps client est intact", () => {
    const body = { reasoning_effort: "medium", messages: [] } as Record<string, unknown>;
    const out = buildUpstreamBody(body, stepS(undefined as unknown as ReasoningLevel), provider());
    expect(out.reasoning_effort).toBe("medium"); // non touché
  });

  it("neutralise le rôle developer pour Ollama, le conserve ailleurs", () => {
    const msgs = [{ role: "developer", content: "sys" }, { role: "user", content: "x" }];
    const ollama = buildUpstreamBody({ messages: msgs }, stepS("off"), provider({ type: "ollama-native" }));
    expect((ollama.messages as Array<Record<string, unknown>>)[0].role).toBe("system");
    const generic = buildUpstreamBody({ messages: msgs }, stepS("off"), provider());
    expect((generic.messages as Array<Record<string, unknown>>)[0].role).toBe("developer");
    // Rien à changer → aucune réécriture (mêmes références).
    expect(normalizeMessagesForProvider([{ role: "user" }], provider({ type: "ollama-native" }))).toBeUndefined();
  });
});

// ── Intégration via l'API (fetch mocké) ──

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

function sentBody(callIndex = 0): Record<string, unknown> {
  return JSON.parse(mock!.calls[callIndex].init.body ?? "{}") as Record<string, unknown>;
}

describe("relais — injection effective du niveau de réflexion", () => {
  it("le corps envoyé au fournisseur contient le niveau du service (écrase le client)", async () => {
    await seedProvider(env.app, {
      id: "p1",
      label: "P1",
      type: "openai-compatible",
      baseUrl: "https://p1.example/v1",
    });
    await seedService(env.app, {
      name: "chat",
      description: "",
      principal: { providerId: "p1", model: "m", reasoning: "high" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    mock = installMockFetch(() => jsonResponse({ choices: [] }));

    await api(env.app)
      .post("/api/llm/chat")
      .send({ messages: [], reasoning_effort: "low" });
    expect(sentBody().reasoning_effort).toBe("high");
  });

  it("le niveau du repli est appliqué à SA tentative", async () => {
    await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    await seedProvider(env.app, { id: "p2", label: "P2", type: "openai-compatible", baseUrl: "https://p2.example/v1" });
    await seedService(env.app, {
      name: "chat",
      description: "",
      principal: { providerId: "p1", model: "a", reasoning: "off" },
      fallbacks: [{ providerId: "p2", model: "b", reasoning: "max" }],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    mock = installMockFetch((url) =>
      url.includes("p1.example")
        ? jsonResponse({ error: "boom" }, { status: 500 })
        : jsonResponse({ choices: [] }),
    );

    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(200);
    expect(sentBody(0).reasoning_effort).toBe("none"); // principal « off »
    expect(sentBody(1).reasoning_effort).toBe("max"); // repli « max »
  });

  it("Ollama : le rôle developer est converti en system avant l'envoi", async () => {
    await seedProvider(env.app, {
      id: "ollama",
      label: "Ollama",
      type: "ollama-native",
      baseUrl: "https://ollama.example/v1",
      nativeUrl: "https://ollama.example",
    });
    await seedService(env.app, {
      name: "chat",
      description: "",
      principal: { providerId: "ollama", model: "qwen3", reasoning: "high" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    mock = installMockFetch(() => jsonResponse({ choices: [] }));

    await api(env.app)
      .post("/api/llm/chat")
      .send({ messages: [{ role: "developer", content: "sys" }, { role: "user", content: "x" }] });
    const messages = sentBody().messages as Array<Record<string, unknown>>;
    expect(messages[0].role).toBe("system");
    expect(sentBody().reasoning_effort).toBe("high");
  });

  it("le niveau « max » est accepté par la validation du catalogue", async () => {
    await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    const res = await admin(env.app).post("/api/services").send({
      name: "svc-max",
      description: "",
      principal: { providerId: "p1", model: "m", reasoning: "max" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.service.principal.reasoning).toBe("max");
  });
});

// ── Correctif ① : normalisation du niveau d'étape ──

/** Lignes du journal d'appels (mode « summary » par défaut). */
function logEntries(): Array<Record<string, unknown>> {
  const file = join(env.dir, "calls.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** Dernière ligne du journal (le verdict final de l'appel). */
function lastLogEntry(): Record<string, unknown> {
  const entries = logEntries();
  return entries[entries.length - 1] ?? {};
}

describe("① normalisation du niveau d'étape (avant comparaison)", () => {
  it("« Medium », « medium », « NONE » sont normalisés puis imposés", () => {
    const mk = (reasoning: string) =>
      buildUpstreamBody(
        { messages: [] },
        { providerId: "p", model: "m", reasoning: reasoning as ReasoningLevel },
        provider(),
      );
    expect(mk("Medium").reasoning_effort).toBe("medium");
    expect(mk(" medium ").reasoning_effort).toBe("medium");
    expect(mk(" NONE ").reasoning_effort).toBe("none");
    expect(mk("High").reasoning_effort).toBe("high");
  });

  it("valeur franchement inconnue ⇒ AVERTISSEMENT, et comportement explicite (aucun niveau imposé)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const out = buildUpstreamBody(
        { messages: [], reasoning_effort: "high" },
        { providerId: "p", model: "m-inconnu-1", reasoning: "bidon-xyz" as ReasoningLevel },
        provider(),
      );
      // Explicite : rien n'est imposé (le corps du client reste intact), MAIS
      // l'anomalie n'est plus silencieuse.
      expect(out.reasoning_effort).toBe("high");
      expect(warn).toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toContain("bidon-xyz");
    } finally {
      warn.mockRestore();
    }
  });

  it("normalise À L'ÉCRITURE dans le catalogue (« Medium » → « medium »)", async () => {
    await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    const res = await admin(env.app).post("/api/services").send({
      name: "svc-norm",
      description: "",
      principal: { providerId: "p1", model: "m", reasoning: " Medium " },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.service.principal.reasoning).toBe("medium");
  });

  it("valeur hors vocabulaire à l'écriture ⇒ refus franc (inchangé)", async () => {
    await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    const res = await admin(env.app).post("/api/services").send({
      name: "svc-invalide",
      description: "",
      principal: { providerId: "p1", model: "m", reasoning: "bidon" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    expect(res.status).toBe(400);
  });
});

// ── Correctif ② : ne pas imposer une valeur refusée quand on la connaît ──

describe("② dégradé au plus proche supporté (liste DÉTECTÉE seulement)", () => {
  const detected: ReasoningLevel[] = ["low", "medium", "high", "xhigh"];

  it("off face à [low, medium, high, xhigh] ⇒ low, marqué dégradé", () => {
    const decision = resolveReasoningEffort(stepS("off"), provider(), detected);
    expect(decision).toMatchObject({ level: "low", wire: "low", degraded: true });
  });

  it("xhigh VALIDE ⇒ conservé (appartenance testée, jamais un ordre supposé)", () => {
    expect(resolveReasoningEffort(stepS("xhigh"), provider(), detected)).toMatchObject({
      level: "xhigh",
      wire: "xhigh",
      degraded: false,
    });
  });

  it("max face à [low, high, max] ⇒ conservé ; face à [low, high] ⇒ high (le plus fort en dessous)", () => {
    expect(resolveReasoningEffort(stepS("max"), provider(), ["low", "high", "max"]).wire).toBe("max");
    expect(resolveReasoningEffort(stepS("max"), provider(), ["low", "high"])).toMatchObject({
      level: "high",
      degraded: true,
    });
  });

  it("liste INCONNUE (detected !== true) ⇒ comportement inchangé : off → « none »", () => {
    expect(resolveReasoningEffort(stepS("off"), provider(), null)).toMatchObject({
      level: "off",
      wire: "none",
      degraded: false,
    });
  });

  it("OLLAMA EXCLU du dégradé : off reste « none » malgré une liste détectée", () => {
    const ollama = provider({ type: "ollama-native" });
    expect(resolveReasoningEffort(stepS("off"), ollama, detected)).toMatchObject({
      level: "off",
      wire: "none",
      degraded: false,
    });
    // et sa table de repli habituelle reste intacte (non-régression)
    expect(resolveReasoningEffort(stepS("medium"), ollama, detected).wire).toBe("high");
  });

  it("plus proche en dessous : ordre explicite, demandé sous tout ⇒ le plus faible supporté", () => {
    expect(closestSupportedReasoningLevel("minimal", ["low", "high"])).toBe("low");
    expect(closestSupportedReasoningLevel("high", ["low", "medium", "high", "xhigh", "max"])).toBe("high");
    expect(closestSupportedReasoningLevel("off", [])).toBe("off");
  });

  it("relais : liste DÉTECTÉE (effort.supported_levels) ⇒ « low » envoyé et dégradé JOURNALISÉ", async () => {
    await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    await seedService(env.app, {
      name: "chat",
      description: "",
      principal: { providerId: "p1", model: "m", reasoning: "off" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    mock = installMockFetch((url) =>
      url.endsWith("/models")
        ? jsonResponse({ data: [{ id: "m", effort: { supported_levels: ["low", "medium", "high", "xhigh"] } }] })
        : jsonResponse({ choices: [] }),
    );
    // Seule la DÉCOUVERTE déclare les niveaux réels du modèle.
    const models = await listProviderModels("p1", { refresh: true });
    expect(models[0].reasoningLevels).toEqual(["low", "medium", "high", "xhigh"]);

    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(200);
    const body = JSON.parse(mock.calls[mock.calls.length - 1].init.body ?? "{}") as Record<string, unknown>;
    expect(body.reasoning_effort).toBe("low");
    expect(lastLogEntry()).toMatchObject({ result: "ok", reasoning: "low", reasoningDegraded: true });
  });

  it("relais : modèle NON détecté (aucun effort déclaré) ⇒ « none » inchangé, aucun dégradé", async () => {
    await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
    await seedService(env.app, {
      name: "chat",
      description: "",
      principal: { providerId: "p1", model: "m", reasoning: "off" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    mock = installMockFetch((url) =>
      url.endsWith("/models") ? jsonResponse({ data: [{ id: "m" }] }) : jsonResponse({ choices: [] }),
    );
    await listProviderModels("p1", { refresh: true });

    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(200);
    const body = JSON.parse(mock.calls[mock.calls.length - 1].init.body ?? "{}") as Record<string, unknown>;
    expect(body.reasoning_effort).toBe("none");
    const entry = lastLogEntry();
    expect(entry).toMatchObject({ result: "ok", reasoning: "none" });
    expect(entry).not.toHaveProperty("reasoningDegraded");
  });
});

// ── Correctif ③ : filet universel — rattraper un 400 qui liste les valeurs ──

const REFUS_400 =
  "Unsupported value: 'reasoning_effort' does not support 'none' with this model. " +
  "Supported values are: 'low', 'medium', 'high', and 'xhigh'.";

async function seedChatOff(): Promise<void> {
  await seedProvider(env.app, { id: "p1", label: "P1", type: "openai-compatible", baseUrl: "https://p1.example/v1" });
  await seedService(env.app, {
    name: "chat",
    description: "",
    principal: { providerId: "p1", model: "m", reasoning: "off" },
    fallbacks: [],
    contextWindow: 8000,
    maxOutputTokens: 1000,
    vision: false,
    enabled: true,
  });
}

describe("③ filet 400 « supported values » — un seul réessai, même étape", () => {
  it("lit un message d'erreur fournisseur (regex tolérante)", () => {
    expect(parseSupportedReasoningValues(REFUS_400)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(parseSupportedReasoningValues('{"error":"supported values: none, low, max"}')).toEqual([
      "off",
      "low",
      "max",
    ]);
    expect(parseSupportedReasoningValues("bad request: missing field")).toBeNull();
    expect(mentionsReasoningEffort(REFUS_400)).toBe(true);
    expect(mentionsReasoningEffort("unsupported value: 'temperature'")).toBe(false);
  });

  it("détecte la forme « responses » (`reasoning.effort` et `effort` seul), sans faux positif", () => {
    // Formes wire réellement rencontrées.
    expect(mentionsReasoningEffort("Invalid value for 'reasoning.effort': 'none'.")).toBe(true);
    expect(mentionsReasoningEffort("unsupported value: 'reasoning_effort'")).toBe(true);
    expect(mentionsReasoningEffort("reasoning effort is not allowed")).toBe(true);
    expect(mentionsReasoningEffort("Invalid value for 'effort': 'max'.")).toBe(true);
    // ⚠️ Aucun faux positif : un mot qui CONTIENT « effort » n'en est pas un.
    expect(mentionsReasoningEffort("too many efforts were retried")).toBe(false);
    expect(mentionsReasoningEffort("an effortful request was rejected")).toBe(false);
    expect(mentionsReasoningEffort("unsupported value: 'temperature'")).toBe(false);
    expect(mentionsReasoningEffort("invalid model name")).toBe(false);
  });

  it("« supported values » : la liste s'arrête à la fin de la PHRASE (aucune valeur qui traîne)", () => {
    // Ce qui suit la liste ne doit JAMAIS entrer dans la liste (`off` cite ici).
    expect(
      parseSupportedReasoningValues(
        "Invalid value for 'reasoning.effort': 'high'. Supported values are: 'low', 'medium'. " +
          "Note: 'off' is not supported on this model.",
      ),
    ).toEqual(["low", "medium"]);
    // Guillemets échappés d'un message JSON.
    expect(
      parseSupportedReasoningValues(
        '{"error":"bad value. Supported values: \\"low\\", \\"high\\". Use \\"none\\" to disable."}',
      ),
    ).toEqual(["low", "high"]);
    // Liste NUE (sans guillemets) : toujours lue.
    expect(parseSupportedReasoningValues("supported values: low, high")).toEqual(["low", "high"]);
  });

  it("400 « supported values » ⇒ UN réessai avec la valeur corrigée, résultat final ok", async () => {
    await seedChatOff();
    let calls = 0;
    mock = installMockFetch(() => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ error: { message: REFUS_400 } }, { status: 400 })
        : jsonResponse({ choices: [] });
    });

    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(200);
    expect(mock.calls).toHaveLength(2);
    expect(sentBody(0).reasoning_effort).toBe("none");
    expect(sentBody(1).reasoning_effort).toBe("low");

    const entries = logEntries();
    // Trace du refus (même callId, même tentative) puis verdict final.
    expect(entries[0]).toMatchObject({ attempt: 0, result: "error", status: 400, reasoning: "none" });
    expect(lastLogEntry()).toMatchObject({
      attempt: 0,
      result: "ok",
      reasoning: "low",
      reasoningRetry: true,
      reasoningDegraded: true,
    });
    expect(entries[0].callId).toBe(lastLogEntry().callId);
  });

  it("400 qui ne parle PAS de reasoning_effort ⇒ AUCUN réessai (on ne masque pas les autres erreurs)", async () => {
    await seedChatOff();
    mock = installMockFetch(() =>
      jsonResponse(
        { error: { message: "Unsupported value: 'temperature' does not support 7. Supported values are: 0, 1." } },
        { status: 400 },
      ),
    );
    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(400);
    expect(mock.calls).toHaveLength(1);
    expect(lastLogEntry()).toMatchObject({ result: "error", status: 400 });
  });

  it("400 qui parle de reasoning_effort SANS liste des valeurs ⇒ aucun réessai", async () => {
    await seedChatOff();
    mock = installMockFetch(() =>
      jsonResponse({ error: { message: "reasoning_effort is not allowed for this model" } }, { status: 400 }),
    );
    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(400);
    expect(mock.calls).toHaveLength(1);
  });

  it("réessai qui échoue ENCORE ⇒ pas de 3ᵉ tentative", async () => {
    await seedChatOff();
    mock = installMockFetch(() =>
      jsonResponse({ error: { message: REFUS_400 } }, { status: 400 }),
    );
    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(400);
    expect(mock.calls).toHaveLength(2); // 1 essai + 1 réessai, jamais 3
    const entries = logEntries();
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ result: "error", status: 400, reasoning: "low", reasoningRetry: true });
  });

  it("System One : passthrough strict inchangé (aucun reasoning_effort, aucun champ de journal)", async () => {
    await seedProvider(env.app, {
      id: "so",
      label: "System One",
      type: "openai-compatible",
      baseUrl: "https://so.example/v1",
    });
    await seedService(env.app, {
      name: "so-triage",
      description: "",
      principal: { providerId: "so", model: "m", reasoning: "off" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    mock = installMockFetch(() =>
      jsonResponse({
        model: "m",
        answers: { team: { type: "choice", choice: "billing", probabilities: { billing: 1 }, confidence: 1 } },
      }),
    );
    const res = await api(env.app)
      .post("/api/system/so-triage")
      .send({
        model: "so-triage",
        state: { ticket: "I was charged twice. Please refund the extra payment." },
        questions: {
          team: {
            type: "choice",
            instructions: "Which team should handle this ticket?",
            criteria: { billing: "Payments and refunds", technical: "Bugs", other: "None of the above" },
          },
        },
      });
    expect(res.status).toBe(200);
    expect(sentBody()).not.toHaveProperty("reasoning_effort");
    expect(lastLogEntry()).not.toHaveProperty("reasoning");
  });
});

// ── Correctif B : la liste apprise d'un 400 est MÉMORISÉE pour l'interface ──

const LEARN_PROVIDER = "learn";
const LEARN_MODEL = "m-appris";
const APPRIS: ReasoningLevel[] = ["low", "medium", "high", "xhigh"];

/** Fournisseur + service dédiés (la mémoire `detected-levels` est un singleton de module). */
async function seedLearnChat(providerOver: Record<string, unknown> = {}, model = LEARN_MODEL): Promise<void> {
  await seedProvider(env.app, {
    id: LEARN_PROVIDER,
    label: "Learn",
    type: "openai-compatible",
    baseUrl: "https://learn.example/v1",
    ...providerOver,
  });
  await seedService(env.app, {
    name: "chat",
    description: "",
    principal: { providerId: LEARN_PROVIDER, model, reasoning: "off" },
    fallbacks: [],
    contextWindow: 8000,
    maxOutputTokens: 1000,
    vision: false,
    enabled: true,
  });
}

/** Le 400 de référence, puis 200 (réessai accepté). */
function mock400ThenOk(message = REFUS_400): ReturnType<typeof installMockFetch> {
  let calls = 0;
  return installMockFetch(() => {
    calls += 1;
    return calls === 1 ? jsonResponse({ error: { message } }, { status: 400 }) : jsonResponse({ choices: [] });
  });
}

/** Route de l'interface : détail d'un modèle (celle qui alimente le sélecteur). */
async function detailDuModele(model = LEARN_MODEL, refresh = false): Promise<Record<string, unknown>> {
  const res = await admin(env.app).get(
    `/api/providers/${LEARN_PROVIDER}/models/${encodeURIComponent(model)}${refresh ? "?refresh=1" : ""}`,
  );
  expect(res.status).toBe(200);
  return (res.body as { model: Record<string, unknown> }).model;
}

describe("④ correctif B — la liste apprise d'un 400 est mémorisée et vue par l'interface", () => {
  beforeEach(() => resetDetectedReasoningLevels());
  afterEach(() => {
    mock?.restore();
    mock = null;
    resetDetectedReasoningLevels();
  });

  it("400 « Supported values are: 'low','medium','high','xhigh' » ⇒ la liste est mémorisée", async () => {
    await seedLearnChat();
    const before = getProvider(LEARN_PROVIDER)!;
    expect(detectedReasoningLevels(before, LEARN_MODEL)).toBeNull();

    mock = mock400ThenOk();
    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(200);

    const provider = getProvider(LEARN_PROVIDER)!;
    expect(detectedReasoningLevels(provider, LEARN_MODEL)).toEqual(APPRIS);
  });

  it("mémorisée MÊME SI le réessai échoue ensuite (400 → 400)", async () => {
    await seedLearnChat();
    mock = installMockFetch(() => jsonResponse({ error: { message: REFUS_400 } }, { status: 400 }));

    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(400);
    expect(mock.calls).toHaveLength(2); // 1 essai + 1 réessai (inchangé)

    expect(detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL)).toEqual(APPRIS);
  });

  it("l'interface voit la liste apprise : détail du modèle = vrais niveaux, `detected` vrai, plus de note", async () => {
    await seedLearnChat();
    // 1) le fournisseur n'expose RIEN dans `/models` : le détail est d'abord
    //    `detected: false` + liste standard (et il reste EN CACHE 30 s).
    mock = installMockFetch((url) =>
      url.endsWith("/models") ? jsonResponse({ data: [{ id: LEARN_MODEL }] }) : jsonResponse({ choices: [] }),
    );
    const avant = await detailDuModele();
    expect(avant.detected).toBe(false);
    expect(avant.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
    expect(typeof avant.note).toBe("string");

    // 2) un 400 liste les valeurs supportées ⇒ liste apprise.
    mock.restore();
    mock = mock400ThenOk();
    await api(env.app).post("/api/llm/chat").send({ messages: [] });
    mock.restore();

    // 3) l'interface redemande le détail SANS `refresh` (entrée encore en cache
    //    30 s avec `detected: false`) : la liste apprise doit PRIMER.
    mock = installMockFetch(() => jsonResponse({ data: [{ id: LEARN_MODEL }] }));
    const apres = await detailDuModele();
    expect(apres.reasoningLevels).toEqual(APPRIS);
    expect(apres.detected).toBe(true);
    expect(apres.note).toBeUndefined();
    expect(JSON.stringify(apres)).not.toContain('"off"');
  });

  it("aucune liste apprise ⇒ comportement inchangé (liste standard, `detected: false`, note)", async () => {
    await seedLearnChat();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: LEARN_MODEL }] }));

    const details = await detailDuModele();
    expect(details.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
    expect(details.detected).toBe(false);
    expect(detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL)).toBeNull();
  });

  it("valeurs INCONNUES filtrées : `foo`/`turbo` n'entrent pas dans la liste proposée", async () => {
    await seedLearnChat();
    mock = mock400ThenOk(
      "Unsupported value: 'reasoning_effort' does not support 'none' with this model. " +
        "Supported values are: 'low', 'foo', 'turbo', 'high'.",
    );
    await api(env.app).post("/api/llm/chat").send({ messages: [] });

    const appris = detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL);
    expect(appris).toEqual(["low", "high"]);
    expect(appris).not.toContain("foo");
    expect(appris).not.toContain("turbo");

    mock.restore();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: LEARN_MODEL }] }));
    const details = await detailDuModele(LEARN_MODEL, true);
    expect(details.reasoningLevels).toEqual(["low", "high"]);
    expect(details).not.toHaveProperty("note");
  });

  it("400 ne citant QUE des valeurs inconnues ⇒ rien n'est mémorisé (liste standard conservée)", async () => {
    await seedLearnChat();
    mock = mock400ThenOk(
      "Unsupported value: 'reasoning_effort' does not support 'none' with this model. " +
        "Supported values are: 'foo', 'turbo'.",
    );
    await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL)).toBeNull();

    mock.restore();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: LEARN_MODEL }] }));
    const details = await detailDuModele(LEARN_MODEL, true);
    expect(details.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
    expect(details.detected).toBe(false);
  });

  it("la mémoire EXPIRE (TTL 30 j) ⇒ retour à la liste standard — et survit à 10 min", async () => {
    await seedLearnChat();
    mock = mock400ThenOk();
    await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL)).toEqual(APPRIS);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 10 min + 1 s : l'ancien TTL est ABANDONNÉ — la liste apprise est encore là.
      vi.setSystemTime(new Date(Date.now() + 10 * 60_000 + 1_000));
      expect(detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL)).toEqual(APPRIS);

      // 30 jours + 1 s : au-delà du TTL long, retour honnête à la liste standard.
      vi.setSystemTime(new Date(Date.now() + 30 * 24 * 60 * 60_000 + 1_000));
      expect(detectedReasoningLevels(getProvider(LEARN_PROVIDER)!, LEARN_MODEL)).toBeNull();

      mock.restore();
      mock = installMockFetch(() => jsonResponse({ data: [{ id: LEARN_MODEL }] }));
      // Lecture DIRECTE du détail (sans la route admin : la session, elle, a
      // légitimement expiré après 30 jours de voyage dans le temps).
      const details = await describeProviderModel(LEARN_PROVIDER, LEARN_MODEL, { refresh: true });
      expect(details.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
      expect(details.detected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Ollama NON affecté : aucun niveau appris d'un 400, détection native inchangée", async () => {
    // Hôte Ollama (`:11434`) : même critère que `isOllamaProvider`.
    await seedLearnChat({ baseUrl: "http://10.0.0.9:11434/v1" });
    mock = mock400ThenOk();
    await api(env.app).post("/api/llm/chat").send({ messages: [] });

    const provider = getProvider(LEARN_PROVIDER)!;
    expect(isOllamaProvider(provider)).toBe(true);
    expect(detectedReasoningLevels(provider, LEARN_MODEL)).toBeNull();

    // Fournisseur Ollama NATIF : sa détection (`/api/show` + `thinking`) reste
    // SEULE source du détail — la mémoire apprise ne la surcharge pas.
    mock.restore();
    mock = installMockFetch(() =>
      jsonResponse({ capabilities: ["completion", "thinking"], thinking: { values: [false, "low", "high"] } }),
    );
    await seedProvider(env.app, {
      id: "oll",
      label: "Ollama",
      type: "ollama-native",
      baseUrl: "http://10.0.0.9:11434",
      nativeUrl: "http://10.0.0.9:11434",
    });
    const res = await admin(env.app).get(`/api/providers/oll/models/${LEARN_MODEL}`);
    expect(res.status).toBe(200);
    const details = (res.body as { model: Record<string, unknown> }).model;
    expect(details.detected).toBe(true);
    expect(details.reasoningLevels).toEqual(["off", "low", "high"]);
    expect(detectedReasoningLevels(getProvider("oll")!, LEARN_MODEL)).toEqual(["off", "low", "high"]);
  });
});
