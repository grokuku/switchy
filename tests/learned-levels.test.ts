/**
 * Niveaux de réflexion APPRIS — durabilité (fichier) et application à la LISTE
 * des modèles (`GET /api/providers/:id/models`), pas seulement au détail.
 *
 * AUCUN appel réseau : `fetch` est mocké.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, readFileSync, statSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import {
  detectedReasoningLevels,
  loadLearnedReasoningLevels,
  rememberDetectedReasoningLevels,
  resetDetectedReasoningLevels,
} from "../src/llm/detected-levels.js";
import { listProviderModels } from "../src/llm/model-catalog.js";
import { getProvider, type ProviderRecord, type ReasoningLevel } from "../src/catalog-store.js";
import {
  admin,
  api,
  jsonResponse,
  installMockFetch,
  makeTestEnv,
  seedProvider,
  seedService,
  type TestEnv,
} from "./helpers.js";

const APPRIS: ReasoningLevel[] = ["low", "medium", "high", "xhigh"];
const FILE_NAME = "learned-reasoning-levels.json";

/** Le 400 de référence : il LISTE les valeurs réellement supportées. */
const REFUS_400 =
  "Unsupported value: 'reasoning_effort' does not support 'none' with this model. " +
  "Supported values are: 'low', 'medium', 'high', and 'xhigh'.";

let env: TestEnv;
let mock: ReturnType<typeof installMockFetch> | null = null;

beforeEach(() => {
  env = makeTestEnv();
  mock = null;
});
afterEach(() => {
  mock?.restore();
  mock = null;
  resetDetectedReasoningLevels();
});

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

const levelsFile = (): string => join(env.dir, FILE_NAME);

/** Neutralise le journal d'erreur attendu des cas « fichier corrompu/écriture impossible ». */
function muteConsoleError(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(console, "error").mockImplementation(() => undefined);
}

// ── ① Durabilité ──

describe("① les niveaux appris sont PERSISTÉS (et rechargés au démarrage)", () => {
  it("écrit `<data dir>/learned-reasoning-levels.json` (JSON versionné, sans la clé d'API)", () => {
    rememberDetectedReasoningLevels(provider({ apiKey: "sk-secret-abcdef" }), "m", APPRIS);

    expect(existsSync(levelsFile())).toBe(true);
    const raw = readFileSync(levelsFile(), "utf-8");
    const parsed = JSON.parse(raw) as {
      version: number;
      entries: Record<string, { levels: string[]; expiresAt: number }>;
    };
    expect(parsed.version).toBe(1);

    const keys = Object.keys(parsed.entries);
    expect(keys).toHaveLength(1);
    // Clé d'entrée = provider.id | model | baseUrl | nativeUrl | empreinte de clé.
    const parts = keys[0].split("|");
    expect(parts.slice(0, 4)).toEqual(["p", "m", "https://p.example/v1", ""]);
    expect(parts[4]).toMatch(/^[0-9a-f]{8}$/);
    // ⚠️ JAMAIS la clé en clair dans le fichier.
    expect(raw).not.toContain("sk-secret-abcdef");
    expect(parsed.entries[keys[0]].levels).toEqual(APPRIS);
    // TTL long (30 jours), pas 10 minutes.
    expect(parsed.entries[keys[0]].expiresAt).toBeGreaterThan(Date.now() + 29 * 24 * 3600_000);
  });

  it("une liste apprise SURVIT à un redémarrage simulé (mémoire vidée puis relue du disque)", () => {
    const p = provider({ id: "survit" });
    rememberDetectedReasoningLevels(p, "m", APPRIS);
    expect(detectedReasoningLevels(p, "m")).toEqual(APPRIS);

    // ── « redémarrage » : la mémoire de processus est perdue ──
    resetDetectedReasoningLevels();
    // La première lecture relit le fichier (comportement d'un démarrage)…
    expect(detectedReasoningLevels(p, "m")).toEqual(APPRIS);

    // …et le chargement de démarrage (`index.ts`) la repeuple explicitement.
    resetDetectedReasoningLevels();
    expect(loadLearnedReasoningLevels()).toBe(1);
    expect(detectedReasoningLevels(p, "m")).toEqual(APPRIS);
  });

  it("la clé d'entrée CHANGE avec le baseUrl, le nativeUrl ou la clé (entrée invalidée, comportement conservé)", () => {
    const base = provider({ id: "rot", apiKey: "cle-1" });
    rememberDetectedReasoningLevels(base, "m", APPRIS);
    expect(detectedReasoningLevels(base, "m")).toEqual(APPRIS);

    // Rotation de clé ⇒ autre empreinte ⇒ plus rien de connu.
    expect(detectedReasoningLevels({ ...base, apiKey: "cle-2" }, "m")).toBeNull();
    // Changement de baseUrl ⇒ autre clé d'entrée.
    expect(detectedReasoningLevels({ ...base, baseUrl: "https://autre.example/v1" }, "m")).toBeNull();
    // Changement de nativeUrl ⇒ idem.
    expect(detectedReasoningLevels({ ...base, nativeUrl: "https://p.example" }, "m")).toBeNull();
    // Changement de modèle ⇒ idem.
    expect(detectedReasoningLevels(base, "autre-modele")).toBeNull();

    // Une entrée apprise pour une AUTRE config s'AJOUTE (aucune n'écrase l'autre).
    rememberDetectedReasoningLevels({ ...base, apiKey: "cle-2" }, "m", ["low", "high"]);
    resetDetectedReasoningLevels();
    expect(loadLearnedReasoningLevels()).toBe(2);
    expect(detectedReasoningLevels({ ...base, apiKey: "cle-2" }, "m")).toEqual(["low", "high"]);
    expect(detectedReasoningLevels(base, "m")).toEqual(APPRIS);
  });

  it("fichier CORROMPU ⇒ aucune erreur, liste ignorée, et une écriture suivante le répare", () => {
    const spy = muteConsoleError();
    try {
      mkdirSync(env.dir, { recursive: true });
      writeFileSync(levelsFile(), "{ ceci n'est pas du JSON", "utf-8");
      resetDetectedReasoningLevels();

      const p = provider({ id: "corrompu" });
      expect(() => detectedReasoningLevels(p, "m")).not.toThrow();
      expect(detectedReasoningLevels(p, "m")).toBeNull();

      // JSON valide mais structure inattendue ⇒ ignorée aussi.
      writeFileSync(levelsFile(), JSON.stringify({ version: 1, entries: ["pas", "un", "objet"] }), "utf-8");
      resetDetectedReasoningLevels();
      expect(detectedReasoningLevels(p, "m")).toBeNull();

      // Niveaux invalides dans le fichier ⇒ filtrés (jamais « réparés » en un
      // niveau que le fournisseur n'a pas annoncé).
      writeFileSync(
        levelsFile(),
        JSON.stringify({
          version: 1,
          entries: {
            "p|x|https://p.example/v1||nokey": {
              levels: ["low", "bidon", "none", "high"],
              expiresAt: Date.now() + 60_000,
            },
          },
        }),
        "utf-8",
      );
      resetDetectedReasoningLevels();
      expect(detectedReasoningLevels(provider({ id: "p" }), "x")).toEqual(["low", "high"]);

      // Une écriture postérieure réécrit un fichier sain.
      rememberDetectedReasoningLevels(provider({ id: "p" }), "x", APPRIS);
      resetDetectedReasoningLevels();
      expect(detectedReasoningLevels(provider({ id: "p" }), "x")).toEqual(APPRIS);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("entrée EXPIRÉE dans le fichier ⇒ ignorée au chargement", () => {
    mkdirSync(env.dir, { recursive: true });
    writeFileSync(
      levelsFile(),
      JSON.stringify({
        version: 1,
        entries: { "p|m|https://p.example/v1||nokey": { levels: APPRIS, expiresAt: Date.now() - 1 } },
      }),
      "utf-8",
    );
    resetDetectedReasoningLevels();
    expect(loadLearnedReasoningLevels()).toBe(0);
    expect(detectedReasoningLevels(provider(), "m")).toBeNull();
  });

  it("écriture ATOMIQUE : aucun fichier temporaire résiduel, permissions 0600", () => {
    rememberDetectedReasoningLevels(provider(), "m", APPRIS);
    expect(existsSync(`${levelsFile()}.tmp`)).toBe(false);
    expect(statSync(levelsFile()).mode & 0o777).toBe(0o600);
    // Le fichier écrit est du JSON valide (renommage d'un fichier complet).
    expect(() => JSON.parse(readFileSync(levelsFile(), "utf-8"))).not.toThrow();
  });

  it("écriture IMPOSSIBLE (chemin cassé) ⇒ aucune exception, la mémoire de processus reste utilisable", () => {
    const spy = muteConsoleError();
    try {
      // Le « répertoire » parent du fichier est en réalité un FICHIER : mkdir échoue.
      const blocker = join(env.dir, "blocker");
      writeFileSync(blocker, "x", "utf-8");
      process.env.SWITCHY_LEARNED_LEVELS_FILE = join(blocker, FILE_NAME);
      resetDetectedReasoningLevels();

      const p = provider({ id: "echec" });
      expect(() => rememberDetectedReasoningLevels(p, "m", APPRIS)).not.toThrow();
      // La liste reste servie depuis la mémoire (seule la durabilité est perdue).
      expect(detectedReasoningLevels(p, "m")).toEqual(APPRIS);
      expect(() => detectedReasoningLevels(p, "autre")).not.toThrow();
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("un 400 du relais alimente le fichier (bout en bout)", async () => {
    await seedProvider(env.app, {
      id: "learn",
      label: "Learn",
      type: "openai-compatible",
      baseUrl: "https://learn.example/v1",
    });
    await seedService(env.app, {
      name: "chat",
      description: "",
      principal: { providerId: "learn", model: "m-appris", reasoning: "off" },
      fallbacks: [],
      contextWindow: 8000,
      maxOutputTokens: 1000,
      vision: false,
      enabled: true,
    });
    let calls = 0;
    mock = installMockFetch(() => {
      calls += 1;
      return calls === 1 ? jsonResponse({ error: { message: REFUS_400 } }, { status: 400 }) : jsonResponse({ choices: [] });
    });

    const res = await api(env.app).post("/api/llm/chat").send({ messages: [] });
    expect(res.status).toBe(200);

    // Le fichier porte l'entrée : elle survit à un redémarrage.
    expect(existsSync(levelsFile())).toBe(true);
    resetDetectedReasoningLevels();
    expect(detectedReasoningLevels(getProvider("learn")!, "m-appris")).toEqual(APPRIS);
  });
});

// ── ② La LISTE des modèles reçoit la même surcharge ──

/** Fournisseur + service « version passerelle muette » (aucun niveau déclaré). */
async function seedMuet(model = "m-muet"): Promise<void> {
  await seedProvider(env.app, {
    id: "muet",
    label: "Muet",
    type: "openai-compatible",
    baseUrl: "https://muet.example/v1",
  });
  await seedService(env.app, {
    name: "chat",
    description: "",
    principal: { providerId: "muet", model, reasoning: "off" },
    fallbacks: [],
    contextWindow: 8000,
    maxOutputTokens: 1000,
    vision: false,
    enabled: true,
  });
}

/** La LISTE telle que l'interface la consomme (`GET /api/providers/:id/models`). */
async function liste(providerId: string, refresh = false): Promise<Array<Record<string, unknown>>> {
  const res = await admin(env.app).get(`/api/providers/${providerId}/models${refresh ? "?refresh=1" : ""}`);
  expect(res.status).toBe(200);
  return (res.body as { models: Array<Record<string, unknown>> }).models;
}

describe("② la LISTE des modèles porte les niveaux appris (cache compris)", () => {
  it("après un 400, la LISTE renvoie les niveaux appris — MÊME si elle était en cache", async () => {
    await seedMuet();
    mock = installMockFetch((url) =>
      url.endsWith("/models") ? jsonResponse({ data: [{ id: "m-muet" }] }) : jsonResponse({ choices: [] }),
    );

    // 1) liste AVANT apprentissage : le fournisseur ne déclare rien ⇒ pas de
    //    `reasoningLevels` (et la liste reste EN CACHE 30 s).
    const avant = await liste("muet");
    expect(avant[0]).not.toHaveProperty("reasoningLevels");

    // 2) un 400 liste les valeurs supportées ⇒ liste apprise.
    mock.restore();
    let calls = 0;
    mock = installMockFetch(() => {
      calls += 1;
      return calls === 1 ? jsonResponse({ error: { message: REFUS_400 } }, { status: 400 }) : jsonResponse({ choices: [] });
    });
    await api(env.app).post("/api/llm/chat").send({ messages: [] });
    mock.restore();

    // 3) liste redemandée SANS `refresh` (cache-hit des 30 s) : l'appris PRIME.
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m-muet" }] }));
    const apres = await liste("muet");
    expect(apres[0].reasoningLevels).toEqual(APPRIS);
    expect(apres[0].id).toBe("m-muet");
    expect(JSON.stringify(apres[0])).not.toContain('"off"');
  });

  it("`listProviderModels` applique l'override appris (cache chaud) sans polluer le cache", async () => {
    await seedMuet();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m-muet" }] }));
    const avant = await listProviderModels("muet");
    expect(avant[0].reasoningLevels).toBeUndefined();

    rememberDetectedReasoningLevels(getProvider("muet")!, "m-muet", APPRIS);
    // Cache de découverte toujours chaud (30 s) : l'override s'applique quand même.
    expect((await listProviderModels("muet"))[0].reasoningLevels).toEqual(APPRIS);
    // Recalculé à chaque lecture : une fois l'entrée expirée, la liste revient
    // à ce que le FOURNISSEUR déclare (rien) — le cache n'a pas été pollué.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(Date.now() + 31 * 24 * 3600_000));
      const expire = await listProviderModels("muet", { refresh: true });
      expect(expire[0].reasoningLevels).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("niveaux DÉCLARÉS par le fournisseur : la liste les porte déjà (non-régression)", async () => {
    await seedMuet();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m-muet", effort: { supported_levels: ["low", "high"] } }] }));
    const models = await liste("muet", true);
    expect(models[0].reasoningLevels).toEqual(["low", "high"]);
  });

  it("RIEN d'appris ⇒ liste inchangée (aucun `reasoningLevels` inventé)", async () => {
    await seedMuet();
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m-muet" }, { id: "autre" }] }));

    const models = await liste("muet", true);
    expect(models).toHaveLength(2);
    for (const model of models) expect(model).not.toHaveProperty("reasoningLevels");

    // Un modèle appris HORS liste ne fait rien fuiter dans les autres entrées.
    rememberDetectedReasoningLevels(getProvider("muet")!, "hors-liste", APPRIS);
    for (const model of await liste("muet")) expect(model).not.toHaveProperty("reasoningLevels");
  });

  it("OLLAMA non affecté : la liste native n'est jamais surchargée par la mémoire apprise", async () => {
    await seedProvider(env.app, {
      id: "oll",
      label: "Ollama",
      type: "ollama-native",
      baseUrl: "http://10.0.0.9:11434",
      nativeUrl: "http://10.0.0.9:11434",
    });
    // Entrée apprise FORCÉE pour ce fournisseur/modèle (cas tordu).
    rememberDetectedReasoningLevels(getProvider("oll")!, "qwen3", APPRIS);
    mock = installMockFetch(() =>
      jsonResponse({ models: [{ name: "qwen3", size: 42, modified_at: "2026-01-01T00:00:00Z" }] }),
    );

    const models = await liste("oll", true);
    expect(models[0].id).toBe("qwen3");
    expect(models[0]).not.toHaveProperty("reasoningLevels");
    expect(models[0].size).toBe(42);
  });

  it("le DÉTAIL appris reste inchangé (non-régression)", async () => {
    await seedMuet();
    rememberDetectedReasoningLevels(getProvider("muet")!, "m-muet", APPRIS);
    mock = installMockFetch(() => jsonResponse({ data: [{ id: "m-muet" }] }));

    const res = await admin(env.app).get("/api/providers/muet/models/m-muet");
    expect(res.status).toBe(200);
    const details = (res.body as { model: Record<string, unknown> }).model;
    expect(details.reasoningLevels).toEqual(APPRIS);
    expect(details.detected).toBe(true);
    expect(details).not.toHaveProperty("note");
  });
});
