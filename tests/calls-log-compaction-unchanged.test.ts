/**
 * Court-circuit de la purge horaire du journal d'appels.
 *
 * La compaction est appelée par le timer de rétention même quand il n'y a RIEN
 * à purger : dans ce cas elle ne doit ni lire tout le journal, ni le réécrire.
 * Preuve : `mtime` ET `ino` inchangés et contenu identique À L'OCTET PRÈS.
 * Le cache de lecture (invalidé par `mtime` + taille) doit rester cohérent.
 *
 * Aucun réseau, répertoire de données isolé (`makeTestEnv`).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { makeTestEnv, type TestEnv } from "./helpers.js";
import {
  compactCallsLog,
  logCall,
  readAllCallsLog,
  resetCallsLogState,
  type CallLogEntry,
} from "../src/llm/calls-log.js";

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => {
  env.cleanup();
});

const DAY = 86_400_000;

function logFile(): string {
  return join(env.dir, "calls.jsonl");
}

function entry(callId: string, ts = new Date().toISOString()): CallLogEntry {
  return {
    ts,
    callId,
    service: "chat",
    attempt: 0,
    provider: "p1",
    model: "model-a",
    result: "ok",
    durationMs: 10,
  };
}

/** Écrit un journal synthétique (ordre chronologique croissant, comme `logCall`). */
function seed(entries: CallLogEntry[]): void {
  writeFileSync(logFile(), `${entries.map((item) => JSON.stringify(item)).join("\n")}\n`, { mode: 0o600 });
}

/** `n` entrées toutes dans la fenêtre de rétention, espacées d'une seconde. */
function seedFresh(n: number, now: number): CallLogEntry[] {
  return Array.from({ length: n }, (_, i) => entry(`c${i}`, new Date(now - (n - i) * 1000).toISOString()));
}

function raw(): string {
  return readFileSync(logFile(), "utf-8");
}

function rawIds(): string[] {
  return raw()
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => (JSON.parse(line) as CallLogEntry).callId ?? "");
}

interface FileId {
  mtimeMs: number;
  ino: number;
  size: number;
}

function fileId(): FileId {
  const stat = statSync(logFile());
  return { mtimeMs: stat.mtimeMs, ino: stat.ino, size: stat.size };
}

describe("purge horaire — rien à purger", () => {
  it("ne réécrit PAS le fichier (mtime, ino et contenu identiques)", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "90", SWITCHY_CALLS_LOG_MAX_ENTRIES: "310000" });
    resetCallsLogState();
    const now = Date.now();
    seed(seedFresh(200, now));
    const before = raw();
    const idBefore = fileId();

    const result = compactCallsLog(now);

    expect(result).toEqual({ before: 200, after: 200, removed: 0 });
    const idAfter = fileId();
    // Aucune réécriture : ni le contenu, ni l'inode, ni le mtime ne bougent.
    expect(idAfter.ino).toBe(idBefore.ino);
    expect(idAfter.mtimeMs).toBe(idBefore.mtimeMs);
    expect(idAfter.size).toBe(idBefore.size);
    expect(raw()).toBe(before);
  });

  it("retourne sans lire tout le journal (temps quasi nul sur un gros journal)", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "90", SWITCHY_CALLS_LOG_MAX_ENTRIES: "310000" });
    resetCallsLogState();
    const now = Date.now();
    seed(seedFresh(20_000, now));
    const idBefore = fileId();

    const started = process.hrtime.bigint();
    const result = compactCallsLog(now);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

    expect(result.removed).toBe(0);
    expect(fileId().mtimeMs).toBe(idBefore.mtimeMs);
    // L'ancien chemin relisait et re-sérialisait les 20 000 entrées (~130 ms
    // mesurés) ; le court-circuit ne lit que la tête du fichier.
    expect(elapsedMs).toBeLessThan(50);
  });

  it("rétention désactivée et borne non atteinte : aucune réécriture non plus", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "0", SWITCHY_CALLS_LOG_MAX_ENTRIES: "100" });
    resetCallsLogState();
    seed(seedFresh(10, Date.now()));
    const idBefore = fileId();

    const result = compactCallsLog();

    expect(result).toEqual({ before: 10, after: 10, removed: 0 });
    expect(fileId().mtimeMs).toBe(idBefore.mtimeMs);
  });
});

describe("purge horaire — quelque chose à purger", () => {
  it("une entrée expirée ⇒ le fichier est réécrit et SEULE celle-là disparaît", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "7", SWITCHY_CALLS_LOG_MAX_ENTRIES: "0" });
    resetCallsLogState();
    const now = Date.now();
    const expired = entry("expiree", new Date(now - 8 * DAY).toISOString());
    const kept = [
      entry("garde-1", new Date(now - 6 * DAY).toISOString()),
      entry("garde-2", new Date(now - 2 * DAY).toISOString()),
      entry("garde-3", new Date(now - 60_000).toISOString()),
    ];
    seed([expired, ...kept]);
    const idBefore = fileId();

    const result = compactCallsLog(now);

    expect(result).toEqual({ before: 4, after: 3, removed: 1 });
    // Réécriture réelle (tmp + rename) : nouvel inode.
    expect(fileId().ino).not.toBe(idBefore.ino);
    expect(rawIds()).toEqual(["garde-1", "garde-2", "garde-3"]);
    expect(raw()).not.toContain("expiree");
  });

  it("trop d'entrées ⇒ même `slice` qu'avant le correctif (marge de 5 % conservée)", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "0", SWITCHY_CALLS_LOG_MAX_ENTRIES: "100" });
    resetCallsLogState();
    const now = Date.now();
    seed(seedFresh(150, now));

    const result = compactCallsLog(now);

    // max = 100 ⇒ step = 5 ⇒ on garde les 95 dernières, exactement comme avant.
    expect(result).toEqual({ before: 150, after: 95, removed: 55 });
    const ids = rawIds();
    expect(ids).toHaveLength(95);
    expect(ids[0]).toBe("c55");
    expect(ids[94]).toBe("c149");
  });

  it("la borne par NOMBRE déclenche bien la compaction depuis `logCall`", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "90", SWITCHY_CALLS_LOG_MAX_ENTRIES: "5" });
    resetCallsLogState();
    seed(seedFresh(5, Date.now()));

    logCall(entry("ajout"));

    // 6 > 5 : compaction immédiate (la marge de 5 % sur 5 vaut 1 ⇒ on garde 4).
    expect(rawIds()).toHaveLength(4);
    expect(rawIds()[3]).toBe("ajout");
  });
});

describe("purge horaire — cohérence du cache de lecture", () => {
  it("une entrée ajoutée APRÈS un court-circuit est bien lue", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "90", SWITCHY_CALLS_LOG_MAX_ENTRIES: "310000" });
    resetCallsLogState();
    const now = Date.now();
    seed(seedFresh(2, now));

    // Cache peuplé sur le fichier courant.
    expect(readAllCallsLog().map((item) => item.callId)).toEqual(["c0", "c1"]);

    // Purge horaire : rien à faire, le fichier n'est pas réécrit.
    const idBefore = fileId();
    expect(compactCallsLog(now).removed).toBe(0);
    expect(fileId().mtimeMs).toBe(idBefore.mtimeMs);
    expect(readAllCallsLog().map((item) => item.callId)).toEqual(["c0", "c1"]);

    // Écriture postérieure : la lecture suivante voit la nouvelle entrée
    // (invalidation par `mtime`/taille + remise à zéro du cache par `logCall`).
    logCall(entry("apres-court-circuit"));
    expect(readAllCallsLog().map((item) => item.callId)).toEqual(["c0", "c1", "apres-court-circuit"]);
  });

  it("un fichier modifié hors `logCall` (mtime + taille) invalide aussi le cache", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "90", SWITCHY_CALLS_LOG_MAX_ENTRIES: "310000" });
    resetCallsLogState();
    const now = Date.now();
    seed(seedFresh(2, now));
    expect(readAllCallsLog()).toHaveLength(2);

    seed([...seedFresh(2, now), entry("externe", new Date(now).toISOString())]);
    expect(compactCallsLog(now).removed).toBe(0);
    // Le court-circuit n'a pas servi des données périmées : la lecture re-stat le
    // fichier et re-parse parce que sa taille a changé.
    expect(readAllCallsLog().map((item) => item.callId)).toEqual(["c0", "c1", "externe"]);
  });
});

describe("purge horaire — robustesse", () => {
  it("première entrée sans horodatage exploitable ⇒ compaction complète (comportement d'avant)", () => {
    env.cleanup();
    env = makeTestEnv({ SWITCHY_CALLS_LOG_RETENTION_DAYS: "7", SWITCHY_CALLS_LOG_MAX_ENTRIES: "0" });
    resetCallsLogState();
    const now = Date.now();
    // La compaction d'avant supprimait toute entrée dont `ts` est inexploitable :
    // le court-circuit ne doit pas la laisser passer.
    const bad = { ...entry("sans-ts"), ts: "pas-une-date" } as CallLogEntry;
    seed([bad, entry("valide", new Date(now).toISOString())]);

    const result = compactCallsLog(now);

    expect(result).toEqual({ before: 2, after: 1, removed: 1 });
    expect(rawIds()).toEqual(["valide"]);
  });

  it("journal absent ⇒ aucun résultat, aucun fichier créé", () => {
    resetCallsLogState();
    expect(existsSync(logFile())).toBe(false);
    expect(compactCallsLog()).toEqual({ before: 0, after: 0, removed: 0 });
    expect(existsSync(logFile())).toBe(false);
  });

  it("journal vide ⇒ rien à faire, fichier non réécrit", () => {
    resetCallsLogState();
    writeFileSync(logFile(), "", { mode: 0o600 });
    const idBefore = fileId();

    expect(compactCallsLog()).toEqual({ before: 0, after: 0, removed: 0 });
    expect(fileId().mtimeMs).toBe(idBefore.mtimeMs);
    expect(readAllCallsLog()).toEqual([]);
  });
});
