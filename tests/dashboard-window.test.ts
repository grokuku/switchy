/**
 * Tableau de bord « Activité » — FENÊTRE PARAMÉTRABLE (`?window=24h|7d|30d|90d`)
 * et SÉRIES TEMPORELLES des 4 graphiques (appels, tokens, latence, part par clé).
 *
 * Ce que cette suite verrouille :
 *   1. normalisation du paramètre (absent/inconnu → `24h`, JAMAIS de 400) ;
 *   2. barème de granularité imposé (24h → 1 h/24 pts, 7d → 1 h/168 pts,
 *      30d → 1 j/30 pts, 90d → 1 j/90 pts) ;
 *   3. bornes de seaux (une entrée à 23 h 59 est dedans, à 24 h 01 dehors) ;
 *   4. longueur FIXE des séries, créneaux vides compris ;
 *   5. distinction `null` (aucune donnée) ≠ `0` (zéro légitime) ;
 *   6. `coverage` : garde-fou anti-mensonge (journal trop court → `complete:false`) ;
 *   7. non-régression : `window=24h` produit les MÊMES agrégats qu'avant.
 *
 * AUCUN réseau : le journal est écrit directement dans un répertoire temporaire.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFileSync } from "fs";
import { join } from "path";
import { admin, api, makeTestEnv, type TestEnv } from "./helpers.js";
import {
  readAllCallsLog,
  resetCallsLogState,
  summarizeActivity,
  summarizeByKey,
  summarizeTokens,
  type CallLogEntry,
} from "../src/llm/calls-log.js";
import {
  DASHBOARD_WINDOWS,
  DEFAULT_DASHBOARD_WINDOW,
  normalizeDashboardWindow,
  type DashboardWindow,
} from "../src/llm/dashboard.js";

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => {
  env.cleanup();
});

const HOUR = 3_600_000;

/** Horodatage ISO situé `msAgo` millisecondes dans le passé. */
const ago = (msAgo: number): string => new Date(Date.now() - msAgo).toISOString();

let seq = 0;

/** Entrée de journal complète (surchargeable champ par champ). */
function entry(overrides: Partial<CallLogEntry> = {}): CallLogEntry {
  seq += 1;
  return {
    ts: ago(60_000),
    callId: `call-${seq}`,
    service: "chat",
    keyName: "tool",
    attempt: 0,
    isFallback: false,
    provider: "ollama",
    model: "llama3",
    result: "ok",
    durationMs: 100,
    ...overrides,
  } as CallLogEntry;
}

/** Écrit le journal du répertoire de test (vide si `entries` est vide). */
function writeLog(entries: CallLogEntry[]): void {
  const body = entries.length === 0 ? "" : `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`;
  writeFileSync(join(env.dir, "calls.jsonl"), body);
  resetCallsLogState();
}

/** `GET /api/dashboard` authentifié ; renvoie le corps (statut vérifié). */
async function dashboard(query = ""): Promise<Record<string, unknown>> {
  const res = await admin(env.app).get(`/api/dashboard${query}`);
  expect(res.status).toBe(200);
  return res.body as Record<string, unknown>;
}

type Buckets = { labels: string[]; buckets: unknown[] };

function seriesOf(body: Record<string, unknown>): Record<string, Buckets & { byKey: unknown }> {
  return body.series as Record<string, Buckets & { byKey: unknown }>;
}

// ── 1. Normalisation du paramètre ─────────────────────────────────────────

describe("normalisation de la fenêtre", () => {
  it("accepte les quatre valeurs et les renvoie telles quelles", () => {
    expect(normalizeDashboardWindow("24h")).toBe("24h");
    expect(normalizeDashboardWindow("7d")).toBe("7d");
    expect(normalizeDashboardWindow("30d")).toBe("30d");
    expect(normalizeDashboardWindow("90d")).toBe("90d");
    // Tolérance de saisie : espaces et casse sont neutralisés.
    expect(normalizeDashboardWindow(" 7D ")).toBe("7d");
  });

  it("valeur absente, vide, non textuelle ou inconnue → 24h", () => {
    for (const raw of [undefined, null, "", "   ", "1d", "12h", "7j", "hier", 42, {}, ["7d"]]) {
      expect(normalizeDashboardWindow(raw)).toBe("24h");
    }
    expect(DEFAULT_DASHBOARD_WINDOW).toBe("24h");
  });

  it("barème de granularité imposé (24h→1h/24, 7d→1h/168, 30d→1j/30, 90d→1j/90)", () => {
    expect(DASHBOARD_WINDOWS["24h"]).toMatchObject({ hours: 24, bucketHours: 1, points: 24 });
    // ⚠️ 7 jours à PAS HORAIRE (168 points) : choix produit explicite.
    expect(DASHBOARD_WINDOWS["7d"]).toMatchObject({ hours: 168, bucketHours: 1, points: 168 });
    expect(DASHBOARD_WINDOWS["30d"]).toMatchObject({ hours: 720, bucketHours: 24, points: 30 });
    expect(DASHBOARD_WINDOWS["90d"]).toMatchObject({ hours: 2160, bucketHours: 24, points: 90 });
  });
});

// ── 2. Route : paramètre, défaut, repli, forme additive ───────────────────

describe("GET /api/dashboard?window= — défaut, repli, forme additive", () => {
  const CASES: Array<[string, DashboardWindow, number, number]> = [
    ["", "24h", 24, 24],
    ["?window=", "24h", 24, 24],
    ["?window=bidon", "24h", 24, 24],
    ["?window=7d&window=30d", "24h", 24, 24],
    ["?window=24h", "24h", 24, 24],
    ["?window=7d", "7d", 168, 168],
    ["?window=30d", "30d", 720, 30],
    ["?window=90d", "90d", 2160, 90],
  ];

  for (const [query, normalized, hours, points] of CASES) {
    it(`« ${query || "(aucun paramètre)"} » → window=${normalized}, ${hours} h, ${points} points`, async () => {
      writeLog([]);
      const body = await dashboard(query);
      expect(body.window).toBe(normalized);
      expect(body.windowHours).toBe(hours);
      expect((body.activity as { windowHours: number }).windowHours).toBe(hours);
      expect(seriesOf(body).calls.buckets).toHaveLength(points);
      expect(seriesOf(body).calls.labels).toHaveLength(points);
      expect(seriesOf(body).tokens.buckets).toHaveLength(points);
      expect(seriesOf(body).latency.buckets).toHaveLength(points);
      // Les trois séries partagent EXACTEMENT les mêmes bornes de seaux.
      expect(seriesOf(body).tokens.labels).toEqual(seriesOf(body).calls.labels);
      expect(seriesOf(body).latency.labels).toEqual(seriesOf(body).calls.labels);
    });
  }

  it("les champs existants ne disparaissent pas (ajout purement additif)", async () => {
    writeLog([]);
    const body = await dashboard();
    for (const field of ["generatedAt", "windowHours", "live", "activity", "tokens", "byKey", "recent"]) {
      expect(body).toHaveProperty(field);
    }
    for (const field of ["window", "series", "coverage"]) {
      expect(body).toHaveProperty(field);
    }
    expect(body.recent).toEqual([]);
    expect(body.byKey).toEqual([]);
  });

  it("labels générés côté serveur : formats courts et lisibles", async () => {
    writeLog([]);
    const h24 = seriesOf(await dashboard("?window=24h")).calls.labels;
    expect(h24.every((label) => /^\d{2}h$/.test(label))).toBe(true);
    const d7 = seriesOf(await dashboard("?window=7d")).calls.labels;
    expect(d7.every((label) => /^\d{2}\/\d{2} \d{2}h$/.test(label))).toBe(true);
    const d30 = seriesOf(await dashboard("?window=30d")).calls.labels;
    expect(d30.every((label) => /^\d{2}\/\d{2}$/.test(label))).toBe(true);
    const d90 = seriesOf(await dashboard("?window=90d")).calls.labels;
    expect(d90.every((label) => /^\d{2}\/\d{2}$/.test(label))).toBe(true);
    // 24 libellés horaires consécutifs : tous distincts.
    expect(new Set(h24).size).toBe(24);
    // Le dernier seau COUVRE la dernière heure : son libellé est l'heure de
    // `now - 1 h` (borne basse du seau), calculée ici en heure locale.
    const lastBucketHour = new Date(Date.now() - HOUR).getHours();
    expect(h24[h24.length - 1]).toBe(`${String(lastBucketHour).padStart(2, "0")}h`);
  });
});

// ── 3. Bornes de seaux ────────────────────────────────────────────────────

describe("bornes de fenêtre — 23 h 59 dedans / 24 h 01 dehors", () => {
  it("fenêtre 24 h", async () => {
    writeLog([
      entry({ ts: ago(23 * HOUR + 59 * 60_000), result: "ok" }),
      entry({ ts: ago(24 * HOUR + 60_000), result: "error" }),
    ]);
    const body = await dashboard("?window=24h");
    const calls = seriesOf(body).calls.buckets as Array<{ ok: number; aborted: number; error: number }>;
    expect((body.activity as { calls: number }).calls).toBe(1);
    expect(calls.reduce((n, b) => n + b.ok, 0)).toBe(1);
    expect(calls.reduce((n, b) => n + b.error, 0)).toBe(0);
  });

  it("fenêtre 7 j — 167 h 59 dedans / 168 h 01 dehors", async () => {
    writeLog([
      entry({ ts: ago(167 * HOUR + 59 * 60_000), result: "ok" }),
      entry({ ts: ago(168 * HOUR + 60_000), result: "error" }),
    ]);
    const body = await dashboard("?window=7d");
    const calls = seriesOf(body).calls.buckets as Array<{ ok: number; aborted: number; error: number }>;
    expect((body.activity as { calls: number }).calls).toBe(1);
    expect(calls.reduce((n, b) => n + b.ok, 0)).toBe(1);
    expect(calls.reduce((n, b) => n + b.error, 0)).toBe(0);
    // La même entrée « 168 h 01 » est bien DANS la fenêtre 30 j.
    const wide = await dashboard("?window=30d");
    expect((wide.activity as { calls: number }).calls).toBe(2);
  });
});

// ── 4. Longueur fixe et créneaux vides ────────────────────────────────────

describe("séries de longueur FIXE, créneaux vides compris", () => {
  it("journal vide : longueur exacte, créneaux d'appels à zéro, tokens/latence à null", async () => {
    writeLog([]);
    for (const [window, points] of [
      ["24h", 24],
      ["7d", 168],
      ["30d", 30],
      ["90d", 90],
    ] as Array<[string, number]>) {
      const body = await dashboard(`?window=${window}`);
      const series = seriesOf(body);
      expect(series.calls.buckets).toHaveLength(points);
      expect(series.tokens.buckets).toHaveLength(points);
      expect(series.latency.buckets).toHaveLength(points);
      expect(series.calls.buckets).toEqual(Array.from({ length: points }, () => ({ ok: 0, aborted: 0, error: 0 })));
      expect(series.tokens.buckets).toEqual(Array.from({ length: points }, () => null));
      expect(series.latency.buckets).toEqual(Array.from({ length: points }, () => null));
    }
  });

  it("un créneau sans donnée : `null` pour tokens/latence, `0` pour les appels", async () => {
    writeLog([
      entry({
        ts: ago(HOUR),
        result: "ok",
        durationMs: 250,
        tokens: { promptTokens: 12, completionTokens: 8, totalTokens: 20 },
      }),
    ]);
    const body = await dashboard("?window=24h");
    const series = seriesOf(body);
    const calls = series.calls.buckets as Array<{ ok: number }>;
    const tokens = series.tokens.buckets as Array<{ prompt: number | null; completion: number | null } | null>;
    const latency = series.latency.buckets as Array<{ avgMs: number; maxMs: number; samples: number } | null>;

    // 23 créneaux vides sur 24 : jamais `{prompt:0,completion:0}`.
    expect(tokens.filter((bucket) => bucket === null)).toHaveLength(23);
    expect(latency.filter((bucket) => bucket === null)).toHaveLength(23);
    // Les créneaux vides d'APPELS sont de vrais zéros (jamais `null`).
    expect(calls.filter((bucket) => bucket !== null)).toHaveLength(24);
    expect(calls.filter((bucket) => bucket.ok === 0)).toHaveLength(23);
    // Le créneau porteur agrège correctement.
    const filled = tokens.filter((bucket) => bucket !== null);
    expect(filled).toEqual([{ prompt: 12, completion: 8 }]);
    const lat = latency.filter((bucket) => bucket !== null);
    expect(lat).toEqual([{ avgMs: 250, maxMs: 250, samples: 1 }]);
  });

  it("un appel SANS usage laisse les tokens du créneau à `null` (le fournisseur n'a rien dit)", async () => {
    writeLog([entry({ ts: ago(2 * HOUR), result: "ok", durationMs: 40 })]);
    const body = await dashboard("?window=24h");
    const series = seriesOf(body);
    const calls = series.calls.buckets as Array<{ ok: number }>;
    expect(calls.reduce((n, b) => n + b.ok, 0)).toBe(1);
    expect((series.tokens.buckets as unknown[]).every((bucket) => bucket === null)).toBe(true);
    expect((series.latency.buckets as unknown[]).filter((bucket) => bucket !== null)).toHaveLength(1);
  });

  it("tokens rapportés à 0 : c'est un ZÉRO, pas une absence", async () => {
    writeLog([entry({ ts: ago(HOUR), result: "ok", tokens: { promptTokens: 0, completionTokens: 0 } })]);
    const body = await dashboard("?window=24h");
    const tokens = seriesOf(body).tokens.buckets as Array<Record<string, number> | null>;
    expect(tokens.filter((bucket) => bucket !== null)).toEqual([{ prompt: 0, completion: 0 }]);
  });
});

// ── 5. Répartition par résultat ───────────────────────────────────────────

describe("répartition par résultat dans un créneau", () => {
  it("ok / aborted / error sont comptés séparément, `skipped` est exclu", async () => {
    writeLog([
      entry({ ts: ago(HOUR), result: "ok" }),
      entry({ ts: ago(HOUR), result: "aborted" }),
      entry({ ts: ago(HOUR), result: "error" }),
      // Jamais exécutée (étape désactivée) : elle n'a atteint aucun fournisseur.
      entry({ ts: ago(HOUR), result: "skipped", reason: "step_disabled", attempt: 1, isFallback: true }),
    ]);
    const body = await dashboard("?window=24h");
    const calls = seriesOf(body).calls.buckets as Array<{ ok: number; aborted: number; error: number }>;
    expect(calls.reduce((n, b) => n + b.ok, 0)).toBe(1);
    expect(calls.reduce((n, b) => n + b.aborted, 0)).toBe(1);
    expect(calls.reduce((n, b) => n + b.error, 0)).toBe(1);
    // Cohérence avec les agrégats : la somme des seaux = tentatives EXÉCUTÉES.
    expect((body.activity as { attempts: number }).attempts).toBe(3);
  });
});

// ── 6. byKey : parts de la fenêtre ────────────────────────────────────────

describe("series.byKey — parts des appels de la fenêtre", () => {
  it("part = calls / total, jamais NaN, somme ≈ 1", async () => {
    writeLog([
      entry({ ts: ago(HOUR), keyName: "outil-a" }),
      entry({ ts: ago(2 * HOUR), keyName: "outil-a" }),
      entry({ ts: ago(3 * HOUR), keyName: "outil-a" }),
      entry({ ts: ago(4 * HOUR), keyName: "outil-b" }),
    ]);
    const body = await dashboard("?window=24h");
    const rows = seriesOf(body).byKey as Array<{ key: string; calls: number; share: number }>;
    expect(rows).toEqual([
      { key: "outil-a", calls: 3, share: 0.75 },
      { key: "outil-b", calls: 1, share: 0.25 },
    ]);
    expect(rows.every((row) => Number.isFinite(row.share))).toBe(true);
    expect(rows.reduce((n, row) => n + row.share, 0)).toBeCloseTo(1, 6);
    expect(JSON.stringify(body)).not.toContain("NaN");
  });

  it("aucun appel dans la fenêtre : parts à 0 (jamais NaN)", async () => {
    writeLog([]);
    const body = await dashboard("?window=7d");
    expect(seriesOf(body).byKey).toEqual([]);
    // Une entrée HORS fenêtre ne crée aucune part.
    writeLog([entry({ ts: ago(200 * HOUR), keyName: "vieux" })]);
    const narrow = await dashboard("?window=24h");
    expect(seriesOf(narrow).byKey).toEqual([]);
    expect(JSON.stringify(narrow)).not.toContain("NaN");
  });
});

// ── 7. Couverture honnête ─────────────────────────────────────────────────

describe("coverage — garde-fou anti-mensonge", () => {
  it("journal vide → from null, complete=false, reason=no-data", async () => {
    writeLog([]);
    const body = await dashboard("?window=90d");
    expect(body.coverage).toMatchObject({ from: null, complete: false, reason: "no-data" });
    expect((body.coverage as { to: string }).to).toBe(body.generatedAt as string);
  });

  it("journal couvrant toute la fenêtre → complete=true, reason=null, from=borne basse", async () => {
    writeLog([entry({ ts: ago(100 * HOUR) }), entry({ ts: ago(2 * HOUR) })]);
    const body = await dashboard("?window=24h");
    const coverage = body.coverage as { from: string; to: string; complete: boolean; reason: string | null };
    expect(coverage.complete).toBe(true);
    expect(coverage.reason).toBeNull();
    const from = Date.parse(coverage.from);
    // `from` = borne basse de la fenêtre (24 h avant l'instant du calcul).
    expect(Math.abs(Date.now() - 24 * HOUR - from)).toBeLessThan(60_000);
    expect(Date.parse(coverage.to)).toBeGreaterThanOrEqual(from);
  });

  it("journal trop court pour 90 j → complete=false, reason=retention, from=plus ancienne entrée", async () => {
    const oldest = ago(5 * HOUR);
    writeLog([entry({ ts: oldest }), entry({ ts: ago(HOUR) })]);
    const body = await dashboard("?window=90d");
    expect(body.coverage).toMatchObject({ from: oldest, complete: false, reason: "retention" });
  });

  it("la même fenêtre 24 h sur un journal de 5 h est aussi déclarée incomplète", async () => {
    const oldest = ago(5 * HOUR);
    writeLog([entry({ ts: oldest })]);
    const body = await dashboard("?window=24h");
    expect(body.coverage).toMatchObject({ from: oldest, complete: false, reason: "retention" });
  });
});

// ── 8. Non-régression : `window=24h` isoforme à l'avant ───────────────────

describe("non-régression — window=24h donne les MÊMES agrégats qu'avant", () => {
  it("activity / tokens / byKey identiques aux fonctions de summarize* sur 24 h", async () => {
    // Jeu de données fixe, loin des bornes (aucune entrée à ±quelques secondes
    // de la coupure) : les comparaisons sont stables malgré Date.now().
    // Journal écrit en ordre chronologique CROISSANT (comme une vraie append).
    writeLog([
      entry({ ts: ago(30 * HOUR), keyName: "outil-b", result: "ok", durationMs: 500 }),
      entry({ ts: ago(20 * HOUR), keyName: "outil-b", result: "aborted", durationMs: 900 }),
      entry({ ts: ago(5 * HOUR), keyName: "outil-b", result: "ok", durationMs: 200 }),
      entry({
        ts: ago(3 * HOUR + 60_000),
        keyName: "outil-a",
        callId: "shared",
        attempt: 0,
        result: "error",
        durationMs: 30,
        reason: "upstream_error",
      }),
      entry({
        ts: ago(3 * HOUR),
        keyName: "outil-a",
        callId: "shared",
        attempt: 1,
        isFallback: true,
        provider: "backup",
        result: "ok",
        durationMs: 80,
        tokens: { promptTokens: 7, completionTokens: 3 },
      }),
      entry({
        ts: ago(1 * HOUR),
        keyName: "outil-a",
        result: "ok",
        durationMs: 120,
        tokens: { promptTokens: 10, completionTokens: 5, reasoningTokens: 2 },
      }),
    ]);

    const body = await dashboard("?window=24h");
    const entries = readAllCallsLog();
    const now = Date.now();

    // ① résumé d'activité : identique au calcul direct sur 24 h.
    expect(body.activity).toEqual(summarizeActivity(entries, 24, now));
    // ② tokens : identiques.
    expect(body.tokens).toEqual(summarizeTokens(entries, 24, now));
    // ③ par clé : mêmes valeurs (le tableau de bord ajoute seulement `inFlight`).
    const expectedRows = summarizeByKey(entries, { windowHours: 24, now }).map((row) => ({
      key: row.keyName,
      calls: row.calls,
      attempts: row.attempts,
      successRate: row.successRate,
      fallbacks: row.fallbacks,
    }));
    const actualRows = (body.byKey as Array<Record<string, unknown>>).map((row) => ({
      key: row.key,
      calls: row.calls,
      attempts: row.attempts,
      successRate: row.successRate,
      fallbacks: row.fallbacks,
    }));
    expect(actualRows).toEqual(expectedRows);

    // ④ champs historiques inchangés de sens.
    expect(body.windowHours).toBe(24);
    expect(body.window).toBe("24h");
    expect(body.recent).toHaveLength(6); // ≤ 12, les plus récentes d'abord
    const recent = body.recent as Array<{ ts: string }>;
    expect(Date.parse(recent[0].ts)).toBeGreaterThan(Date.parse(recent[recent.length - 1].ts));
    expect(body.live).toMatchObject({ active: 0, queued: 0 });

    // ⑤ cohérence séries ↔ agrégats sur la même fenêtre.
    const calls = seriesOf(body).calls.buckets as Array<{ ok: number; aborted: number; error: number }>;
    const total = calls.reduce((n, b) => n + b.ok + b.aborted + b.error, 0);
    expect(total).toBe((body.activity as { attempts: number }).attempts);
  });
});
