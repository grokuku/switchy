/**
 * Tableau de bord d'activité de Switchy — agrège en UNE requête tout ce que
 * l'onglet « Activité » affiche :
 *
 *   1. « En ce moment »  : état de la concurrence par fournisseur (occupées /
 *      total / en attente) — l'information que le journal ne donne pas ;
 *   2. « 24 h »          : appels, réussite, replis, latence ;
 *   3. « Tokens (24 h) » : entrée / sortie / réflexion, par service ET par
 *      fournisseur, avec gestion honnête de l'inconnu (`null` → « — ») ;
 *   4. « Derniers appels » : les dernières tentatives, badge repli compris ;
 *   5. « Par clé d'API » : appels, réussite, replis, latence et tokens par NOM
 *      de clé, PLUS les appels EN VOL de chaque clé (mesure distincte des
 *      places par fournisseur).
 *
 * AUCUN cumul persistant : tout est recalculé depuis le journal borné à chaque
 * appel. Aucune donnée sensible (le journal n'en contient déjà aucune).
 *
 * FENÊTRE PARAMÉTRABLE : la fenêtre d'analyse (`?window=24h|7d|30d|90d`, défaut
 * `24h`) pilote TOUS les agrégats calculés à la volée — voir
 * `DASHBOARD_WINDOWS` pour la durée ET la granularité de chaque fenêtre.
 * Le bloc « En ce moment » (`live`) et « Derniers appels » (`recent`) restent
 * INDÉPENDANTS de la fenêtre : ils signifient « l'instant » et « les plus
 * récents », pas « sur la fenêtre ».
 *
 * SÉRIES TEMPORELLES (`series`) : seaux de longueur FIXE (24 / 168 / 30 / 90)
 * couvrant exactement `[now - durée, now]`, alignés sur les mêmes bornes pour
 * les appels, les tokens et la latence. Les libellés sont calculés ICI (heure
 * locale du serveur) : aucune conversion de fuseau côté client.
 *
 * COUVERTURE (`coverage`) : garde-fou anti-mensonge. Une fenêtre de 90 j sur un
 * journal qui n'en couvre que 7 ne doit jamais s'afficher comme « 83 jours sans
 * aucun appel » : l'interface lit `complete` / `from` pour l'annoncer.
 */
import { getConcurrency } from "../config.js";
import { listProviders } from "../catalog-store.js";
import {
  readAllCallsLog,
  summarizeActivity,
  summarizeByKey,
  summarizeTokens,
  type ActivitySummary,
  type CallLogEntry,
  type LatencyStats,
  type TokenBreakdown,
  type TokenTotals,
} from "./calls-log.js";
import { llmSlots } from "./slot-queue.js";
import { inFlightByKey } from "./inflight-by-key.js";
import { listKeys } from "../switchy-auth.js";

/**
 * Fenêtre d'analyse par DÉFAUT, en heures (pas de cumul journalier).
 * Conservée pour compatibilité : c'est la durée de la fenêtre `24h`.
 */
export const DASHBOARD_WINDOW_HOURS = 24;

/** Nombre de tentatives récentes exposées par le tableau de bord. */
export const DASHBOARD_RECENT_LIMIT = 12;

const HOUR_MS = 3_600_000;

/** Fenêtre temporelle acceptée par `GET /api/dashboard?window=…`. */
export type DashboardWindow = "24h" | "7d" | "30d" | "90d";

/** Style de libellé de seau produit côté serveur. */
export type BucketLabelStyle = "hour" | "day-hour" | "day";

/** Description d'une fenêtre : durée ET granularité de ses séries. */
export interface WindowSpec {
  /** Valeur NORMALISÉE renvoyée par l'API (champ `window`). */
  window: DashboardWindow;
  /** Durée totale de la fenêtre, en heures. */
  hours: number;
  /** Largeur d'un seau, en heures. */
  bucketHours: number;
  /** Nombre de seaux — LONGUEUR FIXE de toutes les séries. */
  points: number;
  /** Format des libellés de seaux (voir `formatBucketLabel`). */
  label: BucketLabelStyle;
}

/**
 * BARÈME DE GRANULARITÉ (choix produit EXPLICITE — ne pas « optimiser ») :
 *
 * | fenêtre | pas     | points |
 * |---------|---------|--------|
 * | `24h`   | 1 h     | 24     |
 * | `7d`    | 1 h     | 168    |
 * | `30d`   | 1 jour  | 30     |
 * | `90d`   | 1 jour  | 90     |
 *
 * ⚠️ `7d` est demandé à **1 heure** en connaissance de cause : 168 points.
 * Si l'affichage est dense, c'est un problème de RENDU, pas de données —
 * ne jamais remplacer par un pas de 3 h.
 */
export const DASHBOARD_WINDOWS: Record<DashboardWindow, WindowSpec> = {
  "24h": { window: "24h", hours: 24, bucketHours: 1, points: 24, label: "hour" },
  "7d": { window: "7d", hours: 168, bucketHours: 1, points: 168, label: "day-hour" },
  "30d": { window: "30d", hours: 720, bucketHours: 24, points: 30, label: "day" },
  "90d": { window: "90d", hours: 2160, bucketHours: 24, points: 90, label: "day" },
};

/** Fenêtre appliquée quand le paramètre est absent ou inconnu. */
export const DEFAULT_DASHBOARD_WINDOW: DashboardWindow = "24h";

/**
 * Normalise un paramètre d'affichage `?window=…`.
 *
 * ⚠️ JAMAIS d'erreur : un paramètre absent, vide, répété (tableau), non textuel
 * ou inconnu retombe sur `24h`. C'est un paramètre de VUE, pas une donnée
 * métier : le tableau de bord doit toujours s'afficher.
 */
export function normalizeDashboardWindow(raw: unknown): DashboardWindow {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return Object.prototype.hasOwnProperty.call(DASHBOARD_WINDOWS, value)
    ? (value as DashboardWindow)
    : DEFAULT_DASHBOARD_WINDOW;
}

/** Un seau d'appels : un créneau sans appel est un zéro LÉGITIME. */
export interface CallBucket {
  ok: number;
  aborted: number;
  error: number;
}

/**
 * Un seau de tokens — `null` = AUCUNE DONNÉE de tokens dans ce créneau.
 * Chaque champ reste `null` tant qu'aucune entrée du créneau ne l'expose (même
 * doctrine que `TokenTotals` : jamais un zéro trompeur).
 */
export interface TokenBucket {
  prompt: number | null;
  completion: number | null;
}

/** Latence d'un créneau (tentatives RÉUSSIES uniquement). */
export interface LatencyBucket {
  avgMs: number;
  maxMs: number;
  samples: number;
}

/** Part d'une clé d'API dans les appels de la fenêtre. */
export interface KeyShare {
  key: string;
  calls: number;
  /** `calls / appels de la fenêtre` (0 si aucun appel — jamais `NaN`). */
  share: number;
}

/** Séries temporelles des 4 graphiques de l'onglet Activité. */
export interface DashboardSeries {
  /** Appels par créneau et par RÉSULTAT (longueur fixe, créneaux vides à zéro). */
  calls: { labels: string[]; buckets: CallBucket[] };
  /** Tokens par créneau (`null` = aucune donnée de tokens sur le créneau). */
  tokens: { labels: string[]; buckets: Array<TokenBucket | null> };
  /** Latence par créneau (`null` = aucune tentative réussie sur le créneau). */
  latency: { labels: string[]; buckets: Array<LatencyBucket | null> };
  /** Répartition des appels de la fenêtre par clé d'API (part, jamais `NaN`). */
  byKey: KeyShare[];
}

/**
 * Couverture réelle du journal sur la fenêtre demandée — garde-fou anti-mensonge.
 * `complete: false` signifie que le journal ne remonte pas jusqu'à la borne basse
 * de la fenêtre : l'interface DOIT afficher « données depuis le … » au lieu de
 * dessiner les créneaux manquants comme « aucun appel ».
 */
export interface DashboardCoverage {
  /** Plus ancienne donnée disponible DANS la fenêtre (`null` = journal vide). */
  from: string | null;
  /** Borne haute de la fenêtre (= instant du calcul). */
  to: string;
  /** Le journal couvre-t-il TOUTE la fenêtre ? */
  complete: boolean;
  /** `retention` : le journal ne remonte pas assez loin ; `no-data` : journal vide. */
  reason: "retention" | "no-data" | null;
}

/** État visuel d'un fournisseur (piloté par le remplissage de son seau). */
export type LiveState = "free" | "busy" | "saturated";

/** Occupation d'un fournisseur à l'instant du calcul. */
export interface LiveProvider {
  id: string;
  label: string;
  enabled: boolean;
  /** Plafond effectif du compte (`maxConcurrency` ou défaut global). */
  limit: number;
  /** Places occupées. */
  active: number;
  /** Appels en attente dans la file de CE fournisseur. */
  queued: number;
  state: LiveState;
}

/** Activité d'une clé d'API (nom lisible — aucun secret, aucun hash). */
export interface KeyRow {
  /** Nom de la clé (`"session"` = interface web, `"inconnu"` = indéterminé). */
  key: string;
  /** Appels EN VOL de cette clé à l'instant du calcul. */
  inFlight: number;
  /** Appels logiques de la fenêtre. */
  calls: number;
  attempts: number;
  successRate: number | null;
  /** Appels logiques ayant utilisé au moins un repli. */
  fallbacks: number;
  latency: LatencyStats;
  tokens: TokenTotals;
}

export interface Dashboard {
  generatedAt: string;
  /** Fenêtre normalisée appliquée (`24h` | `7d` | `30d` | `90d`). */
  window: DashboardWindow;
  /** Durée de la fenêtre en heures (24 / 168 / 720 / 2160). */
  windowHours: number;
  live: {
    active: number;
    queued: number;
    providers: LiveProvider[];
  };
  activity: ActivitySummary;
  tokens: TokenBreakdown;
  /**
   * Statistiques PAR CLÉ (nom), triées par appels décroissants. Contient toutes
   * les clés configurées (même à zéro) et `"session"` / `"inconnu"` dès qu'ils
   * ont de l'activité (appel journalisé ou appel en vol).
   */
  byKey: KeyRow[];
  /** Dernières tentatives, la plus récente d'abord (plafonné). */
  recent: CallLogEntry[];
  /** Séries temporelles des graphiques (longueur fixe, voir `DASHBOARD_WINDOWS`). */
  series: DashboardSeries;
  /** Couverture réelle du journal sur la fenêtre (anti-mensonge). */
  coverage: DashboardCoverage;
}

function liveState(active: number, limit: number): LiveState {
  if (active <= 0) return "free";
  return active >= limit ? "saturated" : "busy";
}

/**
 * Occupation de CHAQUE fournisseur configuré à l'instant présent (les
 * fournisseurs sans activité sont présents à zéro).
 *
 * SOURCE UNIQUE du bloc « En ce moment » : le tableau de bord complet
 * (`buildDashboard`) ET le direct WebSocket (`live/hub.ts`) l'appellent, pour
 * que les deux vues ne puissent jamais diverger.
 */
export function collectLiveProviders(): LiveProvider[] {
  const providers = listProviders();
  const states = llmSlots.providerStates(providers.map((provider) => provider.id));
  return providers.map((provider) => {
    const state = states[provider.id] ?? { limit: null, active: 0, queued: 0 };
    const limit = provider.maxConcurrency ?? getConcurrency();
    return {
      id: provider.id,
      label: provider.label,
      enabled: provider.enabled !== false,
      limit,
      active: state.active,
      queued: state.queued,
      state: liveState(state.active, limit),
    };
  });
}

/** Totaux d'occupation (places actives / en attente, tous fournisseurs). */
export function collectLiveTotals(providers: LiveProvider[]): { active: number; queued: number } {
  return providers.reduce(
    (acc, provider) => ({ active: acc.active + provider.active, queued: acc.queued + provider.queued }),
    { active: 0, queued: 0 },
  );
}

/**
 * Libellé court d'un seau, calculé CÔTÉ SERVEUR dans le fuseau local du serveur
 * (le client n'a aucune conversion de fuseau à faire).
 *   - `hour`     → `"14h"`        (fenêtre 24 h) ;
 *   - `day-hour` → `"12/03 14h"`  (fenêtre 7 j, pas horaire) ;
 *   - `day`      → `"12/03"`      (fenêtres 30 j et 90 j, pas journalier).
 */
function formatBucketLabel(startMs: number, style: BucketLabelStyle): string {
  const date = new Date(startMs);
  const hh = String(date.getHours()).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  if (style === "hour") return `${hh}h`;
  if (style === "day-hour") return `${dd}/${mm} ${hh}h`;
  return `${dd}/${mm}`;
}

/**
 * Index du seau d'un horodatage, ou `null` s'il tombe hors de la fenêtre.
 * Les seaux couvrent exactement `[now - durée, now]` : tout appel compté par
 * `activity` / `tokens` / `byKey` tombe donc dans EXACTEMENT un seau.
 * Un horodatage illisible ne peut être placé → ignoré des séries (il reste
 * compté par les agrégats, qui l'incluent par prudence).
 */
function bucketIndexOf(ts: number, windowStart: number, stepMs: number, points: number): number | null {
  if (!Number.isFinite(ts) || ts < windowStart) return null;
  const index = Math.floor((ts - windowStart) / stepMs);
  if (index < 0) return null;
  return index >= points ? points - 1 : index;
}

interface BucketAccumulator extends CallBucket {
  tokenSeen: boolean;
  prompt: number | null;
  completion: number | null;
  latencySum: number;
  latencyMax: number | null;
  latencySamples: number;
}

function emptyAccumulator(): BucketAccumulator {
  return {
    ok: 0,
    aborted: 0,
    error: 0,
    tokenSeen: false,
    prompt: null,
    completion: null,
    latencySum: 0,
    latencyMax: null,
    latencySamples: 0,
  };
}

/**
 * Construit les trois séries alignées (appels, tokens, latence) sur les bornes
 * de seaux de `spec`.
 *
 * ⚠️ DISTINCTION `null` / `0` — c'est le cœur de l'honnêteté de ces graphiques :
 *   - `calls`    : un créneau SANS APPEL est un zéro LÉGITIME
 *                  (`{ok:0, aborted:0, error:0}`) — on sait qu'il n'y a pas eu
 *                  d'appel, ce n'est pas une donnée manquante ;
 *   - `tokens`   : un créneau sans AUCUNE donnée de tokens vaut `null`, jamais
 *                  `{prompt:0, completion:0}` — le fournisseur n'a rien
 *                  rapporté (ou personne n'a appelé) : dessiner 0 serait un
 *                  mensonge (« aucun token consommé ») ;
 *   - `latency`  : un créneau sans tentative RÉUSSIE vaut `null` — une moyenne
 *                  de zéro échantillon n'existe pas.
 *
 * Les tentatives `skipped` (étape désactivée, fournisseur absent, place
 * indisponible) ne sont comptées NULLE PART dans `calls` : elles n'ont jamais
 * atteint un fournisseur. La somme des trois compteurs d'un seau reste donc
 * égale au nombre de tentatives RÉELLEMENT EXÉCUTÉES de la fenêtre.
 */
function buildSeries(entries: CallLogEntry[], spec: WindowSpec, now: number): Omit<DashboardSeries, "byKey"> {
  const stepMs = spec.bucketHours * HOUR_MS;
  const windowStart = now - spec.hours * HOUR_MS;
  const labels = Array.from({ length: spec.points }, (_, index) =>
    formatBucketLabel(windowStart + index * stepMs, spec.label),
  );
  const accs = Array.from({ length: spec.points }, emptyAccumulator);

  for (const entry of entries) {
    const ts = typeof entry.ts === "string" ? Date.parse(entry.ts) : Number.NaN;
    const index = bucketIndexOf(ts, windowStart, stepMs, spec.points);
    if (index === null) continue;
    const acc = accs[index];
    if (entry.result === "ok") acc.ok += 1;
    else if (entry.result === "aborted") acc.aborted += 1;
    else if (entry.result === "error") acc.error += 1;

    const tokens = entry.tokens;
    if (tokens) {
      if (typeof tokens.promptTokens === "number") {
        acc.prompt = (acc.prompt ?? 0) + tokens.promptTokens;
        acc.tokenSeen = true;
      }
      if (typeof tokens.completionTokens === "number") {
        acc.completion = (acc.completion ?? 0) + tokens.completionTokens;
        acc.tokenSeen = true;
      }
    }

    const ms = entry.durationMs;
    if (entry.result === "ok" && typeof ms === "number" && Number.isFinite(ms) && ms >= 0) {
      acc.latencySum += ms;
      acc.latencySamples += 1;
      if (acc.latencyMax === null || ms > acc.latencyMax) acc.latencyMax = ms;
    }
  }

  return {
    calls: { labels, buckets: accs.map((acc) => ({ ok: acc.ok, aborted: acc.aborted, error: acc.error })) },
    tokens: {
      labels,
      buckets: accs.map((acc) => (acc.tokenSeen ? { prompt: acc.prompt, completion: acc.completion } : null)),
    },
    latency: {
      labels,
      buckets: accs.map((acc) =>
        acc.latencySamples > 0
          ? {
              avgMs: Math.round(acc.latencySum / acc.latencySamples),
              maxMs: acc.latencyMax ?? 0,
              samples: acc.latencySamples,
            }
          : null,
      ),
    },
  };
}

/**
 * Couverture réelle du journal sur la fenêtre demandée.
 *
 *   - journal VIDE            → `{from: null, complete: false, reason: "no-data"}` ;
 *   - plus ancienne entrée ≤ borne basse → `complete: true`, `reason: null`,
 *     `from` = borne basse de la fenêtre (on n'affiche pas plus vieux qu'elle) ;
 *   - plus ancienne entrée > borne basse → `complete: false`, `reason: "retention"`,
 *     `from` = horodatage de cette plus ancienne entrée : le journal ne remonte
 *     pas assez loin (purge d'âge/nombre ou service plus jeune que la fenêtre —
 *     on ne peut pas distinguer les deux, d'où une seule raison).
 */
function buildCoverage(entries: CallLogEntry[], spec: WindowSpec, now: number): DashboardCoverage {
  const windowStart = now - spec.hours * HOUR_MS;
  const to = new Date(now).toISOString();
  let oldest: number | null = null;
  for (const entry of entries) {
    const ts = typeof entry.ts === "string" ? Date.parse(entry.ts) : Number.NaN;
    if (!Number.isFinite(ts)) continue;
    if (oldest === null || ts < oldest) oldest = ts;
  }
  if (oldest === null) return { from: null, to, complete: false, reason: "no-data" };
  const complete = oldest <= windowStart;
  const from = Math.max(windowStart, Math.min(oldest, now));
  return { from: new Date(from).toISOString(), to, complete, reason: complete ? null : "retention" };
}

/**
 * Construit le tableau de bord complet (une seule lecture du journal).
 *
 * @param now    instant de référence du calcul.
 * @param window fenêtre d'affichage (`24h` par défaut, valeur inconnue → `24h`).
 */
export function buildDashboard(now: number = Date.now(), window: unknown = DEFAULT_DASHBOARD_WINDOW): Dashboard {
  const spec = DASHBOARD_WINDOWS[normalizeDashboardWindow(window)];
  const windowHours = spec.hours;
  const entries = readAllCallsLog();
  const liveProviders = collectLiveProviders();
  const live = collectLiveTotals(liveProviders);

  // ── Statistiques par clé d'API (nom lisible uniquement) ──
  const knownKeys = listKeys()
    .map((key) => key.name)
    .filter((name) => typeof name === "string" && name.trim() !== "");
  const inFlight = inFlightByKey();
  const rows = summarizeByKey(entries, {
    windowHours,
    now,
    knownKeys,
  });
  const byKey: KeyRow[] = rows.map((row) => ({
    key: row.keyName,
    inFlight: inFlight[row.keyName] ?? 0,
    calls: row.calls,
    attempts: row.attempts,
    successRate: row.successRate,
    fallbacks: row.fallbacks,
    latency: row.latency,
    tokens: row.tokens,
  }));
  // Une clé peut avoir un appel EN VOL sans tentative encore journalisée :
  // on ajoute sa ligne (zéro appel) pour que le total reste cohérent.
  for (const [name, count] of Object.entries(inFlight)) {
    if (count <= 0 || byKey.some((row) => row.key === name)) continue;
    byKey.push({
      key: name,
      inFlight: count,
      calls: 0,
      attempts: 0,
      successRate: null,
      fallbacks: 0,
      latency: { avgMs: null, maxMs: null, samples: 0 },
      tokens: { calls: 0, prompt: null, completion: null, reasoning: null },
    });
  }
  byKey.sort((a, b) => b.calls - a.calls || a.key.localeCompare(b.key, "fr"));

  const activity = summarizeActivity(entries, windowHours, now);
  const series = buildSeries(entries, spec, now);

  return {
    generatedAt: new Date(now).toISOString(),
    window: spec.window,
    windowHours,
    live: { ...live, providers: liveProviders },
    activity,
    tokens: summarizeTokens(entries, windowHours, now),
    byKey,
    // Le journal est chronologique croissant : les dernières entrées sont en fin.
    recent: entries.slice(-DASHBOARD_RECENT_LIMIT).reverse(),
    series: {
      ...series,
      // Part de chaque clé dans les appels de la fenêtre : 0 quand il n'y a
      // aucun appel (JAMAIS `NaN`), arrondie au 1/10 000 de point.
      byKey: byKey.map((row) => ({
        key: row.key,
        calls: row.calls,
        share: activity.calls > 0 ? Math.round((row.calls / activity.calls) * 10_000) / 10_000 : 0,
      })),
    },
    coverage: buildCoverage(entries, spec, now),
  };
}
