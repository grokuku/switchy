/**
 * Routes de découverte des modèles — `/api/providers/:id/models` et
 * `/api/providers/:id/models/:model`. AUCUN réseau : `fetch` est mocké.
 *
 * Couvre : OpenAI-compatible (`GET {baseUrl}/models`), Ollama natif
 * (`GET {nativeUrl}/api/tags` + `POST {nativeUrl}/api/show`), clé DU
 * fournisseur, fournisseur injoignable (502), 401 (message auth clair),
 * liste vide, capacités détectées vs non exposées, et identifiant avec `/`.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { admin, makeTestEnv, installMockFetch, seedProvider, jsonResponse, type TestEnv } from "./helpers.js";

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

async function seedOpenAi(): Promise<void> {
  await seedProvider(env.app, {
    id: "openai",
    label: "OpenAI",
    type: "openai-compatible",
    baseUrl: "https://api.openai.example/v1",
    apiKey: "sk-openai-secret",
  });
}

async function seedOllama(): Promise<void> {
  await seedProvider(env.app, {
    id: "ollama",
    label: "Ollama",
    type: "ollama-native",
    baseUrl: "https://ollama.example/v1",
    nativeUrl: "https://ollama.example",
    apiKey: "ollama-secret",
  });
}

describe("liste des modèles", () => {
  it("OpenAI-compatible : GET {baseUrl}/models avec la clé du fournisseur", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "gpt-x" }, { id: "gpt-y" }, { id: "audio-z" }] }));

    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.status).toBe(200);
    expect(res.body.models.map((m: { id: string }) => m.id)).toEqual(["gpt-x", "gpt-y", "audio-z"]);
    expect(mock.calls[0].url).toBe("https://api.openai.example/v1/models");
    expect(mock.calls[0].init.headers?.authorization).toBe("Bearer sk-openai-secret");
  });

  it("Ollama natif : GET {nativeUrl}/api/tags (clé du fournisseur, jamais celle du client)", async () => {
    await seedOllama();
    mock = installMockFetch(() =>
      jsonResponse({ models: [{ name: "qwen3:8b", model: "qwen3:8b", size: 5_000_000 }, { name: "llama3.3" }] }),
    );

    const res = await admin(env.app).get("/api/providers/ollama/models");
    expect(res.status).toBe(200);
    expect(res.body.models.map((m: { id: string }) => m.id)).toEqual(["qwen3:8b", "llama3.3"]);
    expect(mock.calls[0].url).toBe("https://ollama.example/api/tags");
    expect(mock.calls[0].init.headers?.authorization).toBe("Bearer ollama-secret");
  });

  it("liste vide → 200 avec un tableau vide (pas d'erreur)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [] }));
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.status).toBe(200);
    expect(res.body.models).toEqual([]);
  });

  it("fournisseur injoignable → 502 message clair", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("PROVIDER_UNREACHABLE");
  });

  it("401 amont → 502 PROVIDER_AUTH_ERROR (clé absente ou invalide)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ error: "unauthorized" }, { status: 401 }));
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("PROVIDER_AUTH_ERROR");
  });

  it("fournisseur inconnu → 404", async () => {
    mock = installMockFetch(() => jsonResponse({ data: [] }));
    const res = await admin(env.app).get("/api/providers/inconnu/models");
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("NOT_FOUND");
    expect(mock.calls).toHaveLength(0);
  });
});

describe("métadonnées des modèles (liste)", () => {
  it("entrée OpenAI complète → label, contexte, sortie max et capacités", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({
        data: [
          {
            id: "claude-opus-5-5[1m]",
            display_name: "Claude Opus 5.5",
            context_length: 1_000_000,
            max_completion_tokens: 128_000,
            input_modalities: ["text", "image"],
            capabilities: { tools: true, vision: true, reasoning: true },
            effort: { supported_levels: ["low", "high"] },
          },
        ],
      }),
    );

    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.status).toBe(200);
    expect(res.body.providerId).toBe("openai");
    expect(res.body.models).toHaveLength(1);
    expect(res.body.models[0]).toEqual({
      id: "claude-opus-5-5[1m]",
      label: "Claude Opus 5.5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: { vision: true, tools: true, thinking: true },
      reasoningLevels: ["low", "high"],
    });
    expect(mock.calls).toHaveLength(1); // un SEUL appel, quel que soit le nombre de modèles
  });

  it("découverte absente (ids nus) → champs absents, label = id", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "gpt-x" }, "gpt-y"] }));

    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.status).toBe(200);
    // Aucune valeur inventée : ni contexte, ni capacité, ni niveau de réflexion.
    expect(res.body.models).toEqual([
      { id: "gpt-x", label: "gpt-x" },
      { id: "gpt-y", label: "gpt-y" },
    ]);
  });

  it("`max_completion_tokens` est pris en compte (repli de `max_output_tokens`)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({ data: [{ id: "m", max_completion_tokens: 8192, context_length: 200_000 }] }),
    );
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.body.models[0].maxOutputTokens).toBe(8192);
    expect(res.body.models[0].contextWindow).toBe(200_000);
  });

  it("`max_output_tokens` prime sur `max_completion_tokens`", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({ data: [{ id: "m", max_output_tokens: 4096, max_completion_tokens: 8192 }] }),
    );
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.body.models[0].maxOutputTokens).toBe(4096);
  });

  it("`capabilities.tools: false` est respecté (jamais forcé à true)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({ data: [{ id: "sans-outils", capabilities: { tools: false, vision: false, reasoning: false } }] }),
    );
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.body.models[0].capabilities).toEqual({ vision: false, tools: false, thinking: false });
  });

  it("capacité NON déclarée → champ ABSENT (jamais un `false` inventé)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m", capabilities: { vision: true } }] }));
    const res = await admin(env.app).get("/api/providers/openai/models");
    // `thinking` n'a jamais été annoncé : il n'est pas écrit du tout.
    expect(res.body.models[0].capabilities).toEqual({ vision: true });
  });

  it("seule `{ tools: true }` déclarée → `vision` et `thinking` ABSENTS (pas `false`)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m", capabilities: { tools: true } }] }));
    const res = await admin(env.app).get("/api/providers/openai/models");
    const caps = res.body.models[0].capabilities;
    expect(caps).toEqual({ tools: true });
    expect(caps).not.toHaveProperty("vision");
    expect(caps).not.toHaveProperty("thinking");
  });

  it("`capabilities` en TABLEAU de chaînes (forme Ollama) est accepté", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m", capabilities: ["completion", "tools", "vision"] }] }));
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.body.models[0].capabilities).toEqual({ vision: true, tools: true, thinking: false });
  });

  it("entrée sans `id` → ignorée (jamais un modèle vide dans la liste)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ display_name: "orphelin" }, { id: "ok" }, 42, null] }));
    const res = await admin(env.app).get("/api/providers/openai/models");
    expect(res.body.models.map((m: { id: string }) => m.id)).toEqual(["ok"]);
  });

  it("Ollama natif : aucun appel supplémentaire par modèle (pas de métadonnée inventée)", async () => {
    await seedOllama();
    mock = installMockFetch(() => jsonResponse({ models: [{ name: "qwen3:8b", size: 1234 }] }));
    const res = await admin(env.app).get("/api/providers/ollama/models");
    expect(res.body.models[0]).toEqual({ id: "qwen3:8b", label: "qwen3:8b", size: 1234 });
    expect(mock.calls).toHaveLength(1);
  });

  it("`?refresh=1` : l'amont n'est appelé QU'UNE fois (zéro appel par modèle)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({
        data: [
          { id: "a", context_length: 1000 },
          { id: "b", context_length: 2000 },
          { id: "c", context_length: 3000 },
        ],
      }),
    );

    const res = await admin(env.app).get("/api/providers/openai/models?refresh=1");
    expect(res.status).toBe(200);
    expect(res.body.models).toHaveLength(3);
    expect(mock.calls).toHaveLength(1);
    expect(mock.calls[0].url).toBe("https://api.openai.example/v1/models");
  });

  it("le détail d'un modèle lit les MÊMES champs que la liste (`display_name`, `max_completion_tokens`)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({
        data: [
          {
            id: "gpt-6-1",
            display_name: "GPT 6.1",
            context_length: 128_000,
            max_completion_tokens: 16_384,
            capabilities: { tools: true, vision: true, reasoning: true },
          },
        ],
      }),
    );
    const res = await admin(env.app).get("/api/providers/openai/models/gpt-6-1");
    expect(res.status).toBe(200);
    expect(res.body.model.detected).toBe(true);
    expect(res.body.model.contextWindow).toBe(128_000);
    expect(res.body.model.maxOutputTokens).toBe(16_384);
    expect(res.body.model.capabilities).toEqual({ completion: true, tools: true, thinking: true, vision: true });
  });

  it("détail : capacité non déclarée → champ ABSENT (jamais `false`), `tools` indéterminé → `true`", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m", capabilities: { vision: true } }] }));
    const res = await admin(env.app).get("/api/providers/openai/models/m");
    expect(res.status).toBe(200);
    // CHANGEMENT DE CONTRAT : `thinking` n'est pas déclaré → ABSENT ("inconnu"),
    // plus de `thinking: false` inventé. `tools` indéterminé reste `true`
    // (règle d'exécution : un modèle dont on ignore tout reste outillé).
    expect(res.body.model.capabilities).toEqual({ completion: true, tools: true, vision: true });
    expect("thinking" in res.body.model.capabilities).toBe(false);
  });

  it("détail : seule `{ tools: true }` déclarée → ni `vision` ni `thinking` dans la réponse", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m", capabilities: { tools: true } }] }));
    const res = await admin(env.app).get("/api/providers/openai/models/m");
    expect(res.status).toBe(200);
    const caps = res.body.model.capabilities;
    expect(caps.tools).toBe(true);
    expect("vision" in caps).toBe(false);
    expect("thinking" in caps).toBe(false);
  });

  it("détail : `vision: true` déclarée → `vision: true` présent (non-régression)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() =>
      jsonResponse({ data: [{ id: "m", capabilities: { vision: true, tools: true, reasoning: true } }] }),
    );
    const res = await admin(env.app).get("/api/providers/openai/models/m");
    expect(res.status).toBe(200);
    expect(res.body.model.capabilities.vision).toBe(true);
    expect(res.body.model.capabilities.thinking).toBe(true);
  });

  it("détail : `vision: false` explicitement déclarée → `vision: false` présent", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m", capabilities: { vision: false } }] }));
    const res = await admin(env.app).get("/api/providers/openai/models/m");
    expect(res.status).toBe(200);
    expect(res.body.model.capabilities.vision).toBe(false);
  });
});

describe("capacités d'un modèle", () => {
  it("Ollama natif : POST /api/show → capacités + taille de contexte pré-remplies", async () => {
    await seedOllama();
    mock = installMockFetch((url, init) => {
      expect(url).toBe("https://ollama.example/api/show");
      expect(init.method).toBe("POST");
      return jsonResponse({
        capabilities: ["completion", "tools", "thinking", "vision"],
        model_info: { "qwen3.context_length": 32768, "qwen3.attention.head_count": 8 },
      });
    });

    const res = await admin(env.app).get("/api/providers/ollama/models/qwen3:8b");
    expect(res.status).toBe(200);
    expect(res.body.model.detected).toBe(true);
    expect(res.body.model.capabilities).toEqual({ completion: true, tools: true, thinking: true, vision: true });
    expect(res.body.model.contextWindow).toBe(32768);
    expect(res.body.model.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as { model?: string };
    expect(sent.model).toBe("qwen3:8b");
  });

  it("Ollama natif sans capacité « thinking » → réflexion limitée à « off »", async () => {
    await seedOllama();
    mock = installMockFetch(() => jsonResponse({ capabilities: ["completion"], model_info: {} }));
    const res = await admin(env.app).get("/api/providers/ollama/models/embed");
    expect(res.status).toBe(200);
    expect(res.body.model.detected).toBe(true);
    expect(res.body.model.capabilities.thinking).toBe(false);
    expect(res.body.model.reasoningLevels).toEqual(["off"]);
  });

  it("Ollama natif : le bloc `thinking` fixe les VRAIS niveaux (false → off, default)", async () => {
    await seedOllama();
    mock = installMockFetch(() =>
      jsonResponse({
        capabilities: ["completion", "tools", "thinking"],
        model_info: { "qwen3.context_length": 32768 },
        thinking: { values: [false, "low", "high", "max"], default: "high" },
      }),
    );
    const res = await admin(env.app).get("/api/providers/ollama/models/qwen3:8b");
    expect(res.status).toBe(200);
    expect(res.body.model.reasoningLevels).toEqual(["off", "low", "high", "max"]);
    expect(res.body.model.reasoningDefault).toBe("high");
  });

  it("Ollama natif : bloc `thinking` sans `false` → pas de niveau « off »", async () => {
    await seedOllama();
    mock = installMockFetch(() =>
      jsonResponse({ capabilities: ["thinking"], thinking: { values: ["low", "high"] } }),
    );
    const res = await admin(env.app).get("/api/providers/ollama/models/m");
    expect(res.body.model.reasoningLevels).toEqual(["low", "high"]);
    expect(res.body.model.reasoningDefault).toBeUndefined();
  });

  it("OpenAI-compatible exposant `effort.supported_levels` (DeepSeek) : niveaux réels respectés", async () => {
    await seedOpenAi();
    mock = installMockFetch((url) => {
      expect(url).toBe("https://api.openai.example/v1/models");
      return jsonResponse({
        data: [
          { id: "autre-modele" },
          {
            id: "deepseek-chat",
            effort: { supported_levels: ["low", "medium", "high"] },
            context_window: 65536,
            max_output_tokens: 8192,
            input_modalities: ["text"],
          },
        ],
      });
    });
    const res = await admin(env.app).get("/api/providers/openai/models/deepseek-chat");
    expect(res.status).toBe(200);
    expect(res.body.model.detected).toBe(true);
    expect(res.body.model.reasoningLevels).toEqual(["low", "medium", "high"]);
    expect(res.body.model.contextWindow).toBe(65536);
    expect(res.body.model.maxOutputTokens).toBe(8192);
  });

  it("OpenAI-compatible : capacités non exposées → detected=false + note (liste standard, saisie manuelle)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({}));
    const res = await admin(env.app).get("/api/providers/openai/models/gpt-x");
    expect(res.status).toBe(200);
    expect(res.body.model.detected).toBe(false);
    expect(res.body.model.note).toMatch(/non exposées/);
    expect(res.body.model.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
    expect(mock.calls).toHaveLength(1); // un seul GET /models tenté, puis repli standard
  });

  it("identifiant de modèle encodé avec `/` (route wildcard)", async () => {
    await seedOllama();
    mock = installMockFetch(() => jsonResponse({ capabilities: ["completion"], model_info: {} }));
    const res = await admin(env.app).get("/api/providers/ollama/models/vendor%2Fmodel-x");
    expect(res.status).toBe(200);
    expect(res.body.model.model).toBe("vendor/model-x");
    const sent = JSON.parse(mock.calls[0].init.body ?? "{}") as { model?: string };
    expect(sent.model).toBe("vendor/model-x");
  });
});

describe("compteur de modèles exposé", () => {
  it("fournisseur avec 3 modèles → modelCount: 3 (aucun identifiant dans la réponse)", async () => {
    await seedOpenAi();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: 'gpt-x' }, { id: 'gpt-y' }, { id: 'gpt-z' }] }));
    await admin(env.app).get("/api/providers/openai/models");
    mock?.restore();
    mock = null;

    const res = await admin(env.app).get("/api/providers");
    expect(res.status).toBe(200);
    expect(res.body.providers[0].modelCount).toBe(3);
    expect(JSON.stringify(res.body)).not.toContain("gpt-x");
  });

  it("fournisseur sans modèle connu → modelCount: 0", async () => {
    await seedOpenAi();
    const res = await admin(env.app).get("/api/providers");
    expect(res.status).toBe(200);
    expect(res.body.providers[0].modelCount).toBe(0);
  });
});
