/**
 * Mémoire des niveaux de réflexion **DÉTECTÉS** pour un couple fournisseur/modèle
 * — consultée de façon SYNCHRONE par le relais (`relay.ts`) au moment de poser
 * `reasoning_effort` (correctif ② : ne jamais imposer une valeur refusée par le
 * modèle QUAND ON LA CONNAÎT).
 *
 * ⚠️ Module SÉPARÉ à dessein : `model-catalog.ts` importe `routes/native.js`,
 * qui importe `relay.ts`. Mettre cette mémoire dans `model-catalog.ts` créerait
 * un cycle d'imports `relay → model-catalog → native → relay`. Ici, personne
 * n'importe le relais : la dépendance est unidirectionnelle
 * (`model-catalog` écrit, `relay` lit).
 *
 * ⚠️ SÉMANTIQUE : cette mémoire ne contient QUE des listes RÉELLEMENT DÉTECTÉES
 * (déclarées par le fournisseur : `effort.supported_levels` d'une liste
 * `/models`, ou `detected: true` d'un détail de modèle). La liste « standard »
 * (qui contient `off` sans qu'on sache si le modèle l'accepte) n'y entre JAMAIS :
 * une liste inconnue ⇒ `null` ⇒ le relais n'applique AUCUNE contrainte.
 */
import { createHash } from "node:crypto";
import type { ProviderRecord, ReasoningLevel } from "../catalog-store.js";

/**
 * Durée de vie de la mémoire — plus longue que le cache d'AFFICHAGE de la
 * découverte (30 s) : un niveau déclaré par un fournisseur ne change pas d'une
 * minute à l'autre, et le relais doit le connaître sans réinterroger `/models`
 * sur le chemin chaud d'une requête.
 */
const TTL_MS = 10 * 60_000;

interface KnownLevels {
  expiresAt: number;
  levels: ReasoningLevel[];
}

const known = new Map<string, KnownLevels>();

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

/** Enregistre des niveaux DÉTECTÉS (liste vide ignorée : rien à retenir). */
export function rememberDetectedReasoningLevels(
  provider: ProviderRecord,
  model: string,
  levels: readonly ReasoningLevel[] | null | undefined,
): void {
  if (!levels || levels.length === 0) return;
  const now = Date.now();
  for (const [existingKey, existing] of known) {
    if (existing.expiresAt <= now) known.delete(existingKey);
  }
  known.set(cacheKey(provider, model), { expiresAt: now + TTL_MS, levels: [...levels] });
}

/**
 * Niveaux supportés CONNUS pour ce modèle, ou `null` si on ne sait rien.
 * `null` ⇒ le relais n'impose aucune contrainte (comportement historique).
 */
export function detectedReasoningLevels(provider: ProviderRecord, model: string): ReasoningLevel[] | null {
  const entry = known.get(cacheKey(provider, model));
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return entry.levels;
}

/** Vide la mémoire (outil de test, appelé par `resetModelCatalogCache`). */
export function resetDetectedReasoningLevels(): void {
  known.clear();
}
