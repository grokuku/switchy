/**
 * Magasin de la collection « fournisseurs + services » de Switchy —
 * fichier `$SWITCHY_DATA_DIR/catalog.json`.
 *
 * ┌─ Pourquoi un fichier à part de `settings-store.ts` ? ────────────────────┐
 * │ Fournisseurs et services sont des COLLECTIONS à taille variable : les     │
 * │ décrire dans le catalogue rigide des réglages scalaires (nom → valeur)    │
 * │ serait un contresens. Le fichier est la SOURCE DE VÉRITÉ (versionnable,   │
 * │ diffable) ; l'interface n'en est qu'une façade.                            │
 * └───────────────────────────────────────────────────────────────────────────┘
 *
 * Écriture ATOMIQUE (tmp + rename), permissions 0600, répertoire 0700.
 *
 * ⚠️ SÉCURITÉ : la clé d'API d'un fournisseur est stockée en clair dans ce
 * fichier (elle doit être présentée telle quelle au fournisseur) mais n'est
 * JAMAIS renvoyée par l'API : la vue publique la remplace par
 * `{ configured, preview: "••••" }` (motif Libry). Champ vide = inchangé,
 * `null` = effacement (sentinelle explicite).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, chmodSync, statSync } from "fs";
import path from "path";
import { getCatalogFile } from "./config.js";
import { ApiError } from "./utils/api-error.js";
import { AsyncMutex } from "./utils/async-mutex.js";
// ⚠️ Cycle d'imports ASSUMÉ (`catalog-store` ↔ `reasoning`) : `reasoning.ts` lit
// `REASONING_LEVELS` UNIQUEMENT dans le corps de ses fonctions, et ce module ne
// lit `normalizeReasoningLevel` que dans `validateStep` — aucun des deux ne
// touche l'autre au chargement. Une seule définition du vocabulaire, donc.
import { normalizeReasoningLevel } from "./llm/reasoning.js";

// ── Vocabulaires fermés ──

/** Types de fournisseurs admis. */
/** Types de fournisseurs admis.
 *
 * `openai-responses` : même API que `openai-compatible` (auth `Bearer`, découverte
 * `GET {baseUrl}/models`) — le format « Responses » n'est PAS choisi par le type
 * mais par l'ENDPOINT appelé (`POST /v1/responses` ⇒ `{baseUrl}/responses`, voir
 * `src/routes/llm.ts`). Le type sert à étiqueter le fournisseur côté catalogue
 * et interface, et à permettre de le distinguer d'un `/v1/chat/completions`.
 */
export const PROVIDER_TYPES = ["openai-compatible", "openai-responses", "ollama-native", "anthropic", "google"] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

/**
 * Vocabulaire CANONIQUE des niveaux de réflexion — SUPERSET des valeurs
 * acceptées au stockage. La liste RÉELLEMENT proposée pour un modèle vient de la
 * DÉTECTION du fournisseur (`reasoningLevels`, `reasoningDefault` de
 * `src/llm/model-catalog.ts`) ; ce superset ne sert qu'à VALIDER ce qui est
 * enregistré et à TOLÉRER les niveaux d'un catalogue antérieur (ex. `medium`),
 * pour ne jamais casser un service existant. Les niveaux non déclarés par un
 * fournisseur sont repliés au plus proche à l'envoi (`reasoningWireValue`,
 * `src/llm/reasoning.ts`).
 */
export const REASONING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

/** Bornes numériques. */
export const LIMITS = {
  contextWindow: { min: 1, max: 100_000_000 },
  maxOutputTokens: { min: 1, max: 10_000_000 },
  /**
   * Plafond de simultanéité du COMPTE d'un fournisseur. La borne est au moins
   * 1 : `0` bloquerait toute la capacité (ancien piège des réservations).
   */
  maxConcurrency: { min: 1, max: 1000 },
  maxFallbacks: 16,
} as const;

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/;
/** Longueur maximale du NOM d'un service (alignée sur `NAME_PATTERN`). */
const MAX_SERVICE_NAME_LENGTH = 63;

// ── Types persistés ──

/** Étape d'appel : un fournisseur + un modèle + un niveau de réflexion. */
export interface ServiceStep {
  providerId: string;
  model: string;
  reasoning: ReasoningLevel;
  /**
   * Étape ACTIVÉE (défaut `true`).
   *
   * `false` = l'étape est CONSERVÉE dans la liste (ordre, libellé
   * `principal`/`repli n` inchangés) mais n'est JAMAIS appelée : la chaîne la
   * saute comme une étape saturée en mode rolling, avec un motif DISTINCT
   * (`reason: "step_disabled"`). Sert à éteindre temporairement un modèle sans
   * perdre sa configuration.
   *
   * ⚠️ Le bouton `enabled` du SERVICE reste le MAÎTRE : service désactivé =
   * rien n'est appelé, quelles que soient les étapes. Les deux niveaux se
   * cumulent logiquement.
   *
   * RÉTRO-COMPATIBILITÉ : un `catalog.json` antérieur n'a pas ce champ ; à la
   * lecture il vaut `true` (`normalizeStep`) — une étape sans le champ est donc
   * ACTIVÉE, jamais éteinte par surprise.
   */
  enabled: boolean;
}

export interface ProviderRecord {
  id: string;
  label: string;
  type: ProviderType;
  /** URL « OpenAI-compatible » (ex. `https://ollama.com/v1`). */
  baseUrl: string;
  /** URL de l'API NATIVE du fournisseur (ex. Ollama `/api/tags`) — optionnelle. */
  nativeUrl?: string;
  /**
   * URL COMPLÈTE de l'endpoint « System One » du fournisseur — optionnelle.
   *
   * Motif : l'API System One (`POST /v1/systemone`, doc Ollama) n'est pas un
   * chemin OpenAI-compatible : elle ne se déduit pas toujours de `baseUrl`.
   * Quand ce champ est renseigné, il FAIT FOI (ex. `https://ollama.com/v1/systemone`).
   * Sinon l'URL est DÉRIVÉE de `baseUrl` (`…/v1` → `…/v1/systemone`, sinon
   * `…/v1/systemone` ajouté au chemin), voir `systemOneEndpointUrl`
   * (`src/llm/relay.ts`). Les fournisseurs existants ne sont donc PAS impactés.
   */
  systemOneUrl?: string;
  /**
   * Nombre d'appels SIMULTANÉS autorisés pour le COMPTE de ce fournisseur
   * (ex. 3 pour Ollama Cloud Pro, 500 pour un OpenRouter payant…). Absent =
   * valeur par défaut globale `SWITCHY_CONCURRENCY`. C'est LE bon endroit : la
   * limite appartient au fournisseur, pas au service. Chaque fournisseur a son
   * propre « seau » de places : deux fournisseurs ne se limitent JAMAIS
   * mutuellement.
   */
  maxConcurrency?: number;
  /** SECRET : clé du fournisseur. Jamais renvoyée par l'API. */
  apiKey?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceRecord {
  name: string;
  description: string;
  principal: ServiceStep;
  fallbacks: ServiceStep[];
  contextWindow: number;
  maxOutputTokens: number;
  /**
   * Capacité VISION **déclarée** (tri-état) : `true` = oui, `false` = non,
   * `undefined` = NON DÉCLARÉE (« inconnu »).
   * ⚠️ Un service créé sans cocher « vision » ne stocke plus `false` : écrire
   * `false` faisait annoncer une capacité niée à `/v1/models`. Ne jamais
   * convertir l'absence en `false` (ni ici ni dans les consommateurs).
   */
  vision?: boolean;
  /**
   * Priorité de file INTRINSÈQUE au service : quand une place se libère chez un
   * fournisseur, les appels des services prioritaires passent avant les autres
   * (le « léger » n'attend pas derrière le « lourd »). Comme le service est
   * défini une fois dans le catalogue, le client n'a AUCUN en-tête à envoyer.
   */
  prioritaire: boolean;
  /**
   * Mode « ROLLING » : quand une étape n'a pas de place libre, on NE PATIENTE
   * PAS — on passe à l'étape suivante (répartition de la charge). Si TOUTES les
   * étapes sont saturées, l'appel attend sur le fournisseur mémorisé pour la
   * clé d'API (affinité de cache, `src/llm/key-affinity.ts`), sinon sur le
   * principal. `false` (défaut) = file d'attente normale, comportement historique.
   */
  rolling: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface Catalog {
  version: number;
  providers: ProviderRecord[];
  services: ServiceRecord[];
}

const CATALOG_VERSION = 1;
const EMPTY: Catalog = { version: CATALOG_VERSION, providers: [], services: [] };

// ── Lecture (cache par mtime) / écriture atomique ──

let cache: { mtimeMs: number; data: Catalog } | null = null;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Migration DOUCE à la lecture : un `catalog.json` d'une version antérieure
 * reste TOUJOURS lisible. Les champs disparus (ex. `reservations` d'un service)
 * sont simplement IGNORÉS ; les nouveaux champs prennent leur valeur par défaut
 * (`prioritaire: false`, `maxConcurrency` absent = défaut global). Aucun crash,
 * aucune réécriture forcée.
 */
function normalizeProvider(value: Record<string, unknown>): ProviderRecord {
  const provider = { ...value } as unknown as ProviderRecord;
  const mc = provider.maxConcurrency;
  if (mc !== undefined && (!Number.isInteger(mc) || mc < LIMITS.maxConcurrency.min)) {
    delete provider.maxConcurrency; // valeur illégale (ex. 0) → retombe sur le défaut global
  }
  return provider;
}

/**
 * Normalise une étape lue du DISQUE : `enabled` absent (catalogue antérieur)
 * vaut ACTIVÉE. Seul un `false` EXPLICITE désactive une étape — aucune
 * réécriture du fichier n'est nécessaire (migration douce à la lecture).
 */
function normalizeStep(step: ServiceStep): ServiceStep {
  return { ...step, enabled: step.enabled !== false };
}

function normalizeService(value: Record<string, unknown>): ServiceRecord {
  // `reservations` (ancien champ de service) est explicitement écarté : sa
  // sémantique a migré vers `ProviderRecord.maxConcurrency`.
  const { reservations: _legacyReservations, ...rest } = value;
  const service = { ...rest } as unknown as ServiceRecord;
  service.prioritaire = service.prioritaire === true; // défaut `false` si absent
  service.rolling = service.rolling === true; // défaut `false` si absent (rétro-compatible)
  // `vision` : tri-état. Toute valeur non booléenne (absente, `null`, chaîne
  // d'un ancien fichier…) = « non déclarée » : on l'écarte, jamais `false`.
  if (typeof service.vision !== "boolean") delete service.vision;
  // Étapes : `enabled` absent = activée (voir `normalizeStep`).
  if (service.principal) service.principal = normalizeStep(service.principal);
  if (Array.isArray(service.fallbacks)) {
    service.fallbacks = service.fallbacks.filter((step) => !!step).map((step) => normalizeStep(step));
  }
  return service;
}

/** Sanitise ce qui vient du disque : on ne fait jamais confiance au fichier. */
function sanitizeCatalog(raw: unknown): Catalog {
  const root = asRecord(raw);
  if (!root) return { ...EMPTY, providers: [], services: [] };
  const providers = Array.isArray(root.providers)
    ? root.providers
        .filter((p) => asRecord(p))
        .map((p) => normalizeProvider(asRecord(p) as Record<string, unknown>))
    : [];
  const services = Array.isArray(root.services)
    ? root.services
        .filter((s) => asRecord(s))
        .map((s) => normalizeService(asRecord(s) as Record<string, unknown>))
    : [];
  return { version: CATALOG_VERSION, providers, services };
}

/** Contenu du catalogue (jamais `null`). Cache invalidé au mtime du fichier. */
export function loadCatalog(): Catalog {
  const file = getCatalogFile();
  // ── 1) Lecture : un fichier ABSENT est légitime (catalogue vide) ──
  let raw: string;
  let mtimeMs: number;
  try {
    if (!existsSync(file)) {
      cache = null;
      return { ...EMPTY, providers: [], services: [] };
    }
    const stat = statSync(file);
    if (cache && cache.mtimeMs === stat.mtimeMs) return cache.data;
    mtimeMs = stat.mtimeMs;
    raw = readFileSync(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
      cache = null;
      return { ...EMPTY, providers: [], services: [] };
    }
    // Le fichier EXISTE mais est illisible : on ne simule JAMAIS un catalogue
    // vide (une réponse vide est un mensonge, et la mutation suivante
    // écraserait le fichier).
    console.error("[catalog] catalog.json unreadable:", e);
    cache = null;
    throw catalogUnreadable();
  }
  // ── 2) Décodage : erreur de CONTENU → refus explicite (503) ──
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!asRecord(parsed)) throw new Error("catalog.json must contain an object");
    const data = sanitizeCatalog(parsed);
    cache = { mtimeMs, data };
    return data;
  } catch (e) {
    console.error("[catalog] Failed to load catalog.json:", e);
    cache = null;
    throw catalogUnreadable();
  }
}

/**
 * 503 `CATALOG_UNREADABLE` — même patron que `CONFIG_UNREADABLE`
 * (`settings-store.ts`) : un fichier présent mais illisible n'est PAS un
 * catalogue vide. Tant qu'il n'est pas réparé, lecture ET écriture refusent.
 */
function catalogUnreadable(): ApiError {
  return new ApiError(
    503,
    "CATALOG_UNREADABLE",
    "Cannot read catalog.json; restore a valid catalog before continuing (no write was attempted)",
  );
}

/** Répertoire du catalogue (créé si absent, permissions 0700). */
function ensureCatalogDir(): string {
  const dir = path.dirname(getCatalogFile());
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  try {
    chmodSync(dir, 0o700);
  } catch {}
  return dir;
}

/** Écrit le catalogue en ATOMIQUE (tmp + rename), permissions 0600. */
export function saveCatalog(catalog: Catalog): void {
  // ⚠️ Le cache est invalidé AVANT l'écriture (et non après) : si l'écriture
  // échoue, l'objet MUTÉ (référence partagée avec le cache) ne doit jamais
  // rester servi comme s'il avait été persisté — état fantôme.
  cache = null;
  // Refus d'écriture tant que le fichier existant n'est pas sain : lève
  // `CATALOG_UNREADABLE` et n'écrit rien.
  loadCatalog();
  ensureCatalogDir();
  const file = getCatalogFile();
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(catalog, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code ?? "EUNKNOWN";
    throw ApiError.storage(
      `Cannot write "${file}" (${code}). Ensure $SWITCHY_DATA_DIR exists and is writable by Switchy.`,
    );
  } finally {
    cache = null;
  }
}

/** Réinitialise le cache (outil de test). */
export function resetCatalogCache(): void {
  cache = null;
}

/**
 * File d'écriture du catalogue (voir `utils/async-mutex.ts`).
 *
 * Toute mutation « lire → modifier → écrire » passe par ici : deux créations
 * simultanées ne peuvent plus partir du même état lu et perdre l'une des deux.
 */
const catalogMutex = new AsyncMutex();

/**
 * Exécute une mutation du catalogue en série (une seule à la fois).
 * À utiliser DANS les routes : `await runCatalogMutation(() => createProvider(...))`.
 */
export function runCatalogMutation<T>(fn: () => T | Promise<T>): Promise<T> {
  return catalogMutex.run(fn);
}

/** Compteurs exposés par `GET /health` (nombre de fournisseurs et de services). */
export function catalogCounts(): { providers: number; services: number } {
  const catalog = loadCatalog();
  return { providers: catalog.providers.length, services: catalog.services.length };
}

// ── Validation (messages clairs, collecte exhaustive) ──

function requireString(value: unknown, field: string, errors: string[], max = 200): string | null {
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${field}: required, must be a non-empty string`);
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    errors.push(`${field}: must be at most ${max} characters`);
    return null;
  }
  return trimmed;
}

function optionalString(value: unknown, field: string, errors: string[], max = 2000): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    errors.push(`${field}: must be a string`);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length > max) {
    errors.push(`${field}: must be at most ${max} characters`);
    return undefined;
  }
  return trimmed;
}

function requireBoolean(value: unknown, field: string, errors: string[]): boolean | null {
  if (typeof value === "boolean") return value;
  errors.push(`${field}: required, must be a boolean`);
  return null;
}

function requireInteger(
  value: unknown,
  field: string,
  errors: string[],
  bounds: { min: number; max: number },
): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    errors.push(`${field}: required, must be an integer`);
    return null;
  }
  if (value < bounds.min || value > bounds.max) {
    errors.push(`${field}: must be between ${bounds.min} and ${bounds.max}`);
    return null;
  }
  return value;
}

/**
 * Valide `maxConcurrency` (plafond de simultanéité du compte fournisseur).
 * `undefined`/`null`/chaîne vide = NON fourni (défaut global) ; sinon entier
 * ≥ 1. Le `0` est REFUSÉ avec un message explicite : il bloquerait toute la
 * capacité du fournisseur (ancien piège des réservations).
 */
function requireMaxConcurrency(value: unknown, field: string, errors: string[]): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    errors.push(`${field}: must be an integer (simultaneous calls allowed for this provider account)`);
    return null;
  }
  if (value < LIMITS.maxConcurrency.min) {
    errors.push(`${field}: must be at least ${LIMITS.maxConcurrency.min} (0 would disable the provider entirely)`);
    return null;
  }
  if (value > LIMITS.maxConcurrency.max) {
    errors.push(`${field}: must be at most ${LIMITS.maxConcurrency.max}`);
    return null;
  }
  return value;
}

/** Interprète un `maxConcurrency` optionnel : vide → `undefined` (non fourni). */
function optionalMaxConcurrency(value: unknown, field: string, errors: string[]): number | null | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return requireMaxConcurrency(value, field, errors);
}

function requireEnum<T extends string>(
  value: unknown,
  field: string,
  errors: string[],
  allowed: readonly T[],
): T | null {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) return value as T;
  errors.push(`${field}: must be one of ${allowed.join(", ")}`);
  return null;
}

function requireUrl(value: unknown, field: string, errors: string[]): string | null {
  const str = requireString(value, field, errors, 500);
  if (str === null) return null;
  let parsed: URL;
  try {
    parsed = new URL(str);
  } catch {
    errors.push(`${field}: must be a valid absolute URL (e.g. https://provider.example/v1)`);
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    errors.push(`${field}: must use http or https`);
    return null;
  }
  return str;
}

/**
 * Valide une URL ABSOLUE optionnelle (`nativeUrl`, `systemOneUrl`).
 * `undefined`/`null`/chaîne vide = non fourni → `undefined` ; une chaîne non
 * vide doit être une URL absolue http(s), sinon une erreur est ajoutée.
 */
function validateOptionalUrl(value: unknown, field: string, errors: string[]): string | undefined {
  const raw = optionalString(value, field, errors, 500);
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      errors.push(`${field}: must use http or https`);
      return undefined;
    }
    return raw;
  } catch {
    errors.push(`${field}: must be a valid absolute URL`);
    return undefined;
  }
}

/** Valide une étape (principal ou repli) : providerId existant + modèle + réflexion. */
function validateStep(
  value: unknown,
  field: string,
  errors: string[],
  providerIds: Set<string>,
): ServiceStep | null {
  const obj = asRecord(value);
  if (!obj) {
    errors.push(`${field}: required object { providerId, model, reasoning }`);
    return null;
  }
  const providerId = requireString(obj.providerId, `${field}.providerId`, errors, 64);
  if (providerId !== null && !providerIds.has(providerId)) {
    errors.push(`${field}.providerId: unknown provider "${providerId}"`);
  }
  const model = requireString(obj.model, `${field}.model`, errors, 200);
  // ① NORMALISATION À L'ÉCRITURE : une valeur non canonique (« Medium »,
  // « medium », « none », « disabled »…) est ramenée au niveau interne canonique
  // AVANT la validation. Sans cela elle était stockée telle quelle et le relais,
  // qui comparait strictement, l'ignorait EN SILENCE (le `reasoning_effort` du
  // client passait alors tel quel). Hors vocabulaire ⇒ refus franc (inchangé).
  const reasoningRaw: unknown = obj.reasoning ?? "off";
  const reasoningNormalized = typeof reasoningRaw === "string" ? normalizeReasoningLevel(reasoningRaw) : null;
  const reasoning = requireEnum(reasoningNormalized ?? reasoningRaw, `${field}.reasoning`, errors, REASONING_LEVELS);
  // `enabled` est OPTIONNEL et vaut `true` par défaut — à la création comme à la
  // mise à jour : le corps d'un `PUT` envoyé par un client antérieur (sans le
  // champ) ne peut donc jamais éteindre une étape par accident. Une valeur NON
  // booléenne est refusée (booléen strict : `"false"` ≠ `false`).
  const enabledRaw = obj.enabled;
  const enabled = enabledRaw === undefined ? true : requireBoolean(enabledRaw, `${field}.enabled`, errors);
  if (providerId === null || model === null || reasoning === null || enabled === null) return null;
  return { providerId, model, reasoning, enabled };
}

/**
 * Applique la sémantique « keep-if-absent » du champ secret `apiKey` :
 *   - `undefined` ou chaîne vide  → INCHANGÉ ;
 *   - `null`                      → efface la clé (sentinelle explicite) ;
 *   - chaîne non vide             → remplace la clé.
 */
function applyApiKey(target: ProviderRecord, value: unknown, errors: string[]): void {
  if (value === undefined) return;
  if (value === null) {
    delete target.apiKey;
    return;
  }
  if (typeof value !== "string") {
    errors.push("apiKey: must be a string, null to clear");
    return;
  }
  const trimmed = value.trim();
  if (trimmed === "") return; // champ vide = inchangé
  if (trimmed.length > 4000) {
    errors.push("apiKey: must be at most 4000 characters");
    return;
  }
  target.apiKey = trimmed;
}

// ── Vue publique (jamais de secret en clair) ──

export type PublicProvider = Omit<ProviderRecord, "apiKey"> & {
  apiKey: { configured: boolean; preview: string };
};

/** Vue d'un fournisseur pour l'API : la clé devient `{ configured, preview }`. */
export function toPublicProvider(provider: ProviderRecord): PublicProvider {
  const { apiKey, ...rest } = provider;
  return { ...rest, apiKey: { configured: Boolean(apiKey), preview: "••••" } };
}

// ── Fournisseurs : CRUD ──

export function listProviders(): ProviderRecord[] {
  return loadCatalog().providers;
}

export function getProvider(id: string): ProviderRecord | null {
  return loadCatalog().providers.find((p) => p.id === id) ?? null;
}

export function createProvider(input: unknown): ProviderRecord {
  const body = asRecord(input);
  if (!body) throw ApiError.validation(["body must be a JSON object"]);

  const errors: string[] = [];
  const id = requireString(body.id, "id", errors, 64);
  if (id !== null && !ID_PATTERN.test(id)) {
    errors.push("id: must start with a letter/digit and contain only letters, digits, dot, underscore or dash");
  }
  const label = requireString(body.label, "label", errors);
  const type = requireEnum(body.type, "type", errors, PROVIDER_TYPES);
  const baseUrl = requireUrl(body.baseUrl, "baseUrl", errors);
  const nativeUrlRaw = optionalString(body.nativeUrl, "nativeUrl", errors, 500);
  let nativeUrl: string | undefined;
  if (nativeUrlRaw) {
    try {
      new URL(nativeUrlRaw);
      nativeUrl = nativeUrlRaw;
    } catch {
      errors.push("nativeUrl: must be a valid absolute URL");
    }
  }
  const systemOneUrl = validateOptionalUrl(body.systemOneUrl, "systemOneUrl", errors);
  const enabled = body.enabled === undefined ? true : requireBoolean(body.enabled, "enabled", errors);
  const maxConcurrency = optionalMaxConcurrency(body.maxConcurrency, "maxConcurrency", errors);

  if (errors.length > 0) throw ApiError.validation(errors);

  const catalog = loadCatalog();
  if (catalog.providers.some((p) => p.id === id)) {
    throw ApiError.conflict(`provider "${id}" already exists`);
  }

  const now = new Date().toISOString();
  const record: ProviderRecord = {
    id: id as string,
    label: label as string,
    type: type as ProviderType,
    baseUrl: baseUrl as string,
    ...(nativeUrl ? { nativeUrl } : {}),
    ...(systemOneUrl ? { systemOneUrl } : {}),
    ...(typeof maxConcurrency === "number" ? { maxConcurrency } : {}),
    enabled: enabled as boolean,
    createdAt: now,
    updatedAt: now,
  };
  applyApiKey(record, body.apiKey, errors);
  if (errors.length > 0) throw ApiError.validation(errors);

  catalog.providers.push(record);
  saveCatalog(catalog);
  return record;
}

export function updateProvider(id: string, input: unknown): ProviderRecord {
  const body = asRecord(input);
  if (!body) throw ApiError.validation(["body must be a JSON object"]);

  const catalog = loadCatalog();
  const idx = catalog.providers.findIndex((p) => p.id === id);
  if (idx < 0) throw ApiError.notFound(`provider "${id}" not found`);

  const errors: string[] = [];
  if (body.id !== undefined && body.id !== id) {
    errors.push("id: cannot be changed (delete and recreate the provider instead)");
  }

  const current = catalog.providers[idx];
  const next: ProviderRecord = { ...current };

  if (body.label !== undefined) {
    const label = requireString(body.label, "label", errors);
    if (label !== null) next.label = label;
  }
  if (body.type !== undefined) {
    const type = requireEnum(body.type, "type", errors, PROVIDER_TYPES);
    if (type !== null) next.type = type;
  }
  if (body.baseUrl !== undefined) {
    const baseUrl = requireUrl(body.baseUrl, "baseUrl", errors);
    if (baseUrl !== null) next.baseUrl = baseUrl;
  }
  if (body.nativeUrl !== undefined) {
    const raw = optionalString(body.nativeUrl, "nativeUrl", errors, 500);
    if (raw === null || raw === "") delete next.nativeUrl;
    else if (raw !== undefined) {
      try {
        new URL(raw);
        next.nativeUrl = raw;
      } catch {
        errors.push("nativeUrl: must be a valid absolute URL");
      }
    }
  }
  if (body.systemOneUrl !== undefined) {
    // Même sémantique que `nativeUrl` : null/"" efface, une valeur valide remplace.
    if (body.systemOneUrl === null || body.systemOneUrl === "") delete next.systemOneUrl;
    else {
      const raw = validateOptionalUrl(body.systemOneUrl, "systemOneUrl", errors);
      if (raw) next.systemOneUrl = raw;
    }
  }
  if (body.maxConcurrency !== undefined) {
    if (body.maxConcurrency === null || body.maxConcurrency === "") {
      delete next.maxConcurrency; // null/"" = retour au défaut global
    } else {
      const mc = requireMaxConcurrency(body.maxConcurrency, "maxConcurrency", errors);
      if (mc !== null) next.maxConcurrency = mc;
    }
  }
  if (body.enabled !== undefined) {
    const enabled = requireBoolean(body.enabled, "enabled", errors);
    if (enabled !== null) next.enabled = enabled;
  }
  applyApiKey(next, body.apiKey, errors);

  if (errors.length > 0) throw ApiError.validation(errors);

  next.updatedAt = new Date().toISOString();
  catalog.providers[idx] = next;
  saveCatalog(catalog);
  return next;
}

/**
 * Suffixes d'une COPIE de fournisseur : libellé « <source> (copie) »,
 * identifiant « <source>-copie » (puis `-copie-2`, `-copie-3`… si pris).
 * En français, comme le reste de l'interface.
 */
const DUPLICATE_LABEL_SUFFIX = " (copie)";
const DUPLICATE_ID_SUFFIX = "-copie";
const MAX_ID_LENGTH = 64;
const MAX_LABEL_LENGTH = 200;

/** Libellé de la copie : source + « (copie) », borné à 200 caractères. */
function duplicateLabelOf(label: string): string {
  const room = MAX_LABEL_LENGTH - DUPLICATE_LABEL_SUFFIX.length;
  const base = label.length > room ? label.slice(0, room).trimEnd() : label;
  return `${base || "fournisseur"}${DUPLICATE_LABEL_SUFFIX}`;
}

/**
 * Identifiant LIBRE pour la copie (aucune collision possible) : `ID_PATTERN` est
 * respecté (la source le respecte déjà, le suffixe n'ajoute que `[a-z0-9-]`) et
 * la longueur reste ≤ 64 — la base est tronquée et les séparateurs de fin
 * retirés pour ne jamais produire `foo--copie` ni un id invalide.
 */
function duplicateIdOf(sourceId: string, isTaken: (id: string) => boolean): string {
  for (let n = 1; n <= 1000; n++) {
    const suffix = n === 1 ? DUPLICATE_ID_SUFFIX : `${DUPLICATE_ID_SUFFIX}-${n}`;
    const base = sourceId
      .slice(0, MAX_ID_LENGTH - suffix.length)
      .replace(/[._-]+$/, "");
    const candidate = `${base || "provider"}${suffix}`;
    if (ID_PATTERN.test(candidate) && !isTaken(candidate)) return candidate;
  }
  throw ApiError.conflict(`cannot generate a free id for a copy of "${sourceId}"`);
}

/**
 * Champs acceptés en SURCHARGE au moment de dupliquer (liste blanche).
 *
 * ⚠️ `apiKey` n'y est PAS : la clé de la source est recopiée telle quelle et
 * n'est jamais demandée ni réaffichée. Pour changer une clé, on édite ensuite
 * la copie (`PUT /api/providers/:id`).
 */
export const DUPLICATE_OVERRIDE_FIELDS = [
  "id",
  "label",
  "type",
  "baseUrl",
  "nativeUrl",
  "systemOneUrl",
  "maxConcurrency",
  "enabled",
] as const;

/**
 * Duplique un fournisseur CÔTÉ SERVEUR — la clé d'API est copiée sans jamais
 * être exposée (elle reste `apiKey` en base, `toPublicProvider` la masque).
 *
 * COPIÉ : `apiKey`, `type`, `baseUrl`, `nativeUrl`, `systemOneUrl`,
 * `maxConcurrency`, `enabled` (donc exactement ce qu'il est fastidieux de
 * ressaisir au boulot). RÉINITIALISÉ : `id` (neuf, libre, ou la surcharge
 * fournie), `label` (source + « (copie) », ou la surcharge fournie),
 * `createdAt`/`updatedAt` (maintenant).
 *
 * `overrides` (facultatif) : `{ type, label, baseUrl, … }` — liste blanche
 * validée par les MÊMES règles que la création (type inconnu ⇒ 400, URL
 * invalide ⇒ 400, id déjà pris ⇒ 409). Le TYPE de la copie peut donc différer
 * de celui de la source (ex. copie en `openai-responses`) sans toucher à la
 * source, dont le type reste immuable en édition.
 *
 * Le fournisseur SOURCE n'est pas touché : la copie est un enregistrement
 * distinct, poussé à la fin de la liste.
 */
export function duplicateProvider(id: string, overrides?: unknown): ProviderRecord {
  const catalog = loadCatalog();
  const source = catalog.providers.find((p) => p.id === id);
  if (!source) throw ApiError.notFound(`provider "${id}" not found`);

  const input = overrides === undefined || overrides === null ? {} : asRecord(overrides);
  if (!input) throw ApiError.validation(["body must be a JSON object"]);

  const allowed = new Set<string>(DUPLICATE_OVERRIDE_FIELDS);
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      errors.push(
        `${key}: not allowed when duplicating (allowed: ${DUPLICATE_OVERRIDE_FIELDS.join(", ")})`,
      );
    }
  }

  const taken = (candidate: string): boolean => catalog.providers.some((p) => p.id === candidate);
  let newId = duplicateIdOf(id, taken);
  if (input.id !== undefined) {
    const wanted = requireString(input.id, "id", errors, MAX_ID_LENGTH);
    if (wanted !== null) {
      if (!ID_PATTERN.test(wanted)) {
        errors.push(
          "id: must start with a letter/digit and contain only letters, digits, dot, underscore or dash",
        );
      } else {
        newId = wanted;
      }
    }
  }

  const now = new Date().toISOString();
  const copy: ProviderRecord = {
    ...source,
    id: newId,
    label: duplicateLabelOf(source.label),
    createdAt: now,
    updatedAt: now,
  };

  if (input.label !== undefined) {
    const label = requireString(input.label, "label", errors, MAX_LABEL_LENGTH);
    if (label !== null) copy.label = label;
  }
  if (input.type !== undefined) {
    const type = requireEnum(input.type, "type", errors, PROVIDER_TYPES);
    if (type !== null) copy.type = type;
  }
  if (input.baseUrl !== undefined) {
    const baseUrl = requireUrl(input.baseUrl, "baseUrl", errors);
    if (baseUrl !== null) copy.baseUrl = baseUrl;
  }
  if (input.nativeUrl !== undefined) {
    if (input.nativeUrl === null || input.nativeUrl === "") delete copy.nativeUrl;
    else {
      const raw = optionalString(input.nativeUrl, "nativeUrl", errors, 500);
      if (raw) {
        try {
          new URL(raw);
          copy.nativeUrl = raw;
        } catch {
          errors.push("nativeUrl: must be a valid absolute URL");
        }
      }
    }
  }
  if (input.systemOneUrl !== undefined) {
    // Même sémantique que `nativeUrl` : null/"" efface, une valeur valide remplace.
    if (input.systemOneUrl === null || input.systemOneUrl === "") delete copy.systemOneUrl;
    else {
      const raw = validateOptionalUrl(input.systemOneUrl, "systemOneUrl", errors);
      if (raw) copy.systemOneUrl = raw;
    }
  }
  if (input.maxConcurrency !== undefined) {
    if (input.maxConcurrency === null || input.maxConcurrency === "") {
      delete copy.maxConcurrency; // null/"" = retour au défaut global
    } else {
      const mc = requireMaxConcurrency(input.maxConcurrency, "maxConcurrency", errors);
      if (mc !== null) copy.maxConcurrency = mc;
    }
  }
  if (input.enabled !== undefined) {
    const enabled = requireBoolean(input.enabled, "enabled", errors);
    if (enabled !== null) copy.enabled = enabled;
  }

  if (errors.length > 0) throw ApiError.validation(errors);
  if (taken(copy.id)) throw ApiError.conflict(`provider "${copy.id}" already exists`);

  catalog.providers.push(copy);
  saveCatalog(catalog);
  return copy;
}

export function deleteProvider(id: string): void {
  const catalog = loadCatalog();
  const idx = catalog.providers.findIndex((p) => p.id === id);
  if (idx < 0) throw ApiError.notFound(`provider "${id}" not found`);

  const using = catalog.services.filter(
    (s) => s.principal.providerId === id || s.fallbacks.some((f) => f.providerId === id),
  );
  if (using.length > 0) {
    throw ApiError.conflict(
      `provider "${id}" is still used by service(s): ${using.map((s) => s.name).join(", ")}`,
    );
  }

  catalog.providers.splice(idx, 1);
  saveCatalog(catalog);
}

// ── Services : CRUD ──

export function listServices(): ServiceRecord[] {
  return loadCatalog().services;
}

export function getService(name: string): ServiceRecord | null {
  return loadCatalog().services.find((s) => s.name === name) ?? null;
}

/** Valide le corps commun d'un service ; `mustExist` = nom déjà pris interdit. */
function validateServiceBody(
  body: Record<string, unknown>,
  errors: string[],
  providerIds: Set<string>,
  mustExist: boolean,
  currentName: string,
): {
  name?: string;
  description?: string;
  principal?: ServiceStep;
  fallbacks?: ServiceStep[];
  contextWindow?: number;
  maxOutputTokens?: number;
  /** `null` = effacement explicite de la déclaration (« non déclaré »). */
  vision?: boolean | null;
  prioritaire?: boolean;
  rolling?: boolean;
  enabled?: boolean;
} {
  const out: ReturnType<typeof validateServiceBody> = {};

  if (body.name !== undefined || mustExist) {
    const name = requireString(body.name ?? currentName, "name", errors, 63);
    if (name !== null) {
      if (!NAME_PATTERN.test(name)) {
        errors.push(
          "name: must start with a letter/digit and contain only letters, digits, dot, underscore, dash or space",
        );
      } else {
        out.name = name;
      }
    }
  }
  if (body.description !== undefined || mustExist) {
    const description = optionalString(body.description ?? "", "description", errors, 2000);
    if (typeof description === "string") out.description = description;
  }

  const principalRaw = mustExist ? body.principal : body.principal;
  if (principalRaw !== undefined) {
    const principal = validateStep(principalRaw, "principal", errors, providerIds);
    if (principal !== null) out.principal = principal;
  } else if (mustExist) {
    errors.push("principal: required");
  }

  if (body.fallbacks !== undefined) {
    if (!Array.isArray(body.fallbacks)) {
      errors.push("fallbacks: must be an array");
    } else if (body.fallbacks.length > LIMITS.maxFallbacks) {
      errors.push(`fallbacks: at most ${LIMITS.maxFallbacks} entries`);
    } else {
      const fallbacks: ServiceStep[] = [];
      body.fallbacks.forEach((raw, i) => {
        const step = validateStep(raw, `fallbacks[${i}]`, errors, providerIds);
        if (step !== null) fallbacks.push(step);
      });
      out.fallbacks = fallbacks;
    }
  }

  if (body.contextWindow !== undefined || mustExist) {
    const contextWindow = requireInteger(body.contextWindow, "contextWindow", errors, LIMITS.contextWindow);
    if (contextWindow !== null) out.contextWindow = contextWindow;
  }
  if (body.maxOutputTokens !== undefined || mustExist) {
    const maxOutputTokens = requireInteger(body.maxOutputTokens, "maxOutputTokens", errors, LIMITS.maxOutputTokens);
    if (maxOutputTokens !== null) out.maxOutputTokens = maxOutputTokens;
  }
  if (body.vision !== undefined) {
    if (body.vision === null) {
      // Sentinelle explicite : le service redevient « vision non déclarée ».
      out.vision = null;
    } else {
      const vision = requireBoolean(body.vision, "vision", errors);
      if (vision !== null) out.vision = vision;
    }
  }
  if (body.prioritaire !== undefined || mustExist) {
    const prioritaire = requireBoolean(body.prioritaire ?? false, "prioritaire", errors);
    if (prioritaire !== null) out.prioritaire = prioritaire;
  }
  if (body.rolling !== undefined || mustExist) {
    const rolling = requireBoolean(body.rolling ?? false, "rolling", errors);
    if (rolling !== null) out.rolling = rolling;
  }
  if (body.enabled !== undefined || mustExist) {
    const enabled = requireBoolean(body.enabled ?? true, "enabled", errors);
    if (enabled !== null) out.enabled = enabled;
  }

  return out;
}

export function createService(input: unknown): ServiceRecord {
  const body = asRecord(input);
  if (!body) throw ApiError.validation(["body must be a JSON object"]);

  const catalog = loadCatalog();
  const providerIds = new Set(catalog.providers.map((p) => p.id));
  const errors: string[] = [];
  const parsed = validateServiceBody(body, errors, providerIds, true, "");
  if (errors.length > 0) throw ApiError.validation(errors);

  const name = parsed.name as string;
  if (catalog.services.some((s) => s.name === name)) {
    throw ApiError.conflict(`service "${name}" already exists`);
  }

  const now = new Date().toISOString();
  const record: ServiceRecord = {
    name,
    description: parsed.description ?? "",
    principal: parsed.principal as ServiceStep,
    fallbacks: parsed.fallbacks ?? [],
    contextWindow: parsed.contextWindow as number,
    maxOutputTokens: parsed.maxOutputTokens as number,
    // Absente (ou `null`) = NON DÉCLARÉE : on n'écrit pas `vision: false`.
    ...(typeof parsed.vision === "boolean" ? { vision: parsed.vision } : {}),
    prioritaire: parsed.prioritaire ?? false,
    rolling: parsed.rolling ?? false,
    enabled: parsed.enabled ?? true,
    createdAt: now,
    updatedAt: now,
  };
  catalog.services.push(record);
  saveCatalog(catalog);
  return record;
}

export function updateService(name: string, input: unknown): ServiceRecord {
  const body = asRecord(input);
  if (!body) throw ApiError.validation(["body must be a JSON object"]);

  const catalog = loadCatalog();
  const idx = catalog.services.findIndex((s) => s.name === name);
  if (idx < 0) throw ApiError.notFound(`service "${name}" not found`);

  const providerIds = new Set(catalog.providers.map((p) => p.id));
  const errors: string[] = [];
  const parsed = validateServiceBody(body, errors, providerIds, false, name);

  const current = catalog.services[idx];
  const next: ServiceRecord = { ...current };
  if (parsed.name !== undefined && parsed.name !== name) {
    if (catalog.services.some((s) => s.name === parsed.name)) {
      errors.push(`name: service "${parsed.name}" already exists`);
    }
  }
  if (errors.length > 0) throw ApiError.validation(errors);

  if (parsed.name !== undefined) next.name = parsed.name;
  if (parsed.description !== undefined) next.description = parsed.description;
  if (parsed.principal !== undefined) next.principal = parsed.principal;
  if (parsed.fallbacks !== undefined) next.fallbacks = parsed.fallbacks;
  if (parsed.contextWindow !== undefined) next.contextWindow = parsed.contextWindow;
  if (parsed.maxOutputTokens !== undefined) next.maxOutputTokens = parsed.maxOutputTokens;
  if (parsed.vision === null) delete next.vision;
  else if (parsed.vision !== undefined) next.vision = parsed.vision;
  if (parsed.prioritaire !== undefined) next.prioritaire = parsed.prioritaire;
  if (parsed.rolling !== undefined) next.rolling = parsed.rolling;
  if (parsed.enabled !== undefined) next.enabled = parsed.enabled;

  next.updatedAt = new Date().toISOString();
  catalog.services[idx] = next;
  saveCatalog(catalog);
  return next;
}

/**
 * RENOMMAGE d'un service — le NOM est l'IDENTIFIANT que les clients envoient
 * (`model: "Deepseek-Slow"` sur `/v1/chat/completions` et `/v1/responses`,
 * `GET /v1/models/:id`) : c'est la SEULE chose qui change ici. Étapes,
 * capacités, `prioritaire`, `rolling`, `enabled` et `createdAt` sont intacts
 * (l'ordre dans le catalogue aussi) ; seul `updatedAt` est touché.
 *
 * Corps : `{ name }` — liste blanche (`name` seul ; un autre champ ⇒ 400).
 *   - service inconnu              ⇒ 404 `NOT_FOUND` ;
 *   - nom invalide (`NAME_PATTERN`) ⇒ 400 `VALIDATION_ERROR` (mêmes règles que
 *     la création : pas de parenthèses, 63 caractères max) ;
 *   - nom DÉJÀ pris                ⇒ 409 `CONFLICT` (aucun écrasement) ;
 *   - nom IDENTIQUE à l'actuel     ⇒ 200, aucun changement (idempotent).
 *
 * ⚠️ L'HISTORIQUE D'APPELS n'est PAS migré : `calls-log` enregistre le nom du
 * service À CHAQUE appel (`service`) — l'activité d'avant et d'après le
 * renommage forme deux séries distinctes dans le tableau de bord.
 * ⚠️ Rien d'autre ne référence un service PAR SON NOM côté serveur : les
 * niveaux de réflexion appris sont indexés `provider|model`, la clé d'affinité
 * porte sur le fournisseur, les étapes portent `providerId`. Seuls les CLIENTS
 * (Pi-Web, Yuki…) envoient le nom comme `model` : à eux de suivre.
 */
export function renameService(name: string, input: unknown): ServiceRecord {
  const body = asRecord(input);
  if (!body) throw ApiError.validation(["body must be a JSON object"]);

  const catalog = loadCatalog();
  const idx = catalog.services.findIndex((s) => s.name === name);
  if (idx < 0) throw ApiError.notFound(`service "${name}" not found`);

  const errors: string[] = [];
  for (const key of Object.keys(body)) {
    if (key !== "name") errors.push(`${key}: not allowed when renaming (allowed: name)`);
  }
  // MÊMES règles que la création / la mise à jour : motif, longueur, message.
  // `""` quand le champ manque → « name: required, must be a non-empty string ».
  const parsed = validateServiceBody(
    { name: body.name === undefined ? "" : body.name },
    errors,
    new Set<string>(),
    false,
    name,
  );
  if (errors.length > 0) throw ApiError.validation(errors);

  const newName = parsed.name as string;
  const current = catalog.services[idx];
  // Renommer vers le nom ACTUEL n'est pas une erreur, mais ne change rien
  // (aucune écriture disque, `updatedAt` intact).
  if (newName === name) return current;
  if (catalog.services.some((s) => s.name === newName)) {
    throw ApiError.conflict(`service "${newName}" already exists`);
  }

  const next: ServiceRecord = { ...current, name: newName, updatedAt: new Date().toISOString() };
  catalog.services[idx] = next;
  saveCatalog(catalog);
  return next;
}

export function deleteService(name: string): void {
  const catalog = loadCatalog();
  const idx = catalog.services.findIndex((s) => s.name === name);
  if (idx < 0) throw ApiError.notFound(`service "${name}" not found`);
  catalog.services.splice(idx, 1);
  saveCatalog(catalog);
}

// ── Duplication d'un service ──

/**
 * Suffixe du NOM d'une copie de service : « <source>-copie », puis
 * `-copie-2`, `-copie-3`… si pris.
 *
 * ⚠️ PAS de parenthèses (contrairement au LIBELLÉ d'un fournisseur, qui est
 * libre) : le nom d'un service suit `NAME_PATTERN` (lettres, chiffres, espace,
 * point, souligné, tiret) — « (copie) » serait refusé à la validation.
 */
const DUPLICATE_SERVICE_SUFFIX = "-copie";

/**
 * Nom LIBRE pour la copie d'un service (aucune collision possible) :
 * `NAME_PATTERN` est respecté (la source le respecte déjà, le suffixe n'ajoute
 * que `[a-z0-9-]`) et la longueur reste ≤ 63 — la base est tronquée et les
 * séparateurs de fin retirés pour ne jamais produire `foo -copie`.
 */
function duplicateServiceNameOf(sourceName: string, isTaken: (name: string) => boolean): string {
  for (let n = 1; n <= 1000; n++) {
    const suffix = n === 1 ? DUPLICATE_SERVICE_SUFFIX : `${DUPLICATE_SERVICE_SUFFIX}-${n}`;
    const base = sourceName.slice(0, MAX_SERVICE_NAME_LENGTH - suffix.length).replace(/[ ._-]+$/, "");
    const candidate = `${base || "service"}${suffix}`;
    if (NAME_PATTERN.test(candidate) && !isTaken(candidate)) return candidate;
  }
  throw ApiError.conflict(`cannot generate a free name for a copy of "${sourceName}"`);
}

/**
 * Champs acceptés en SURCHARGE au moment de dupliquer un service (liste
 * blanche). Aucun secret : un service n'en porte pas (contrairement à un
 * fournisseur). Un champ hors liste (ex. `createdAt`, `__proto__`) → 400.
 */
export const DUPLICATE_SERVICE_OVERRIDE_FIELDS = [
  "name",
  "description",
  "principal",
  "fallbacks",
  "contextWindow",
  "maxOutputTokens",
  "vision",
  "prioritaire",
  "rolling",
  "enabled",
] as const;

/**
 * Duplique un service CÔTÉ SERVEUR : la copie reprend la DÉFINITION COMPLÈTE de
 * la source (étapes `principal`/`fallbacks` avec provider, modèle, réflexion,
 * `enabled` par étape, capacités, `vision` tri-état, `prioritaire`, `rolling`,
 * `enabled`).
 *
 * RÉINITIALISÉ : `name` (neuf, libre → « <source>-copie », ou la surcharge
 * fournie), `createdAt`/`updatedAt` (maintenant).
 *
 * `overrides` (facultatif) : surcharges validées par les MÊMES règles que la
 * création (`validateServiceBody`) — nom invalide ⇒ 400, nom déjà pris ⇒ 400,
 * fournisseur inconnu dans une étape ⇒ 400, capacités hors bornes ⇒ 400.
 *
 * Le service SOURCE n'est pas touché : la copie est un enregistrement distinct
 * (étapes recopiées, aucune référence partagée), poussé à la fin de la liste.
 */
export function duplicateService(name: string, overrides?: unknown): ServiceRecord {
  const catalog = loadCatalog();
  const source = catalog.services.find((s) => s.name === name);
  if (!source) throw ApiError.notFound(`service "${name}" not found`);

  const input = overrides === undefined || overrides === null ? {} : asRecord(overrides);
  if (!input) throw ApiError.validation(["body must be a JSON object"]);

  const allowed = new Set<string>(DUPLICATE_SERVICE_OVERRIDE_FIELDS);
  const errors: string[] = [];
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) {
      errors.push(
        `${key}: not allowed when duplicating (allowed: ${DUPLICATE_SERVICE_OVERRIDE_FIELDS.join(", ")})`,
      );
    }
  }

  const taken = (candidate: string): boolean => catalog.services.some((s) => s.name === candidate);
  let newName = duplicateServiceNameOf(source.name, taken);
  if (input.name !== undefined) {
    const wanted = requireString(input.name, "name", errors, MAX_SERVICE_NAME_LENGTH);
    if (wanted !== null) {
      if (!NAME_PATTERN.test(wanted)) {
        errors.push(
          "name: must start with a letter/digit and contain only letters, digits, dot, underscore, dash or space",
        );
      } else {
        newName = wanted;
      }
    }
  }

  // Copie PROFONDE des étapes avant surcharge : la copie ne partage aucune
  // référence avec la source ni avec l'objet en cache.
  const copy: ServiceRecord = {
    ...source,
    name: newName,
    principal: { ...source.principal },
    fallbacks: (source.fallbacks ?? []).map((step) => ({ ...step })),
  };

  // Les surcharges sont validées par les MÊMES règles que la création : la
  // source fournit tout champ omis (`mustExist`), le corps ne change que ce
  // qu'il nomme.
  const providerIds = new Set(catalog.providers.map((p) => p.id));
  const merged: Record<string, unknown> = { ...copy, ...input, name: newName };
  const parsed = validateServiceBody(merged, errors, providerIds, true, newName);
  if (errors.length > 0) throw ApiError.validation(errors);
  if (taken(newName)) throw ApiError.conflict(`service "${newName}" already exists`);

  const now = new Date().toISOString();
  const record: ServiceRecord = {
    name: newName,
    description: parsed.description ?? "",
    principal: parsed.principal as ServiceStep,
    fallbacks: parsed.fallbacks ?? [],
    contextWindow: parsed.contextWindow as number,
    maxOutputTokens: parsed.maxOutputTokens as number,
    // Absente (ou `null`) = NON DÉCLARÉE : on n'écrit pas `vision: false`.
    ...(typeof parsed.vision === "boolean" ? { vision: parsed.vision } : {}),
    prioritaire: parsed.prioritaire ?? false,
    rolling: parsed.rolling ?? false,
    enabled: parsed.enabled ?? true,
    createdAt: now,
    updatedAt: now,
  };

  catalog.services.push(record);
  saveCatalog(catalog);
  return record;
}
