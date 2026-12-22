/**
 * Niveaux de réflexion publiés PAR MODÈLE par **llama-swap** (`GET /v1/models`)
 * + fin du faux « détecté ».
 *
 * Le JSON de référence est celui fourni par l'utilisateur (capture réelle) :
 *   - `muse-glimmer` expose ses efforts dans TROIS formes différentes
 *     (`reasoning.supported_efforts`, `reasoning_options[type=effort].values`,
 *     `capabilities.effort.{low,medium,high,xhigh}.supported = true`) — et le
 *     booléen `capabilities.effort.supported` n'est PAS une liste ;
 *   - les trois autres modèles n'exposent AUCUN niveau (mais exposent parfois
 *     `context_window` / `capabilities`) ⇒ ni « détecté », ni mémorisé.
 *
 * AUCUN appel réseau : `fetch` est mocké.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  parseCapabilitiesEffortLevels,
  parseEffortLevels,
  parseOpenAiModelEntry,
  parseReasoningLevels,
  parseReasoningOptions,
  resetModelCatalogCache,
} from "../src/llm/model-catalog.js";
import { detectedReasoningLevels, resetDetectedReasoningLevels } from "../src/llm/detected-levels.js";
import { getProvider, type ReasoningLevel } from "../src/catalog-store.js";
import { admin, makeTestEnv, installMockFetch, seedProvider, jsonResponse, type TestEnv } from "./helpers.js";

/** Les efforts de `muse-glimmer`, dans l'ordre publié par llama-swap. */
const MUSE: ReasoningLevel[] = ["low", "medium", "high", "xhigh"];

/** Entrée réelle de `muse-glimmer` (JSON fourni par l'utilisateur, intégral). */
const MUSE_ENTRY = {
  id: "muse-glimmer",
  name: "Muse Glimmer 1.5 30B (llama.cpp, DFlash, vision) — 128K",
  architecture: {
    input_modalities: ["text", "image", "video"],
    modality: "text+image+video->text",
    output_modalities: ["text"],
  },
  capabilities: {
    effort: {
      high: { supported: true },
      low: { supported: true },
      max: { supported: false },
      medium: { supported: true },
      supported: true,
      xhigh: { supported: true },
    },
    function_calling: true,
    thinking: {
      supported: true,
      types: {
        adaptive: { supported: false },
        between_tools: { supported: false },
        disabled: { supported: true },
        enabled: { supported: true },
      },
    },
    vision: true,
  },
  supported_parameters: ["tools", "tool_choice", "reasoning", "reasoning_effort"],
  context_length: 131072,
  context_window: 131072,
  reasoning: { mandatory: false, supported_efforts: ["low", "medium", "high", "xhigh"] },
  reasoning_options: [{ type: "effort", values: ["low", "medium", "high", "xhigh"] }],
  tags: ["reasoning"],
  meta: {
    llamaswap: { reasoning: { efforts: ["low", "medium", "high", "xhigh"], supported: true }, type: "model", upstream: "llama-server" },
    n_ctx: 131072,
  },
  status: { value: "loaded" },
};

/** Les trois autres modèles de la même réponse : AUCUN bloc `reasoning`. */
const SANS_NIVEAUX = [
  { id: "nemochonk-ultra", context_window: 32768, capabilities: { vision: true } },
  { id: "sc117-abliterated-iq4xs", context_length: 65536 },
  { id: "swift-qwen4-35b-a3b", context_window: 131072, capabilities: { function_calling: true } },
];

function llamaSwapPayload(): Record<string, unknown> {
  return { data: [MUSE_ENTRY, ...SANS_NIVEAUX], object: "list" };
}

let env: TestEnv;
let mock: ReturnType<typeof installMockFetch> | null = null;

beforeEach(() => {
  env = makeTestEnv();
  mock = null;
  resetModelCatalogCache();
});

afterEach(() => {
  mock?.restore();
  mock = null;
  resetDetectedReasoningLevels();
  env.cleanup();
});

async function seedLlamaSwap(): Promise<void> {
  await seedProvider(env.app, {
    id: "swap",
    label: "Llama Swap",
    type: "openai-compatible",
    baseUrl: "https://swap.example/v1",
  });
}

/** Le détail d'un modèle tel que le voit l'interface (route wildcard). */
async function detail(model: string, refresh = false): Promise<Record<string, unknown>> {
  const res = await admin(env.app).get(
    `/api/providers/swap/models/${encodeURIComponent(model)}${refresh ? "?refresh=1" : ""}`,
  );
  expect(res.status).toBe(200);
  return (res.body as { model: Record<string, unknown> }).model;
}

// ── ① Les quatre formes du parser ──

describe("① lecture des niveaux de llama-swap (par modèle)", () => {
  it("`reasoning.supported_efforts` — la forme de muse-glimmer", () => {
    expect(parseReasoningLevels(MUSE_ENTRY.reasoning)).toEqual(MUSE);
    // Minuscules + doublons retirés, valeurs inconnues ignorées.
    expect(parseReasoningLevels({ supported_efforts: ["HIGH", "low", "high", "turbo"] })).toEqual(["high", "low"]);
    expect(parseReasoningLevels({ mandatory: false })).toBeNull();
    expect(parseReasoningLevels(undefined)).toBeNull();
  });

  it("`reasoning_options` — seule l'entrée `type: \"effort\"` porte les niveaux", () => {
    expect(parseReasoningOptions(MUSE_ENTRY.reasoning_options)).toEqual(MUSE);
    expect(
      parseReasoningOptions([
        { type: "budget_tokens", values: ["1024"] },
        { type: "effort", values: ["low", "high"] },
      ]),
    ).toEqual(["low", "high"]);
    // Aucune entrée `effort` ⇒ rien (jamais les valeurs d'une autre option).
    expect(parseReasoningOptions([{ type: "budget_tokens", values: ["low"] }])).toBeNull();
    expect(parseReasoningOptions("effort")).toBeNull();
  });

  it("`capabilities.effort` — clés `{ supported: true }`, le booléen `supported` est IGNORÉ", () => {
    // `max: { supported: false }` est exclu ; `supported: true` (booléen) n'est
    // pas un niveau ; l'ordre est celui de `REASONING_LEVEL_ORDER`.
    expect(parseCapabilitiesEffortLevels(MUSE_ENTRY.capabilities)).toEqual(MUSE);
    expect(parseCapabilitiesEffortLevels({ effort: { supported: true } })).toBeNull();
    expect(parseCapabilitiesEffortLevels({ effort: { low: { supported: true }, max: { supported: false } } })).toEqual([
      "low",
    ]);
    expect(parseCapabilitiesEffortLevels({ vision: true })).toBeNull();
  });

  it("`effort` (forme historique DeepSeek) : inchangée", () => {
    expect(parseEffortLevels({ supported_levels: ["low", "medium", "high"] })).toEqual(["low", "medium", "high"]);
    expect(parseEffortLevels({ levels: ["high"] })).toEqual(["high"]);
    expect(parseEffortLevels({ supported: true })).toBeNull();
  });

  it("entrée complète de muse-glimmer ⇒ liste exacte, SANS `off` inventé", () => {
    const parsed = parseOpenAiModelEntry(MUSE_ENTRY);
    expect(parsed).not.toBeNull();
    expect(parsed!.reasoningLevels).toEqual(MUSE);
    expect(parsed!.reasoningLevels).not.toContain("off");
    expect(parsed!.contextWindow).toBe(131072);
    expect(parsed!.capabilities).toMatchObject({ vision: true, thinking: true });
  });

  it("entrée sans bloc `reasoning` ni `capabilities.effort` ⇒ AUCUN niveau", () => {
    for (const entry of SANS_NIVEAUX) {
      const parsed = parseOpenAiModelEntry(entry);
      expect(parsed).not.toBeNull();
      expect(parsed!.reasoningLevels).toBeUndefined();
    }
  });
});

// ── ① + ② de bout en bout (route de détail + mémoire) ──

describe("① + ② la route de détail lit les niveaux de llama-swap par modèle", () => {
  it("muse-glimmer : niveaux réels, `reasoningDetected: true`, aucune note « non exposé »", async () => {
    await seedLlamaSwap();
    mock = installMockFetch(() => jsonResponse(llamaSwapPayload()));

    const info = await detail("muse-glimmer");
    expect(info.reasoningLevels).toEqual(MUSE);
    expect(info.reasoningDetected).toBe(true);
    expect(info.detected).toBe(true);
    expect(info).not.toHaveProperty("note");
    // ⚠️ « désactivée » ne doit pas être proposée : llama-swap ne l'annonce pas.
    expect(info.reasoningLevels).not.toContain("off");
  });

  it("les 3 autres modèles : PAS de niveaux détectés, note explicite, liste standard", async () => {
    await seedLlamaSwap();
    mock = installMockFetch(() => jsonResponse(llamaSwapPayload()));

    for (const entry of SANS_NIVEAUX) {
      const info = await detail(entry.id);
      expect(info.reasoningDetected).toBe(false);
      expect(info.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
      expect(String(info.note)).toMatch(/non exposée?s/);
      // La mémoire d'apprentissage reste vierge pour ces modèles.
      expect(detectedReasoningLevels(getProvider("swap")!, entry.id)).toBeNull();
    }
  });

  it("② un modèle qui n'expose QUE `context_window` n'est PAS « détecté » pour autant", async () => {
    await seedLlamaSwap();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "muet", context_window: 8192 }] }));

    const info = await detail("muet");
    // Le contexte est bien détecté (capacités), mais PAS les niveaux.
    expect(info.detected).toBe(true);
    expect(info.reasoningDetected).toBe(false);
    expect(info.reasoningLevels).toEqual(["off", "low", "medium", "high"]);
    // ⚠️ Le bug : la note disparaissait (`detected` vrai) et la liste standard
    // était mémorisée comme « apprise ».
    expect(String(info.note)).toMatch(/non exposée?s/);
    expect(detectedReasoningLevels(getProvider("swap")!, "muet")).toBeNull();
  });

  it("② la liste standard n'est JAMAIS mémorisée (aucune entrée apprise après lecture)", async () => {
    await seedLlamaSwap();
    mock = installMockFetch(() => jsonResponse(llamaSwapPayload()));
    // Les 3 modèles muets ET le modèle à niveaux (lui, légitimement).
    await detail("nemochonk-ultra");
    await detail("swift-qwen4-35b-a3b");
    await detail("muse-glimmer");

    const provider = getProvider("swap")!;
    expect(detectedReasoningLevels(provider, "nemochonk-ultra")).toBeNull();
    expect(detectedReasoningLevels(provider, "sc117-abliterated-iq4xs")).toBeNull();
    expect(detectedReasoningLevels(provider, "swift-qwen4-35b-a3b")).toBeNull();
    expect(detectedReasoningLevels(provider, "muse-glimmer")).toEqual(MUSE);
  });

  it("la LISTE des modèles expose les niveaux du seul modèle qui en publie", async () => {
    await seedLlamaSwap();
    mock = installMockFetch(() => jsonResponse(llamaSwapPayload()));

    const res = await admin(env.app).get("/api/providers/swap/models");
    expect(res.status).toBe(200);
    const models = res.body.models as Array<{ id: string; reasoningLevels?: string[] }>;
    expect(models.find((m) => m.id === "muse-glimmer")!.reasoningLevels).toEqual(MUSE);
    for (const entry of SANS_NIVEAUX) {
      expect(models.find((m) => m.id === entry.id)!.reasoningLevels).toBeUndefined();
    }
  });
});
