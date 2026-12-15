/**
 * Mémoire des niveaux de réflexion **DÉTECTÉS / APPRIS** pour un couple
 * fournisseur/modèle — consultée de façon SYNCHRONE par le relais (`relay.ts`)
 * au moment de poser `reasoning_effort` (correctif ② : ne jamais imposer une
 * valeur refusée par le modèle QUAND ON LA CONNAÎT), et par la découverte des
 * modèles (`model-catalog.ts`, liste ET détail).
 *
 * ⚠️ Module SÉPARÉ à dessein : `model-catalog.ts` importe `routes/native.js`,
 * qui importe `relay.ts`. Mettre cette mémoire dans `model-catalog.ts` créerait
 * un cycle d'imports `relay → model-catalog → native → relay`. Ici, personne
 * n'importe le relais : la dépendance est unidirectionnelle
 * (`model-catalog` écrit, `relay` lit).
 *
 * ⚠️ SÉMANTIQUE : cette mémoire ne contient QUE des listes RÉELLEMENT DÉTECTÉES
 * (déclarées par le fournisseur : `effort.supported_levels` d'une liste
 * `/models`, ou `detected: true` d'un détail de modèle) ou APPRISES d'un 400 qui
 * liste les valeurs supportées (`relay.ts`). La liste « standard » (qui contient
 * `off` sans qu'on sache si le modèle l'accepte) n'y entre JAMAIS : une liste
 * inconnue ⇒ `null` ⇒ le relais n'applique AUCUNE contrainte.
 *
 * ── Persistance (⚠️ DURABLE, plus seulement 10 min en mémoire) ───────────────
 * Les entrées sont écrites dans `$SWITCHY_DATA_DIR/learned-reasoning-levels.json`
 * (surchargeable par `SWITCHY_LEARNED_LEVELS_FILE`), en ATOMIQUE (tmp + rename,
 * 0600, répertoire 0700) — même mécanisme que `catalog.json` / `switchy-keys.json`.
 * Le fichier est relu au démarrage (`loadLearnedReasoningLevels`, appelé par
 * `index.ts`) et à chaque fois que son mtime change (donc aussi après un
 * redémarrage, sans dépendre du boot).
 *
 * ⚠️ TOLÉRANCE OBLIGATOIRE : ce fichier est un CACHE d'apprentissage, jamais une
 * source de vérité. Absent, illisible, tronqué, corrompu, répertoire en
 * lecture seule — AUCUN de ces cas ne doit faire échouer un appel LLM ni une
 * lecture de modèle : on ignore l'entrée (liste « inconnue ») et on continue.
 *
 * ⚠️ CLÉ D'ENTRÉE : `provider.id | model | baseUrl | nativeUrl | empreinte(clé)`.
 * Une ROTATION DE CLÉ ou un CHANGEMENT de `baseUrl`/`nativeUrl` invalide donc
 * l'entrée (comportement historique, conservé).
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ProviderRecord, ReasoningLevel } from "../catalog-store.js";
import { getLearnedReasoningLevelsFile } from "../config.js";
import { isReasoningLevel } from "./reasoning.js";

/**
 * Durée de vie d'une entrée apprise — 30 JOURS, décision assumée :
 *   - elle survit à un redémarrage ET à des semaines d'exploitation (une liste
 *     de niveaux ne change pas d'un jour à l'autre) ;
 *   - elle n'est PAS éternelle : une passerelle mise à jour ne laisse pas une
 *     liste périmée servir indéfiniment (au-delà, retour honnête à la liste
 *     standard + `detected: false`, jusqu'à la prochaine détection) ;
 *   - une nouvelle détection (`/models`) ou un nouveau 400 (« supported
 *     values ») RÉÉCRIT l'entrée avec une échéance neuve : la re-validation est
 *     ainsi permanente, sans balayage périodique à inventer.
 * Une entrée est de plus immédiatement invalidée si la clé du fournisseur
 * tourne ou si son `baseUrl`/`nativeUrl` change (la clé d'entrée change).
 */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Version du format du fichier (un futur format pourra migrer sans casser). */
const FILE_VERSION = 1;

interface KnownLevels {
  expiresAt: number;
  levels: ReasoningLevel[];
}

const known = new Map<string, KnownLevels>();

/**
 * Marqueur de ce qui a été lu sur disque : permet de ne relire le fichier que
 * lorsqu'il a changé (chemin ou mtime) — un `statSync` par lecture, comme
 * `catalog-store.loadCatalog`.
 */
let loadedFile: string | null = null;
let loadedMtimeMs = -1;

/**
 * Empreinte courte et NON RÉVERSIBLE de la clé du fournisseur : sert seulement
 * à INVALIDER la mémoire quand la clé change (rotation = autre compte, autres
 * modèles). ⚠️ Jamais la clé elle-même — 8 caractères hexadécimaux d'un
 * condensat, inexploitables pour retrouver le secret.
 */
function keyFingerprint(apiKey: string | null | undefined): string {
  if (!apiKey) return "nokey";
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 8);
}

function cacheKey(provider: ProviderRecord, model: string): string {
  return `${provider.id}|${model}|${provider.baseUrl ?? ""}|${provider.nativeUrl ?? ""}|${keyFingerprint(provider.apiKey)}`;
}

// ── Persistance ──

/** Format écrit sur disque : `{ version, entries: { "<clé>": { levels, expiresAt } } }`. */
function serialize(): string {
  const now = Date.now();
  const entries: Record<string, KnownLevels> = {};
  for (const [key, entry] of known) {
    if (entry.expiresAt <= now) continue; // purge à l'écriture : le fichier reste borné
    entries[key] = { levels: entry.levels, expiresAt: entry.expiresAt };
  }
  return JSON.stringify({ version: FILE_VERSION, entries }, null, 2);
}

/**
 * Écrit la mémoire sur disque en ATOMIQUE (tmp + rename, 0600, répertoire 0700).
 * ⚠️ N'échoue JAMAIS bruyamment : un disque plein ou un répertoire non
 * inscriptible ne doit pas casser l'appel LLM en cours — la mémoire de processus
 * reste utilisable, seule la durabilité est perdue.
 */
function persist(): void {
  try {
    const file = getLearnedReasoningLevelsFile();
    const dir = path.dirname(file);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    try {
      chmodSync(dir, 0o700);
    } catch {}
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, serialize(), { mode: 0o600 });
    renameSync(tmp, file);
    // Le mtime que NOUS venons d'écrire est mémorisé : sans cela la lecture
    // suivante croirait à une modification externe et relirait le fichier.
    try {
      loadedFile = file;
      loadedMtimeMs = statSync(file).mtimeMs;
    } catch {
      loadedFile = null;
      loadedMtimeMs = -1;
    }
  } catch (e) {
    console.error("[detected-levels] cannot persist learned reasoning levels:", e);
  }
}

/**
 * Relit le fichier et remplace la mémoire de processus par son contenu.
 * ⚠️ Fichier absent / illisible / JSON invalide / structure inattendue ⇒
 * mémoire vidée, AUCUNE exception : ce fichier est un cache, pas une vérité.
 */
function readFromDisk(): void {
  known.clear();
  const file = getLearnedReasoningLevelsFile();
  let raw: string;
  let mtimeMs: number;
  try {
    if (!existsSync(file)) {
      loadedFile = file;
      loadedMtimeMs = -1;
      return;
    }
    const stat = statSync(file);
    mtimeMs = stat.mtimeMs;
    raw = readFileSync(file, "utf-8");
  } catch (e) {
    console.error("[detected-levels] cannot read learned reasoning levels file — ignored:", e);
    loadedFile = null;
    loadedMtimeMs = -1;
    return;
  }
  // Le mtime est mémorisé MÊME en cas de contenu invalide : un fichier corrompu
  // n'est pas réanalysé (ni journalisé) à chaque requête.
  loadedFile = file;
  loadedMtimeMs = mtimeMs;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.error("[detected-levels] learned reasoning levels file is not valid JSON — ignored:", e);
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
  const entries = (parsed as { entries?: unknown }).entries;
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return;
  const now = Date.now();
  for (const [key, value] of Object.entries(entries as Record<string, unknown>)) {
    if (typeof key !== "string" || key === "") continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as { levels?: unknown; expiresAt?: unknown };
    if (typeof entry.expiresAt !== "number" || !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) continue;
    if (!Array.isArray(entry.levels)) continue;
    const levels: ReasoningLevel[] = [];
    for (const raw of entry.levels) {
      // Vocabulaire STRICT : une valeur non canonique ou inconnue est ignorée
      // (jamais « réparée » en un niveau que le fournisseur n'a pas annoncé).
      if (isReasoningLevel(raw) && !levels.includes(raw)) levels.push(raw);
    }
    if (levels.length === 0) continue;
    known.set(key, { expiresAt: entry.expiresAt, levels });
  }
}

/** Relit le fichier si son chemin ou son mtime a changé depuis la dernière lecture. */
function ensureLoaded(): void {
  const file = getLearnedReasoningLevelsFile();
  let mtimeMs = -1;
  try {
    if (existsSync(file)) mtimeMs = statSync(file).mtimeMs;
  } catch {
    mtimeMs = -1;
  }
  if (loadedFile === file && loadedMtimeMs === mtimeMs) return;
  readFromDisk();
}

/**
 * Charge les entrées APPRISES depuis le disque — appelé au DÉMARRAGE
 * (`index.ts`) pour que la mémoire soit peuplée avant la première requête, et
 * utilisable par les tests pour simuler un redémarrage. Renvoie le nombre
 * d'entrées valides chargées. Ne lève jamais.
 */
export function loadLearnedReasoningLevels(): number {
  readFromDisk();
  return known.size;
}

// ── API mémoire ──

/** Enregistre des niveaux DÉTECTÉS/APPRIS (liste vide ignorée : rien à retenir). */
export function rememberDetectedReasoningLevels(
  provider: ProviderRecord,
  model: string,
  levels: readonly ReasoningLevel[] | null | undefined,
): void {
  if (!levels || levels.length === 0) return;
  ensureLoaded();
  const now = Date.now();
  for (const [existingKey, existing] of known) {
    if (existing.expiresAt <= now) known.delete(existingKey);
  }
  const key = cacheKey(provider, model);
  known.set(key, { expiresAt: now + TTL_MS, levels: [...levels] });
  persist();
}

/**
 * Niveaux supportés CONNUS pour ce modèle, ou `null` si on ne sait rien.
 * `null` ⇒ le relais n'impose aucune contrainte (comportement historique).
 */
export function detectedReasoningLevels(provider: ProviderRecord, model: string): ReasoningLevel[] | null {
  ensureLoaded();
  const key = cacheKey(provider, model);
  const entry = known.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    known.delete(key);
    return null;
  }
  return entry.levels;
}

/**
 * Vide la mémoire ET oublie le fichier lu (outil de test, appelé par
 * `resetModelCatalogCache`) : la prochaine lecture relit le disque, ce qui rend
 * un « redémarrage » simulable sans recharger le module.
 */
export function resetDetectedReasoningLevels(): void {
  known.clear();
  loadedFile = null;
  loadedMtimeMs = -1;
}
