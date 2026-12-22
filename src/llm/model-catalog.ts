/**
 * Découverte des MODÈLES d'un fournisseur — pour la liste déroulante du
 * formulaire de service (et les capacités d'un modèle à la sélection).
 *
 * Deux sources, selon le fournisseur :
 *   - **Ollama natif** (`type: "ollama-native"` OU `nativeUrl` renseigné) :
 *       GET  {nativeUrl}/api/tags  → { models: [{ name, model, size, details }] }
 *       POST {nativeUrl}/api/show  → { capabilities, model_info, … }
 *     C'est la source la PLUS RICHE (capacités + taille de contexte).
 *   - **OpenAI-compatible** (tout le reste) :
 *       GET  {baseUrl}/models      → { data: [{ id, display_name, context_length,
 *                                              max_completion_tokens,
 *                                              input_modalities,
 *                                              capabilities { tools, vision,
 *                                                             reasoning } }] }
 *     Beaucoup d'API `/models` se limitent à `id` : les champs de métadonnées
 *     sont alors ABSENTS (jamais inventés) et l'utilisateur saisit à la main.
 *     ⚠️ COÛT RÉSEAU NUL : ces métadonnées viennent de la MÊME réponse
 *     `GET /models` que la liste — jamais un appel par modèle.
 *
 * ⚠️ SÉCURITÉ : l'appel transite par le FOURNISSEUR avec SA clé (jamais celle
 * du client, qui ne sort jamais). Aucun secret n'est renvoyé dans la réponse.
 * ⚠️ CACHE COURT (pour ne pas interroger le fournisseur à chaque frappe) ;
 * `refresh: true` le contourne (bouton « rafraîchir » de l'interface).
 */
import { createHash } from "node:crypto";
import { getProvider, type ProviderRecord, type ReasoningLevel } from "../catalog-store.js";
import { ApiError } from "../utils/api-error.js";
import {
  isOllamaProvider,
  normalizeReasoningLevel,
  REASONING_LEVEL_ORDER,
  STANDARD_REASONING_LEVELS,
} from "./reasoning.js";
import {
  detectedReasoningLevels,
  rememberDetectedReasoningLevels,
  resetDetectedReasoningLevels,
} from "./detected-levels.js";
import { nativeBaseUrl } from "../routes/native.js";

export type ModelSource = "ollama-native" | "openai-compatible";

/** Source de découverte appropriée au fournisseur. */
export function modelSourceFor(provider: ProviderRecord): ModelSource {
  return provider.type === "ollama-native" || Boolean(provider.nativeUrl) ? "ollama-native" : "openai-compatible";
}

/**
 * Capacités d'un MODÈLE telles que le fournisseur les déclare dans sa liste
 * (`GET {baseUrl}/models`) — vue volontairement réduite aux trois capacités
 * utiles au choix d'un modèle.
 *
 * ⚠️ CHAMPS OPTIONNELS : un champ ABSENT veut dire « le fournisseur ne dit
 * rien » et non « non ». Forcer les drapeaux non déclarés à `false` faisait
 * écrire `vision: false` dans le formulaire de service et masquait le modèle
 * dans les filtres Vision / Réflexion du sélecteur.
 *
 * Règle métier conservée pour l'EXÉCUTION : `tools` indéterminé vaut `true`
 * (un modèle dont on ignore tout reste outillé) — appliquée par les
 * consommateurs (`modelCapabilities()` du sélecteur, `describeProviderModel`),
 * pas ici : l'interface a besoin de distinguer « déclaré » et « inconnu ».
 */
export interface ModelCapabilities {
  vision?: boolean;
  tools?: boolean;
  thinking?: boolean;
}

/**
 * Modèle tel qu'annoncé à l'interface : `id` (identifiant wire) + `label`
 * (libellé lisible) et, SI le fournisseur les expose, les métadonnées utiles
 * au pré-remplissage du formulaire de service. Un champ absent = « non exposé »
 * (jamais une valeur inventée).
 */
export interface ParsedProviderModel {
  id: string;
  label: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: ModelCapabilities;
  /** Niveaux de réflexion réellement déclarés (`effort.supported_levels`). */
  reasoningLevels?: ReasoningLevel[];
}

export interface ProviderModel extends ParsedProviderModel {
  /** Ollama natif : taille du modèle en octets. */
  size?: number;
  modifiedAt?: string;
}

/**
 * Capacités d'un MODÈLE renvoyées par le DÉTAIL
 * (`GET /api/providers/:id/models/:model`).
 *
 * ⚠️ `tools`, `thinking` et `vision` sont OPTIONNELS : un champ ABSENT veut
 * dire « le fournisseur n'a rien déclaré » (inconnu), jamais « non ». Écrire
 * `vision: parsed.capabilities.vision ?? false` inventait une capacité niée.
 */
export interface ProviderCapabilities {
  completion: boolean;
  tools?: boolean;
  thinking?: boolean;
  vision?: boolean;
}

export interface ProviderModelDetails {
  model: string;
  providerId: string;
  source: ModelSource;
  /** `true` si le fournisseur a réellement exposé des capacités. */
  detected: boolean;
  /**
   * `true` si (et seulement si) la LISTE DES NIVEAUX de réflexion a été lue
   * chez le fournisseur (ou apprise d'un 400).
   *
   * ⚠️ DISTINCT de `detected` : un fournisseur qui annonce `context_window`
   * sans aucun niveau donne `detected: true` ET `reasoningDetected: false` —
   * l'interface ne doit alors PAS présenter la liste standard comme
   * « détectée », et cette liste ne doit JAMAIS être mémorisée comme apprise.
   */
  reasoningDetected: boolean;
  capabilities?: ProviderCapabilities;
  contextWindow?: number;
  maxOutputTokens?: number;
  /** Niveaux de réflexion RÉELLEMENT supportés (détectés), sinon standard. */
  reasoningLevels: ReasoningLevel[];
  /** Niveau par défaut du modèle quand le fournisseur le déclare. */
  reasoningDefault?: ReasoningLevel;
  /** Explication affichée dans l'interface quand rien n'a été détecté. */
  note?: string;
}

// Compteur de modèles par fournisseur, peuplé dès qu'une liste est
// discovered (réseau mocké ou réel). Évite un appel réseau par fournisseur
// au moment du rendu de la liste.
const modelCounts = new Map<string, number>();

/** Renvoie le nombre de modèles déjà connus pour un fournisseur, ou
 * `undefined` s'il n'a jamais été découvert. */
export function cachedModelCount(providerId: string): number | undefined {
  return modelCounts.has(providerId) ? modelCounts.get(providerId) : undefined;
}

function authHeaders(provider: ProviderRecord): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (provider.apiKey) {
    if (provider.type === "anthropic") headers["x-api-key"] = provider.apiKey;
    else if (provider.type === "google") headers["x-goog-api-key"] = provider.apiKey;
    else headers["authorization"] = `Bearer ${provider.apiKey}`;
  }
  return headers;
}

/** Message clair pour un échec HTTP amont (401/403 = clé, le reste = erreur). */
function upstreamError(provider: ProviderRecord, action: string, status: number): ApiError {
  if (status === 401 || status === 403) {
    return new ApiError(
      502,
      "PROVIDER_AUTH_ERROR",
      `provider "${provider.id}": authentication failed (HTTP ${status}) while ${action}. Check the provider API key.`,
    );
  }
  if (status === 404) {
    return new ApiError(404, "MODEL_NOT_FOUND", `provider "${provider.id}": not found (HTTP 404) while ${action}.`);
  }
  return new ApiError(502, "PROVIDER_ERROR", `provider "${provider.id}": upstream error (HTTP ${status}) while ${action}.`);
}

/**
 * Délai maximal d'une requête de DÉCOUVERTE (liste des modèles, capacités).
 * Sans lui, un fournisseur muet retient indéfiniment le socket d'un simple
 * rafraîchissement de liste. Volontairement court : la découverte est légère.
 */
const DISCOVERY_TIMEOUT_MS = 10_000;

/**
 * Encapsule un `fetch` réseau : échec = message clair, jamais une exception brute.
 *
 * ⚠️ TIMEOUT OBLIGATOIRE (`AbortSignal.timeout`) : un fournisseur qui ne répond
 * jamais ne doit pas figer la requête HTTP de l'utilisateur.
 *
 * ⚠️ La découverte NE PASSE PAS par `llmSlots` (décision assumée) : la file de
 * slots appartient au COMPTE du fournisseur et sert à sérialiser les appels
 * LLM longs. Y soumettre la découverte ferait attendre un clic « rafraîchir »
 * derrière des générations de plusieurs minutes (le refresh expirerait ou
 * paraîtrait bloqué), alors que la découverte est un `GET /models` court et
 * bon marché. Le risque de dépassement de concurrence est borné autrement :
 * cache court (30 s) + timeout de 10 s ci-dessous.
 */
async function safeFetch(provider: ProviderRecord, url: string, init: RequestInit, action: string): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new ApiError(
        504,
        "PROVIDER_TIMEOUT",
        `provider "${provider.id}" did not answer within ${DISCOVERY_TIMEOUT_MS} ms while ${action}`,
      );
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new ApiError(502, "PROVIDER_UNREACHABLE", `provider "${provider.id}" is unreachable while ${action}: ${reason}`);
  }
}

function joinBase(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

// ── Cache court ──

const CACHE_TTL_MS = 30_000;
interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}
const modelsCache = new Map<string, CacheEntry<ProviderModel[]>>();
const detailsCache = new Map<string, CacheEntry<ProviderModelDetails>>();

/**
 * Empreinte COURTE et NON RÉVERSIBLE d'une clé d'API (`sha256` tronqué).
 *
 * Elle ne sert qu'à INVALIDER le cache de découverte quand la clé du
 * fournisseur CHANGE (rotation) : sans elle, une liste obtenue avec l'ancienne
 * clé restait servie 30 s — voire un échec d'authentification restait « collé ».
 * ⚠️ Jamais la clé elle-même, même tronquée : seuls 8 caractères hexadécimaux
 * d'un condensat, inexploitables pour retrouver le secret.
 */
function apiKeyFingerprint(apiKey: string | null | undefined): string {
  if (!apiKey) return "nokey";
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 8);
}

function cacheKey(provider: ProviderRecord, extra = ""): string {
  return `${provider.id}|${modelSourceFor(provider)}|${provider.baseUrl}|${provider.nativeUrl ?? ""}|${apiKeyFingerprint(provider.apiKey)}|${extra}`;
}

/**
 * Insère une entrée en PURGEANT d'abord les entrées expirées.
 *
 * Les caches ne sont alimentés que par des noms de modèles essayés et par des
 * listes de fournisseurs : sans purge, la mémoire croît indéfiniment (chaque
 * couple fournisseur/modèle/clé laisse sa trace) alors que la quasi-totalité
 * des entrées est déjà périmée à l'instant de l'insertion.
 */
function setCacheEntry<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T): void {
  const now = Date.now();
  for (const [existingKey, existing] of cache) {
    if (existing.expiresAt <= now) cache.delete(existingKey);
  }
  cache.set(key, { expiresAt: now + CACHE_TTL_MS, value });
}

/** Tailles courantes des caches de découverte (diagnostic et tests). */
export function modelCatalogCacheSizes(): { models: number; details: number } {
  return { models: modelsCache.size, details: detailsCache.size };
}

/** Vide le cache (outil de test). */
export function resetModelCatalogCache(): void {
  modelsCache.clear();
  detailsCache.clear();
  modelCounts.clear();
  resetDetectedReasoningLevels();
}

// ── Liste des modèles ──

/**
 * Liste les modèles exposés par le fournisseur (avec sa clé). Lève une
 * `ApiError` claire si le fournisseur est absent, désactivé, injoignable ou
 * refuse l'authentification.
 */
export async function listProviderModels(providerId: string, opts: { refresh?: boolean } = {}): Promise<ProviderModel[]> {
  const provider = getProvider(providerId);
  if (!provider) throw ApiError.notFound(`provider "${providerId}" not found`);
  if (!provider.enabled) throw new ApiError(503, "PROVIDER_DISABLED", `provider "${providerId}" is disabled`);

  const key = cacheKey(provider);
  const cached = modelsCache.get(key);
  if (!opts.refresh && cached && cached.expiresAt > Date.now()) {
    modelCounts.set(provider.id, cached.value.length);
    // ⚠️ La liste APPRISE est superposée AUSSI au cache : sans cela, une liste
    // mise en cache 30 s avec `detected: false` (fournisseur muet) masquerait
    // les niveaux qu'un 400 vient d'apprendre, et le sélecteur de l'interface —
    // pré-rempli depuis CETTE liste — continuerait d'afficher la liste standard.
    return applyLearnedReasoningLevelsToList(cached.value, provider);
  }

  const source = modelSourceFor(provider);
  let models: ProviderModel[];
  if (source === "ollama-native") {
    const base = nativeBaseUrl(provider);
    if (!base) throw new ApiError(503, "NO_NATIVE_URL", `provider "${providerId}": no native URL configured`);
    const res = await safeFetch(provider, `${base}/api/tags`, { headers: authHeaders(provider) }, "listing models");
    if (!res.ok) throw upstreamError(provider, "listing models", res.status);
    const data = (await parseJson(res)) as { models?: unknown };
    const raw = Array.isArray(data.models) ? data.models : [];
    models = raw
      .map((m) => {
        const obj = m as Record<string, unknown>;
        const id = typeof obj.name === "string" ? obj.name : typeof obj.model === "string" ? obj.model : "";
        return {
          id,
          label: id,
          ...(typeof obj.size === "number" ? { size: obj.size } : {}),
          ...(typeof obj.modified_at === "string" ? { modifiedAt: obj.modified_at } : {}),
        };
      })
      .filter((m) => m.id !== "");
  } else {
    const res = await safeFetch(
      provider,
      `${joinBase(provider.baseUrl)}/models`,
      { headers: authHeaders(provider) },
      "listing models",
    );
    if (!res.ok) throw upstreamError(provider, "listing models", res.status);
    const data = (await parseJson(res)) as { data?: unknown; models?: unknown };
    const raw = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    // SOURCE UNIQUE de parsing (`parseOpenAiModelEntry`), partagée avec
    // `describeProviderModel` : la liste et le détail ne peuvent pas diverger.
    models = raw
      .map((m) => parseOpenAiModelEntry(m))
      .filter((m): m is ParsedProviderModel => m !== null);
  }

  // La liste en cache reste la liste BRUTE du fournisseur : l'override appris
  // est recalculé à chaque lecture (il peut apparaître — ou expirer — entre
  // deux requêtes sans invalider le cache de découverte).
  setCacheEntry(modelsCache, key, models);
  modelCounts.set(provider.id, models.length);
  // Niveaux DÉCLARÉS par le fournisseur (`effort.supported_levels`) : mémorisés
  // pour le relais (correctif ②). Seuls les modèles qui en déclarent entrent
  // dans la mémoire — les autres restent « inconnus » (aucune contrainte).
  for (const model of models) {
    if (model.reasoningLevels && model.reasoningLevels.length > 0) {
      rememberDetectedReasoningLevels(provider, model.id, model.reasoningLevels);
    }
  }
  return applyLearnedReasoningLevelsToList(models, provider);
}

// ── Capacités d'un modèle ──

/** Cherche une clé `*.context_length` dans `model_info` et renvoie sa valeur entière. */
export function extractContextLength(modelInfo: unknown): number | undefined {
  if (!modelInfo || typeof modelInfo !== "object" || Array.isArray(modelInfo)) return undefined;
  for (const [key, value] of Object.entries(modelInfo as Record<string, unknown>)) {
    if (key.endsWith(".context_length") && typeof value === "number" && Number.isFinite(value) && value >= 1) {
      return Math.floor(value);
    }
  }
  return undefined;
}

/** Capacités (liste Ollama) → objet booléen. */
export function capabilitiesFromList(list: unknown): ProviderCapabilities | undefined {
  if (!Array.isArray(list)) return undefined;
  const has = (name: string) => list.some((c) => typeof c === "string" && c.toLowerCase() === name);
  return { completion: has("completion"), tools: has("tools"), thinking: has("thinking"), vision: has("vision") };
}

/**
 * Niveaux de réflexion déduits des capacités — repli quand le fournisseur ne
 * déclare qu'une capacité « thinking » globale sans la liste exacte des niveaux.
 * `thinking` (bloc Ollama parsé) PRIME : il porte les niveaux réels.
 */
export function reasoningLevelsFor(
  caps: ProviderCapabilities | undefined,
  thinking?: ParsedThinking | null,
): ReasoningLevel[] {
  if (thinking) return thinking.levels;
  return caps && caps.thinking ? [...STANDARD_REASONING_LEVELS] : ["off"];
}

/** Bloc `thinking` d'Ollama (`POST /api/show`) : niveaux réels + défaut. */
export interface ParsedThinking {
  levels: ReasoningLevel[];
  default?: ReasoningLevel;
}

/**
 * Lit le bloc `thinking` d'Ollama (`POST /api/show`) — source AUTORITAIRE des
 * niveaux réellement supportés :
 *   thinking = { values: [false, "low", "high", "max"], default: "high" }
 * Le booléen `false` = extinction supportée → niveau interne `off` ; chaque
 * chaîne est un niveau wire conservé tel quel. Une valeur non reconnue est
 * IGNORÉE (jamais inventée). Renvoie `null` si le bloc est absent/invalide ou
 * sans valeur exploitable.
 */
export function parseOllamaThinking(thinking: unknown): ParsedThinking | null {
  if (!thinking || typeof thinking !== "object" || Array.isArray(thinking)) return null;
  const values = (thinking as { values?: unknown }).values;
  if (!Array.isArray(values)) return null;
  const levels: ReasoningLevel[] = [];
  let offSupported = false;
  for (const v of values) {
    if (v === false) {
      offSupported = true;
      continue;
    }
    const level = normalizeReasoningLevel(v);
    if (level && level !== "off" && !levels.includes(level)) levels.push(level);
  }
  const exposed: ReasoningLevel[] = offSupported ? ["off", ...levels] : [...levels];
  if (exposed.length === 0) return null;
  const def = normalizeReasoningLevel((thinking as { default?: unknown }).default);
  return { levels: exposed, ...(def && exposed.includes(def) ? { default: def } : {}) };
}

/**
 * Lit `effort.supported_levels` (DeepSeek et autres compatibles OpenAI qui
 * l'exposent, via `GET {baseUrl}/models`). Accepte aussi bien un tableau qu'un
 * objet `{ supported_levels | supportedLevels | levels }`. Renvoie `null` si
 * rien d'exploitable (le fournisseur n'expose pas de niveaux).
 */
export function parseEffortLevels(effort: unknown): ReasoningLevel[] | null {
  let supported: unknown;
  if (Array.isArray(effort)) supported = effort;
  else if (effort && typeof effort === "object") {
    const obj = effort as Record<string, unknown>;
    supported = obj.supported_levels ?? obj.supportedLevels ?? obj.levels;
  }
  return normalizeLevelList(supported);
}

/**
 * Normalise une liste BRUTE de niveaux venant du fournisseur : minuscules,
 * doublons retirés, valeurs inconnues ignorées (`normalizeReasoningLevel`),
 * ordre du fournisseur conservé. `null` si rien d'exploitable.
 *
 * ⚠️ N'AJOUTE JAMAIS `off` : la liste renvoyée est EXACTEMENT ce que le
 * serveur a annoncé (llama-swap annonce `low, medium, high, xhigh` pour
 * `muse-glimmer` — proposer « désactivée » serait une valeur inventée).
 */
function normalizeLevelList(values: unknown): ReasoningLevel[] | null {
  if (!Array.isArray(values)) return null;
  const levels: ReasoningLevel[] = [];
  for (const raw of values) {
    const level = normalizeReasoningLevel(raw);
    if (level && !levels.includes(level)) levels.push(level);
  }
  return levels.length > 0 ? levels : null;
}

/**
 * Lit les niveaux du bloc `reasoning` (llama-swap publie PAR MODÈLE
 * `reasoning: { mandatory, supported_efforts: ["low", "medium", …] }`).
 * Accepte aussi `supportedEfforts`, `efforts`, `supported_levels`, `levels`
 * — ainsi qu'un tableau nu.
 */
export function parseReasoningLevels(reasoning: unknown): ReasoningLevel[] | null {
  if (Array.isArray(reasoning)) return normalizeLevelList(reasoning);
  if (!reasoning || typeof reasoning !== "object") return null;
  const obj = reasoning as Record<string, unknown>;
  return normalizeLevelList(
    obj.supported_efforts ?? obj.supportedEfforts ?? obj.efforts ?? obj.supported_levels ?? obj.levels,
  );
}

/**
 * Lit les niveaux de `reasoning_options` (llama-swap :
 * `[{ type: "effort", values: ["low", "medium", …] }]`). Seule l'entrée
 * `type: "effort"` porte des niveaux ; les autres options sont ignorées —
 * aucune valeur inventée.
 */
export function parseReasoningOptions(options: unknown): ReasoningLevel[] | null {
  if (!Array.isArray(options)) return null;
  for (const option of options) {
    if (!option || typeof option !== "object" || Array.isArray(option)) continue;
    const obj = option as Record<string, unknown>;
    const type = typeof obj.type === "string" ? obj.type.trim().toLowerCase() : "";
    if (type !== "effort") continue;
    const levels = normalizeLevelList(obj.values ?? obj.supported_values ?? obj.levels);
    if (levels) return levels;
  }
  return null;
}

/**
 * Lit les niveaux de `capabilities.effort` (llama-swap :
 * `capabilities: { effort: { low: { supported: true }, …, supported: true } }`).
 *
 * ⚠️ La clé `supported` de ce bloc est un BOOLÉEN global (`true`), pas un
 * niveau : elle est IGNORÉE. Ne comptent que les clés dont la valeur est un
 * objet `{ supported: true }`.
 *
 * ⚠️ ORDRE : les clés d'un objet JSON n'ont pas de sens de lecture
 * (llama-swap les trie alphabétiquement : `high, low, max, medium, xhigh`) —
 * cette forme est donc triée par `REASONING_LEVEL_ORDER`.
 */
export function parseCapabilitiesEffortLevels(capabilities: unknown): ReasoningLevel[] | null {
  if (!capabilities || typeof capabilities !== "object" || Array.isArray(capabilities)) return null;
  const effort = (capabilities as Record<string, unknown>).effort;
  if (!effort || typeof effort !== "object" || Array.isArray(effort)) return null;
  const levels: ReasoningLevel[] = [];
  for (const [key, value] of Object.entries(effort as Record<string, unknown>)) {
    if (key === "supported") continue; // booléen global, pas un niveau
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    if (declaredFlag((value as Record<string, unknown>).supported) !== true) continue;
    const level = normalizeReasoningLevel(key);
    if (level && !levels.includes(level)) levels.push(level);
  }
  if (levels.length === 0) return null;
  return levels.sort((a, b) => REASONING_LEVEL_ORDER.indexOf(a) - REASONING_LEVEL_ORDER.indexOf(b));
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

function inputModalitiesIncludeImage(value: unknown): boolean | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.some((v) => typeof v === "string" && /image|vision/i.test(v));
}

/**
 * Indicateur de capacité déclaré par un fournisseur : booléen attendu, tolère
 * les chaînes `"true"`/`"false"` (certaines passerelles sérialisent ainsi)
 * et les nombres `1`/`0`. Tout le reste est « non déclaré » (`undefined`).
 */
function declaredFlag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1) return true;
  if (value === 0) return false;
  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    if (v === "true" || v === "yes" || v === "1") return true;
    if (v === "false" || v === "no" || v === "0") return false;
  }
  return undefined;
}

/**
 * Lit le bloc `capabilities` d'une entrée OpenAI-compatible. Deux formes
 * rencontrées en pratique : objet `{ tools, vision, reasoning }` (passerelles
 * type AI Gateway) et TABLEAU de chaînes (même forme qu'Ollama — réutilise
 * `capabilitiesFromList`). Renvoie les trois drapeaux déclarés seulement.
 */
export function parseDeclaredCapabilities(raw: unknown): {
  vision?: boolean;
  tools?: boolean;
  thinking?: boolean;
} {
  if (Array.isArray(raw)) {
    const caps = capabilitiesFromList(raw);
    return caps ? { vision: caps.vision, tools: caps.tools, thinking: caps.thinking } : {};
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const vision = declaredFlag(obj.vision ?? obj.image ?? obj.images);
  const tools = declaredFlag(obj.tools ?? obj.function_calling ?? obj.tool_calls);
  const thinking = declaredFlag(obj.thinking ?? obj.reasoning ?? obj.reasoning_effort);
  return {
    ...(vision !== undefined ? { vision } : {}),
    ...(tools !== undefined ? { tools } : {}),
    ...(thinking !== undefined ? { thinking } : {}),
  };
}

/**
 * SOURCE UNIQUE du parsing d'une entrée de `GET {baseUrl}/models`
 * (OpenAI-compatible) — utilisée par la LISTE et par le DÉTAIL d'un modèle.
 *
 * Règles (aucune valeur inventée) :
 *   - `id` ← `id` (ou `model`, ou la chaîne elle-même) ; vide → entrée ignorée ;
 *   - `label` ← `display_name`, repli sur `id` ;
 *   - `contextWindow` ← `context_window` ?? `context_length` ;
 *   - `maxOutputTokens` ← `max_output_tokens` ?? `max_completion_tokens` ;
 *   - `vision` ← `capabilities.vision` ?? `input_modalities` (image/vision) ;
 *   - `thinking` ← `capabilities.reasoning` ?? niveaux de réflexion détectés ;
 *   - `tools` ← `capabilities.tools` — NON déclaré = champ ABSENT (le défaut
 *     « outillé » est appliqué par le consommateur, pas ici) ;
 *   - `capabilities` n'est présent que si AU MOINS une capacité est déclarée, et
 *     ne contient QUE les capacités réellement déclarées (jamais de `false`
 *     inventé pour un champ muet) ;
 *   - `reasoningLevels` n'est présent que si le fournisseur les déclare, lu dans
 *     la PREMIÈRE des quatre formes trouvées (ordre arrêté) :
 *       1. `effort` (`supported_levels` | `supportedLevels` | `levels`) — DeepSeek ;
 *       2. `reasoning.supported_efforts` — llama-swap ;
 *       3. `reasoning_options` → entrée `{ type: "effort" }` → `values` — llama-swap ;
 *       4. `capabilities.effort` → clés `{ supported: true }` — llama-swap.
 */
export function parseOpenAiModelEntry(entry: unknown): ParsedProviderModel | null {
  let record: Record<string, unknown> | null = null;
  if (typeof entry === "string") record = { id: entry };
  else if (entry && typeof entry === "object" && !Array.isArray(entry)) record = entry as Record<string, unknown>;
  if (!record) return null;

  const rawId = typeof record.id === "string" ? record.id : typeof record.model === "string" ? record.model : "";
  const id = rawId.trim();
  if (id === "") return null;

  const rawLabel = typeof record.display_name === "string" ? record.display_name : typeof record.label === "string" ? record.label : "";
  const label = rawLabel.trim() === "" ? id : rawLabel.trim();

  const contextWindow = positiveNumber(record.context_window ?? record.context_length);
  const maxOutputTokens = positiveNumber(record.max_output_tokens ?? record.max_completion_tokens);

  const declared = parseDeclaredCapabilities(record.capabilities);
  const vision = declared.vision ?? inputModalitiesIncludeImage(record.input_modalities);
  const effortLevels =
    // PREMIÈRE forme trouvée (ordre arrêté, cf. doc ci-dessus) : on ne mélange
    // jamais deux sources — la liste renvoyée vient d'UN champ du serveur.
    parseEffortLevels(record.effort) ??
    parseReasoningLevels(record.reasoning) ??
    parseReasoningOptions(record.reasoning_options) ??
    parseCapabilitiesEffortLevels(record.capabilities);
  const thinking = declared.thinking ?? (effortLevels ? effortLevels.some((l) => l !== "off") : undefined);
  // Seules les capacités RÉELLEMENT déclarées sont écrites : un fournisseur qui
  // n'annonce que `tools: true` ne doit pas produire `vision: false`.
  const capabilities: ModelCapabilities | undefined =
    vision !== undefined || declared.tools !== undefined || thinking !== undefined
      ? {
          ...(vision !== undefined ? { vision } : {}),
          ...(declared.tools !== undefined ? { tools: declared.tools } : {}),
          ...(thinking !== undefined ? { thinking } : {}),
        }
      : undefined;

  return {
    id,
    label,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(effortLevels ? { reasoningLevels: effortLevels } : {}),
  };
}

/**
 * Superpose la liste de niveaux APPRISE en mémoire (`detected-levels.ts`) sur un
 * détail de modèle.
 *
 * Quand une liste a été apprise — niveaux d'un `/models`, ou valeurs citées par un
 * 400 (`relay.ts`, correctif B) — elle PRIME sur la liste standard
 * (`off, low, medium, high`, qui propose un `off` que le modèle refuse parfois)
 * et `detected`/`reasoningDetected` deviennent VRAIS : la note « niveaux non
 * exposés » disparaît, puisqu'on sait désormais quelque chose.
 *
 * ⚠️ Rien d'appris ⇒ le détail est rendu TEL QUEL (comportement inchangé :
 * liste standard + `detected: false` + note).
 * ⚠️ TTL : la mémoire expire au bout de 30 jours (`detected-levels.ts`), on ne la
 * prolonge pas ici — une valeur apprise n'est pas une vérité éternelle.
 * ⚠️ OLLAMA EXCLU : sa détection native (`/api/show` + `thinking`) est plus
 * riche et fait foi ; on ne la surcharge pas.
 */
function applyLearnedReasoningLevels(
  details: ProviderModelDetails,
  provider: ProviderRecord,
  model: string,
): ProviderModelDetails {
  if (details.source !== "openai-compatible") return details;
  if (isOllamaProvider(provider)) return details;
  const learned = detectedReasoningLevels(provider, model);
  if (!learned || learned.length === 0) return details;
  const { note: _note, ...rest } = details;
  return { ...rest, detected: true, reasoningDetected: true, reasoningLevels: [...learned] };
}

/**
 * MÊME surcharge apprise, appliquée à la **LISTE** des modèles
 * (`GET /api/providers/:id/models`) — pas seulement au détail.
 *
 * Pourquoi : le sélecteur de l'interface est pré-rempli depuis CETTE liste
 * (`public/app.js`, `listModelInfo` déduit `detected` de la présence de
 * `reasoningLevels`) ; sans cet override, un modèle dont les niveaux ont été
 * appris d'un 400 continuait d'offrir la liste standard (`off, low, medium,
 * high`) dans le formulaire de service.
 *
 * ⚠️ La forme de la liste n'a ni `detected` ni `note` (ces champs n'existent
 * que dans le détail) : on ne remplace QUE `reasoningLevels`, et seulement pour
 * les modèles dont une liste a été apprise.
 * ⚠️ Rien d'appris ⇒ la liste est rendue TELLE QUELLE (même référence : aucun
 * tableau réalloué, comportement inchangé).
 * ⚠️ OLLAMA EXCLU, même critère que le détail (`isOllamaProvider`).
 */
function applyLearnedReasoningLevelsToList(models: ProviderModel[], provider: ProviderRecord): ProviderModel[] {
  if (isOllamaProvider(provider)) return models;
  let changed = false;
  const applied = models.map((model) => {
    const learned = detectedReasoningLevels(provider, model.id);
    if (!learned || learned.length === 0) return model;
    changed = true;
    return { ...model, reasoningLevels: [...learned] };
  });
  return changed ? applied : models;
}

/** Note affichée quand RIEN n'a été exposé (ni contexte, ni capacités). */
const NOTE_NOTHING_EXPOSED =
  "Capacités non exposées par ce fournisseur (API OpenAI-compatible) — liste standard proposée, renseignez à la main.";

/**
 * Note affichée quand des capacités SONT exposées mais pas les niveaux de
 * réflexion : les niveaux proposés restent la liste standard.
 */
const NOTE_LEVELS_NOT_EXPOSED =
  "Niveaux de réflexion non exposés par ce fournisseur (API OpenAI-compatible) — liste standard proposée, renseignez à la main.";

/**
 * Interroge le fournisseur pour les capacités d'un modèle. Ollama natif expose
 * `capabilities` et `model_info` (taille de contexte) ; l'OpenAI-compatible ne
 * les expose pas → `detected: false` + note explicite (saisie manuelle).
 */
export async function describeProviderModel(
  providerId: string,
  model: string,
  opts: { refresh?: boolean } = {},
): Promise<ProviderModelDetails> {
  const provider = getProvider(providerId);
  if (!provider) throw ApiError.notFound(`provider "${providerId}" not found`);
  if (!provider.enabled) throw new ApiError(503, "PROVIDER_DISABLED", `provider "${providerId}" is disabled`);

  const source = modelSourceFor(provider);
  const key = cacheKey(provider, model);
  const cached = detailsCache.get(key);
  if (!opts.refresh && cached && cached.expiresAt > Date.now()) {
    // ⚠️ La liste apprise est superposée AUSSI au cache : sans cela, un détail
    // mis en cache 30 s avec `detected: false` masquerait la liste qu'un 400
    // vient d'apprendre et l'interface continuerait d'afficher la liste standard.
    return applyLearnedReasoningLevels(cached.value, provider, model);
  }

  let details: ProviderModelDetails;
  if (source === "ollama-native") {
    const base = nativeBaseUrl(provider);
    if (!base) throw new ApiError(503, "NO_NATIVE_URL", `provider "${providerId}": no native URL configured`);
    const res = await safeFetch(
      provider,
      `${base}/api/show`,
      {
        method: "POST",
        headers: { ...authHeaders(provider), "content-type": "application/json" },
        body: JSON.stringify({ model }),
      },
      "reading model capabilities",
    );
    if (!res.ok) throw upstreamError(provider, "reading model capabilities", res.status);
    const data = (await parseJson(res)) as { capabilities?: unknown; model_info?: unknown; thinking?: unknown };
    const capabilities = capabilitiesFromList(data.capabilities);
    const contextWindow = extractContextLength(data.model_info);
    const thinking = parseOllamaThinking(data.thinking);
    details = {
      model,
      providerId,
      source,
      detected: capabilities !== undefined || thinking !== null,
      // Les niveaux ne sont « détectés » que si le bloc Ollama `thinking` a été
      // RÉELLEMENT lu : la liste standard déduite de la seule capacité
      // `thinking` n'est pas une information sur ce modèle.
      reasoningDetected: thinking !== null,
      ...(capabilities ? { capabilities } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      reasoningLevels: reasoningLevelsFor(capabilities, thinking),
      ...(thinking?.default ? { reasoningDefault: thinking.default } : {}),
    };
  } else {
    // Beaucoup de fournisseurs OpenAI-compatible n'exposent RIEN d'utile : on
    // TENTE `GET {baseUrl}/models` (endpoint standard, quasi toujours présent)
    // et on lit, par modèle, `effort.supported_levels` (niveaux de réflexion
    // réels, ex. DeepSeek), `context_window`, `max_output_tokens` et
    // `input_modalities`. Rien trouvé → liste standard + `detected: false` et
    // note honnête : on n'invente JAMAIS de niveau.
    const res = await safeFetch(
      provider,
      `${joinBase(provider.baseUrl)}/models`,
      { headers: authHeaders(provider) },
      "reading model capabilities",
    );
    if (!res.ok) throw upstreamError(provider, "reading model capabilities", res.status);
    const data = (await parseJson(res)) as { data?: unknown; models?: unknown };
    const raw = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    const entry = raw.find(
      (m): m is Record<string, unknown> =>
        Boolean(m) &&
        typeof m === "object" &&
        !Array.isArray(m) &&
        ((m as Record<string, unknown>).id === model || (m as Record<string, unknown>).model === model),
    );
    // MÊME parsing que la liste (source unique) : le détail ne peut pas
    // annoncer autre chose que ce que le sélecteur affiche déjà.
    const parsed = entry ? parseOpenAiModelEntry(entry) : null;
    // ② DEUX indicateurs DISTINCTS : « quelque chose d'exposé » (`detected`, qui
    // garde son sens : contexte, sortie max, capacités…) et « les NIVEAUX ont
    // été lus » (`reasoningDetected`). Un fournisseur qui annonce
    // `context_window` sans aucun niveau donnait `detected: true` ⇒ la liste
    // standard était présentée comme détectée (et mémorisée comme apprise).
    const reasoningDetected = parsed !== null && parsed.reasoningLevels !== undefined;
    const detected =
      parsed !== null &&
      (parsed.capabilities !== undefined ||
        parsed.contextWindow !== undefined ||
        parsed.maxOutputTokens !== undefined ||
        reasoningDetected);
    details = {
      model,
      providerId,
      source,
      detected,
      reasoningDetected,
      ...(parsed && parsed.capabilities
        ? {
            capabilities: {
              completion: true,
              // Règle métier d'EXÉCUTION : `tools` indéterminé reste `true`
              // (un modèle dont on ignore tout reste outillé).
              tools: parsed.capabilities.tools ?? true,
              // `thinking` / `vision` : émis SEULEMENT s'ils sont DÉCLARÉS.
              // Un champ muet reste ABSENT (« inconnu »), jamais un `false`
              // inventé — même règle que la LISTE (`parseOpenAiModelEntry`).
              ...(parsed.capabilities.thinking !== undefined ? { thinking: parsed.capabilities.thinking } : {}),
              ...(parsed.capabilities.vision !== undefined ? { vision: parsed.capabilities.vision } : {}),
            },
          }
        : {}),
      ...(parsed && parsed.contextWindow !== undefined ? { contextWindow: parsed.contextWindow } : {}),
      ...(parsed && parsed.maxOutputTokens !== undefined ? { maxOutputTokens: parsed.maxOutputTokens } : {}),
      reasoningLevels: (parsed && parsed.reasoningLevels) ?? [...STANDARD_REASONING_LEVELS],
      // ⚠️ La note « non exposé » suit les NIVEAUX, pas `detected` : les niveaux
      // proposés sont la liste standard tant qu'aucune liste réelle n'a été lue.
      ...(reasoningDetected ? {} : { note: detected ? NOTE_LEVELS_NOT_EXPOSED : NOTE_NOTHING_EXPOSED }),
    };
  }

  setCacheEntry(detailsCache, key, details);
  // ⚠️ UNIQUEMENT quand les NIVEAUX ont été RÉELLEMENT lus
  // (`reasoningDetected`) : la liste « standard » (avec `off`) n'est PAS une
  // information sur ce modèle — la mémoriser ferait dégrader des niveaux
  // valides et présenterait ce repli comme « appris » pour chaque modèle.
  if (details.reasoningDetected) rememberDetectedReasoningLevels(provider, model, details.reasoningLevels);
  return applyLearnedReasoningLevels(details, provider, model);
}

/**
 * Lit le corps JSON d'une réponse de découverte.
 *
 * ⚠️ Un corps NON VIDE qui n'est pas du JSON (page HTML d'un portail captif,
 * 502 d'un proxy en HTML…) est une ERREUR `PROVIDER_BAD_RESPONSE` : la
 * convertir en `{}` ferait passer une panne pour « aucun modèle ».
 * Un corps VIDE reste TOLÉRÉ (= `{}`) : certains fournisseurs répondent 200
 * sans corps.
 */
async function parseJson(res: Response): Promise<Record<string, unknown>> {
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ApiError(502, "PROVIDER_BAD_RESPONSE", `cannot read provider response body: ${reason}`);
  }
  if (text.trim() === "") return {};
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(
      502,
      "PROVIDER_BAD_RESPONSE",
      `provider returned a non-JSON response (HTTP ${res.status}) — check the base/native URL`,
    );
  }
  return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
}
