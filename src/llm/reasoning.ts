/**
 * Niveaux de réflexion — SOURCE UNIQUE du vocabulaire interne, de la
 * correspondance vers la valeur RÉELLEMENT acceptée par le fournisseur
 * (`reasoning_effort`) et de la petite compatibilité de rôle.
 *
 * Partagé par la validation du catalogue (`catalog-store.ts`), la découverte
 * des modèles (`model-catalog.ts`) et le relais (`relay.ts`) pour qu'aucune
 * définition ne diverge.
 *
 * ⚠️ Deux pièges (mesurés par Pi-Web, la référence) :
 *   - le NOM du champ wire est `reasoning_effort` (OpenAI-compatible) et « off »
 *     N'EST PAS une valeur valide — il faut la chaîne EXACTE `"none"`. Sans elle,
 *     Ollama RÉACTIVE la réflexion en silence (réglage « contrôle fantôme ») ;
 *   - un niveau accepté par l'API NATIVE Ollama (`think`/`thinking`) ne l'est pas
 *     forcément par `/v1/chat/completions`.
 */
import { REASONING_LEVELS, type ProviderRecord, type ReasoningLevel } from "../catalog-store.js";

/**
 * Liste STANDARD proposée quand le fournisseur n'expose RIEN (repli affiché
 * honnêtement dans l'interface, jamais présenté comme « détecté »).
 */
export const STANDARD_REASONING_LEVELS: ReasoningLevel[] = ["off", "low", "medium", "high"];

/** Valeur `reasoning_effort` qui DÉSACTIVE réellement la réflexion. */
export const REASONING_OFF_VALUE = "none";

/** Synonymes (et valeurs non-string) considérés comme « extinction ». */
const OFF_ALIASES = new Set(["none", "off", "disabled", "disable", "false", "no", "0"]);

/** Normalise une valeur brute du fournisseur en niveau interne, sinon `null`. */
export function normalizeReasoningLevel(raw: unknown): ReasoningLevel | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "") return null;
  if (OFF_ALIASES.has(v)) return "off";
  return (REASONING_LEVELS as readonly string[]).includes(v) ? (v as ReasoningLevel) : null;
}

/** Vrai si la valeur est un niveau interne exploitable (comparaison STRICTE).
 *
 * ⚠️ Réservé à la validation d'une valeur DÉJÀ canonique. Pour une valeur
 * susceptible d'arriver « sale » (catalogue saisi à la main, `"Medium"`, `" medium "`,
 * `"none"`), utiliser `normalizeReasoningLevel` : c'est elle qui rattrape les
 * alias et la casse. */
export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value);
}

/**
 * ORDRE EXPLICITE des niveaux, du plus FAIBLE au plus FORT — SOURCE UNIQUE de
 * « la plus proche valeur EN DESSOUS » (dégradé ② et filet ③ du relais).
 *
 *   off < minimal < low < medium < high < xhigh < max
 *
 * Il est DÉCLARÉ ici (et non déduit de `REASONING_LEVELS`) pour être relu et
 * discuté : `minimal` est l'échelon sous `low` (certains modèles OpenAI
 * l'acceptent), `max` est au-dessus de `xhigh`. Toute comparaison de force entre
 * deux niveaux passe par cet ordre.
 */
export const REASONING_LEVEL_ORDER: readonly ReasoningLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

/** Rang d'un niveau dans `REASONING_LEVEL_ORDER` (`-1` si inconnu). */
export function reasoningLevelRank(level: ReasoningLevel): number {
  return REASONING_LEVEL_ORDER.indexOf(level);
}

/**
 * Niveau SUPPORTÉ le plus proche EN DESSOUS du niveau demandé.
 *
 *   - le niveau demandé est dans la liste ⇒ il est RETOURNÉ TEL QUEL : on teste
 *     l'APPARTENANCE, jamais un ordre supposé, donc un `xhigh` (ou `max`) valide
 *     n'est JAMAIS dégradé ;
 *   - sinon ⇒ le plus FORT des niveaux supportés dont le rang est ≤ celui du
 *     demandé (ex. `off` face à `[low, medium, high, xhigh]` ⇒ `low`) ;
 *   - si le demandé est SOUS tous les niveaux supportés ⇒ le plus FAIBLE des
 *     niveaux supportés.
 *
 * Une liste vide (ou sans niveau exploitable) renvoie le demandé : aucune
 * valeur inventée.
 */
export function closestSupportedReasoningLevel(
  requested: ReasoningLevel,
  supported: readonly ReasoningLevel[],
): ReasoningLevel {
  const usable = supported.filter((level) => reasoningLevelRank(level) >= 0);
  if (usable.length === 0) return requested;
  if (usable.includes(requested)) return requested;
  const target = reasoningLevelRank(requested);
  let below: ReasoningLevel | null = null;
  for (const level of usable) {
    const rank = reasoningLevelRank(level);
    if (rank > target) continue;
    if (below === null || rank > reasoningLevelRank(below)) below = level;
  }
  if (below !== null) return below;
  let lowest = usable[0];
  for (const level of usable) {
    if (reasoningLevelRank(level) < reasoningLevelRank(lowest)) lowest = level;
  }
  return lowest;
}

/**
 * Le message d'erreur amont parle-t-il de la RÉFLEXION ? (regex tolérante)
 *
 * Deux formes wire coexistent :
 *   - chat/completions : `reasoning_effort` (parfois `reasoning effort` / `reasoning-effort`) ;
 *   - responses : `reasoning.effort` (objet imbriqué — le POINT est un séparateur
 *     comme un autre), et certains fournisseurs ne citent que le mot `effort`.
 * ⚠️ Le mot `effort` isolé exige des FRONTIÈRES de lettres : « efforts »,
 * « effortful » ne matchent PAS (aucun faux positif sur un message sans rapport).
 */
export function mentionsReasoningEffort(text: string): boolean {
  return typeof text === "string" && /reasoning[\s._\-]*effort|(?<![A-Za-z])effort(?![A-Za-z])/i.test(text);
}

/** Longueur examinée après « supported values » (les messages réels font < 120 car.). */
const SUPPORTED_VALUES_SCAN_CHARS = 200;

/**
 * Fin de la LISTE des valeurs supportées : fin de ligne, fin du message JSON,
 * fin de PHRASE (`.`, `!`, `?` suivi d'un blanc ou de la fin) ou `\n` littéral
 * d'un message double-encodé. Sans cette coupe, tout ce qui SUIT la liste (une
 * phrase du genre « … 'off' is not supported here ») était lu comme une valeur
 * supportée ⇒ liste polluée par un `off`/`none` qui traîne.
 */
const SUPPORTED_VALUES_STOP = /[\r\n}]|[.!?](?=\s|$)|\\n/;

/**
 * Extrait les niveaux cités par un message d'erreur 400 du type
 *
 *   « Unsupported value: 'reasoning_effort' does not support 'none' with this
 *     model. Supported values are: 'low', 'medium', 'high', and 'xhigh'. »
 *
 * Regex TOLÉRANTE : on ne dépend ni de la ponctuation, ni de la langue exacte du
 * fournisseur (`supported values`, `Supported values are:`, `supported values:
 * low, high`…). Les valeurs ENTRE GUILLEMETS font foi quand il y en a ; sinon
 * les mots sont normalisés un à un. Les mots qui ne sont pas des niveaux (`are`,
 * `and`, `this`…) sont ignorés ; `none`/`off`/`disabled` valent `off`.
 * ⚠️ La liste est coupée à la fin de la PHRASE : ce qui suit n'est jamais lu
 * comme une valeur supportée.
 * ⚠️ Le marqueur exige une FRONTIÈRE DE MOT devant « supported » : sans elle,
 * « Un**supported value** : 'reasoning_effort'… » (le DÉBUT du message) était
 * pris pour la liste et on y lisait `none` ⇒ `off` comme valeur supportée.
 * `null` si le message ne liste rien d'exploitable.
 */
export function parseSupportedReasoningValues(text: string): ReasoningLevel[] | null {
  if (typeof text !== "string" || text === "") return null;
  const marker = /(?<![A-Za-z])supported\s+values?/i.exec(text);
  if (!marker) return null;
  const after = marker.index + marker[0].length;
  let tail = text.slice(after, after + SUPPORTED_VALUES_SCAN_CHARS);
  // La liste s'arrête à la fin de la ligne, du message JSON ou de la phrase.
  const stop = tail.search(SUPPORTED_VALUES_STOP);
  if (stop >= 0) tail = tail.slice(0, stop);
  // Guillemets échappés d'un message JSON (`\"low\"`) ramenés à des guillemets nus.
  const cleaned = tail.replace(/\\"/g, '"');

  // ① valeurs ENTRE GUILLEMETS (cas normal d'un message fournisseur) : dès
  //    qu'il y en a au moins une exploitable, elles SEULES font foi — un mot
  //    hors liste cité à côté (« this model », « retry ») ne peut plus entrer.
  const quoted: ReasoningLevel[] = [];
  for (const match of cleaned.matchAll(/['"`]([^'"`]{1,20})['"`]/g)) {
    const level = normalizeReasoningLevel(match[1]);
    if (level && !quoted.includes(level)) quoted.push(level);
  }
  if (quoted.length > 0) return quoted;

  // ② sinon liste NUE (`supported values: low, high`) : chaque mot est
  //    normalisé, ceux qui ne sont pas des niveaux (`are`, `and`…) sont ignorés.
  const levels: ReasoningLevel[] = [];
  for (const match of cleaned.matchAll(/[A-Za-z_][A-Za-z0-9_]{1,15}/g)) {
    const level = normalizeReasoningLevel(match[0]);
    if (level && !levels.includes(level)) levels.push(level);
  }
  return levels.length > 0 ? levels : null;
}

/**
 * Fournisseur Ollama — API native (`type: "ollama-native"`) OU hôte `ollama.com`
 * / port local 11434. Même critère que la détection (`model-catalog.ts`) : une
 * seule définition, jamais deux critères divergents.
 */
export function isOllamaProvider(provider: {
  type?: string;
  baseUrl?: string;
  nativeUrl?: string;
}): boolean {
  if (provider.type === "ollama-native") return true;
  return /ollama\.com|:11434/i.test(`${provider.baseUrl ?? ""} ${provider.nativeUrl ?? ""}`);
}

/**
 * Correspondance niveau interne → valeur `reasoning_effort` d'Ollama.
 * Mesuré sur Ollama Cloud : `thinking = { values: [false, "low", "high", "max"] }`.
 * Les niveaux `minimal`/`medium`/`xhigh` ne sont PAS déclarés par ce modèle : ils
 * sont repliés sur le niveau déclaré le plus proche (jamais de valeur inventée),
 * et l'extinction passe par la chaîne exacte `"none"`.
 */
const OLLAMA_LEVEL_MAP: Record<ReasoningLevel, string> = {
  off: REASONING_OFF_VALUE,
  minimal: "low",
  low: "low",
  medium: "high",
  high: "high",
  xhigh: "high",
  max: "max",
};

/**
 * Valeur à écrire dans `reasoning_effort` pour un niveau interne.
 *   - `off` → `"none"` (sinon Ollama réactive la réflexion en silence) ;
 *   - Ollama → table explicite ci-dessus ;
 *   - OpenAI-compatible → identité (le niveau vient de la détection
 *     `effort.supported_levels` ou du standard : on n'invente rien).
 */
export function reasoningWireValue(level: ReasoningLevel, provider: ProviderRecord): string {
  if (level === "off") return REASONING_OFF_VALUE;
  if (isOllamaProvider(provider)) return OLLAMA_LEVEL_MAP[level] ?? REASONING_OFF_VALUE;
  return level;
}

/**
 * Neutralise le rôle `developer` pour un fournisseur Ollama, qui ne le connaît
 * pas et répondrait 400 (« Input tag 'developer' … expected tags: system, user,
 * assistant, tool »). Le SDK Pi-Web émet ce rôle pour les modèles raisonneurs
 * (`compat.supportsDeveloperRole: false`, cf. `ollamaCompatOptions`).
 * Renvoie une copie neuve des messages si un remplacement a eu lieu, sinon
 * `undefined` (aucune écriture inutile).
 */
export function normalizeMessagesForProvider(
  messages: unknown,
  provider: ProviderRecord,
): unknown[] | undefined {
  if (!isOllamaProvider(provider) || !Array.isArray(messages)) return undefined;
  let changed = false;
  const out = messages.map((m) => {
    if (m && typeof m === "object" && !Array.isArray(m) && (m as Record<string, unknown>).role === "developer") {
      changed = true;
      return { ...(m as Record<string, unknown>), role: "system" };
    }
    return m;
  });
  return changed ? out : undefined;
}
