/**
 * Sélecteur de modèle — fonctions PURES de `public/model-picker.js` (aucun DOM,
 * aucun réseau, aucun navigateur) : normalisation de la recherche, filtrage par
 * capacité, tri/groupement par famille, formatage des badges et RÈGLE DE
 * PRÉSERVATION du pré-remplissage.
 *
 * Le composant DOM lui-même est vérifié statiquement par
 * `tests/ui-model-picker.test.ts` (aucun harnais DOM dans ce dépôt).
 */
import { describe, it, expect } from "vitest";
import {
  filterModels,
  formatTokens,
  groupModels,
  hasPrefill,
  highlightRanges,
  matchesModelCapabilities,
  matchesModelQuery,
  modelCapabilities,
  modelFamily,
  modelId,
  modelLabel,
  normalizeModelText,
  planPrefill,
  readRecentIds,
  RECENTS_LIMIT,
  recentsStorageKey,
  rememberRecentId,
  shortTokens,
  sortModels,
} from "../public/model-picker.js";

/**
 * Jeu de modèles calqué sur la forme réelle de `GET /api/providers/:id/models`
 * (métadonnées présentes ou absentes, selon ce que le fournisseur expose).
 */
function sampleModels() {
  return [
    {
      id: "claude-opus-5-5[1m]",
      label: "Claude Opus 5.5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: { vision: true, tools: true, thinking: true },
    },
    {
      id: "claude-opus-5[1m]",
      label: "Claude Opus 5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: { vision: true, tools: true, thinking: true },
    },
    {
      id: "databricks-gpt-6-1-terra",
      label: "GPT 6.1 Terra",
      contextWindow: 1_050_000,
      maxOutputTokens: 128_000,
      capabilities: { vision: true, tools: true, thinking: true },
    },
    {
      id: "databricks-gemini-4-neon",
      label: "Gemini 4 Neon",
      contextWindow: 1_000_000,
      maxOutputTokens: 65_000,
      capabilities: { vision: false, tools: true, thinking: false },
    },
    { id: "sans-metadonnees" },
  ];
}

const ids = (models) => models.map((m) => m.id);

// ── Normalisation / recherche ─────────────────────────────────────────────

describe("normalisation de la recherche", () => {
  it("ignore la casse ET les séparateurs (- _ . espaces)", () => {
    expect(normalizeModelText("GPT-6.1_Terra")).toBe("gpt61terra");
    expect(normalizeModelText("Claude Opus 5.5")).toBe("claudeopus55");
    expect(normalizeModelText(null)).toBe("");
  });

  it("`gpt61` trouve `gpt-6-1` (séparateurs ignorés)", () => {
    expect(normalizeModelText("gpt61")).toBe(normalizeModelText("gpt-6-1"));
    const found = filterModels(sampleModels(), { query: "gpt61" });
    expect(ids(found)).toEqual(["databricks-gpt-6-1-terra"]);
  });

  it("`OPUS` (majuscules) → 2 résultats — sur l'ID **et** sur le LIBELLÉ", () => {
    const found = filterModels(sampleModels(), { query: "OPUS" });
    expect(found).toHaveLength(2);
    expect(ids(found)).toEqual(["claude-opus-5-5[1m]", "claude-opus-5[1m]"]);
  });

  it("le LIBELLÉ seul suffit (`terra` ne figure que dans le libellé/id)", () => {
    const models = [{ id: "azr-x", label: "Azure Terra" }];
    expect(matchesModelQuery(models[0], "azure")).toBe(true);
    expect(matchesModelQuery(models[0], "terra")).toBe(true);
    expect(filterModels(models, { query: "terra" })).toHaveLength(1);
  });

  it("`zzz` → 0 résultat", () => {
    expect(filterModels(sampleModels(), { query: "zzz" })).toEqual([]);
  });

  it("recherche vide → tout, et les entrées sans identifiant sont écartées", () => {
    expect(filterModels(sampleModels(), { query: "   " })).toHaveLength(5);
    expect(filterModels([{ id: "" }, { label: "orphelin" }, { id: "ok" }], {})).toEqual([{ id: "ok" }]);
  });
});

// ── Capacités ─────────────────────────────────────────────────────────────

describe("capacités des modèles", () => {
  it("filtre Vision : ne garde que les modèles qui voient les images", () => {
    const found = filterModels(sampleModels(), { caps: new Set(["vision"]) });
    expect(ids(found)).toEqual(["claude-opus-5-5[1m]", "claude-opus-5[1m]", "databricks-gpt-6-1-terra"]);
  });

  it("les filtres se CUMULENT (vision + réflexion)", () => {
    const found = filterModels(sampleModels(), { caps: ["vision", "thinking"] });
    expect(ids(found)).toEqual(["claude-opus-5-5[1m]", "claude-opus-5[1m]", "databricks-gpt-6-1-terra"]);
  });

  it("un modèle qui ne déclare RIEN est OUTILLÉ par défaut (jamais false)", () => {
    const caps = modelCapabilities({ id: "muet" });
    expect(caps).toEqual({ vision: false, tools: true, thinking: false });
    expect(matchesModelCapabilities({ id: "muet" }, ["tools"])).toBe(true);
  });

  it("`tools: false` déclaré est respecté", () => {
    expect(modelCapabilities({ id: "x", capabilities: { tools: false } }).tools).toBe(false);
    expect(matchesModelCapabilities({ id: "x", capabilities: { tools: false } }, ["tools"])).toBe(false);
  });
});

// ── Tri et groupement ─────────────────────────────────────────────────────

describe("tri et groupement", () => {
  it("tri Contexte ↓ : le plus grand contexte d'abord, puis par libellé", () => {
    const sorted = sortModels(sampleModels(), "ctx");
    expect(sorted[0].id).toBe("databricks-gpt-6-1-terra"); // 1 050 000
    // Les deux Claude Opus (1 000 000) passent avant Gemini/Neon et le muet.
    expect(ids(sorted).slice(1, 3).sort()).toEqual(["claude-opus-5-5[1m]", "claude-opus-5[1m]"]);
    expect(sorted[sorted.length - 1].id).toBe("sans-metadonnees"); // 0 contexte
  });

  it("tri Nom A→Z : ordre alphabétique des libellés", () => {
    const sorted = sortModels(sampleModels(), "name");
    expect(sorted.map((m) => modelLabel(m))).toEqual([
      "Claude Opus 5",
      "Claude Opus 5.5",
      "Gemini 4 Neon",
      "GPT 6.1 Terra",
      "sans-metadonnees",
    ]);
  });

  it("tri Famille : un groupe PAR famille, en-têtes alphabétiques", () => {
    const groups = groupModels(sampleModels(), "family");
    expect(groups.map((g) => g.label)).toEqual(["Claude", "Gemini", "GPT", "Sans"]);
    expect(groups.map((g) => g.items.length)).toEqual([2, 1, 1, 1]);
    // Aucun modèle perdu au passage.
    expect(groups.flatMap((g) => g.items)).toHaveLength(5);
  });

  it("famille déduite de l'identifiant (préfixes de fournisseur ignorés)", () => {
    expect(modelFamily({ id: "databricks-gpt-5-4-mini" })).toBe("GPT");
    expect(modelFamily({ id: "azr-gpt-6-luna" })).toBe("GPT");
    expect(modelFamily({ id: "tnc-kimi-k3" })).toBe("Kimi");
    expect(modelFamily({ id: "claude-opus-5[1m]" })).toBe("Claude");
    expect(modelFamily({ id: "meta-llama-3-3-70b" })).toBe("Llama");
    // Un champ `family` fourni PRIME.
    expect(modelFamily({ id: "x", family: "Maison" })).toBe("Maison");
    expect(modelFamily({ id: "mistral-large" })).toBe("Mistral");
    expect(modelFamily({ id: "zorg-1" })).toBe("Zorg"); // inconnu → capitalisé
    expect(modelFamily(null)).toBe("Autres");
  });

  it("hors tri Famille : UN seul groupe, sans en-tête", () => {
    const groups = groupModels(sampleModels(), "ctx");
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("");
  });

  it("les RÉCENTS forment le premier groupe et ne sont jamais dupliqués", () => {
    const models = sampleModels();
    const pinned = [models[1]];
    const groups = groupModels(models, "ctx", pinned);
    expect(groups[0].label).toBe("Récents");
    expect(ids(groups[0].items)).toEqual(["claude-opus-5[1m]"]);
    expect(groups.flatMap((g) => g.items)).toHaveLength(5);
    expect(ids(groups.slice(1).flatMap((g) => g.items))).not.toContain("claude-opus-5[1m]");
  });
});

// ── Formatage ─────────────────────────────────────────────────────────────

describe("formatage des badges", () => {
  it("contexte : 1M / 1,05M / 128k / 4,1k", () => {
    expect(shortTokens(1_000_000)).toBe("1M");
    expect(shortTokens(1_050_000)).toBe("1,05M");
    expect(shortTokens(128_000)).toBe("128k");
    expect(shortTokens(4096)).toBe("4,1k");
    expect(shortTokens(512)).toBe("512");
    expect(shortTokens(undefined)).toBe("—");
    expect(shortTokens(0)).toBe("—");
  });

  it("valeur longue : séparateur de milliers français, et « non exposé »", () => {
    expect(formatTokens(128_000)).toBe("128\u202f000 tokens");
    expect(formatTokens(undefined)).toBe("non exposé");
  });
});

// ── Surlignage (construit en NŒUDS DOM côté composant) ────────────────────

describe("surlignage des correspondances", () => {
  it("retrouve la position RÉELLE malgré les séparateurs", () => {
    expect(highlightRanges("gpt-6-1", "gpt61")).toEqual([[0, 7]]);
    expect(highlightRanges("Claude Opus 5.5", "opus")).toEqual([[7, 11]]);
  });

  it("plusieurs occurrences, non chevauchantes", () => {
    const ranges = highlightRanges("gpt-gpt", "gpt");
    expect(ranges).toEqual([
      [0, 3],
      [4, 7],
    ]);
  });

  it("aucune recherche → aucun intervalle", () => {
    expect(highlightRanges("gpt-6-1", "")).toEqual([]);
    expect(highlightRanges("gpt-6-1", "zzz")).toEqual([]);
    expect(highlightRanges(null, "x")).toEqual([]);
  });
});

// ── Règle de préservation du pré-remplissage ──────────────────────────────

describe("pré-remplissage — règle de préservation", () => {
  const model = {
    id: "m",
    label: "M",
    contextWindow: 200_000,
    maxOutputTokens: 8192,
    capabilities: { vision: true, tools: true, thinking: false },
  };

  it("aucun champ touché → tout est proposé", () => {
    const plan = planPrefill(model, {});
    expect(plan).toEqual({ contextWindow: 200_000, maxOutputTokens: 8192, vision: true });
    expect(hasPrefill(plan)).toBe(true);
  });

  it("un champ TOUCHÉ par l'utilisateur n'est jamais écrasé", () => {
    const plan = planPrefill(model, { context: true, maxOut: false, vision: true });
    expect(plan.contextWindow).toBeUndefined();
    expect(plan.vision).toBeUndefined();
    expect(plan.maxOutputTokens).toBe(8192);
  });

  it("tous les champs touchés → rien à écrire", () => {
    const plan = planPrefill(model, { context: true, maxOut: true, vision: true });
    expect(hasPrefill(plan)).toBe(false);
    expect(plan).toEqual({});
  });

  it("un champ non exposé par le fournisseur n'est jamais inventé", () => {
    const plan = planPrefill({ id: "muet" }, {});
    expect(plan).toEqual({});
    expect(hasPrefill(plan)).toBe(false);
    // La vision n'est proposée que si le fournisseur la DÉCLARE (booléen).
    expect(planPrefill({ id: "x", capabilities: { tools: true } }, {}).vision).toBeUndefined();
  });

  it("modèle absent → aucun champ (jamais d'exception)", () => {
    expect(planPrefill(null, {})).toEqual({});
    expect(hasPrefill(null)).toBe(false);
  });
});

// ── Récents (localStorage, borné, tolérant) ───────────────────────────────

describe("récents — localStorage tolérant", () => {
  function fakeStorage(initial = {}) {
    const data = { ...initial };
    return {
      data,
      getItem: (key) => (key in data ? data[key] : null),
      setItem: (key, value) => {
        data[key] = String(value);
      },
    };
  }

  it("clé par fournisseur", () => {
    expect(recentsStorageKey("aigateway")).toBe("switchy.recent-models.aigateway");
    expect(recentsStorageKey("")).toBe("switchy.recent-models.default");
  });

  it("mémorise en tête, dédoublonne et borne à 5", () => {
    const storage = fakeStorage();
    for (const id of ["a", "b", "c", "d", "e", "f"]) rememberRecentId(storage, "p", id);
    expect(readRecentIds(storage, "p")).toEqual(["f", "e", "d", "c", "b"]);
    rememberRecentId(storage, "p", "d");
    expect(readRecentIds(storage, "p")).toEqual(["d", "f", "e", "c", "b"]);
    expect(readRecentIds(storage, "p")).toHaveLength(RECENTS_LIMIT);
  });

  it("stockage absent, illisible ou en erreur → liste vide (jamais d'exception)", () => {
    expect(readRecentIds(null, "p")).toEqual([]);
    expect(readRecentIds(fakeStorage({ "switchy.recent-models.p": "pas du json" }), "p")).toEqual([]);
    expect(readRecentIds(fakeStorage({ "switchy.recent-models.p": '{"a":1}' }), "p")).toEqual([]);
    expect(readRecentIds(fakeStorage({ "switchy.recent-models.p": '["a", 2, "", "b"]' }), "p")).toEqual(["a", "b"]);
    const broken = {
      getItem: () => {
        throw new Error("mode privé");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readRecentIds(broken, "p")).toEqual([]);
    expect(() => rememberRecentId(broken, "p", "x")).not.toThrow();
  });

  it("un identifiant vide n'écrit rien", () => {
    const storage = fakeStorage();
    rememberRecentId(storage, "p", "   ");
    expect(readRecentIds(storage, "p")).toEqual([]);
  });
});

// ── Divers ────────────────────────────────────────────────────────────────

describe("identité d'un modèle", () => {
  it("label absent → repli sur l'identifiant", () => {
    expect(modelLabel({ id: "gpt-x" })).toBe("gpt-x");
    expect(modelLabel({ id: "gpt-x", label: "  " })).toBe("gpt-x");
    expect(modelId({ id: "gpt-x" })).toBe("gpt-x");
    expect(modelId(null)).toBe("");
    expect(modelLabel(null)).toBe("");
  });
});
