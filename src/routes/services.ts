/**
 * Routes des services — `/api/services` (SESSION d'administration
 * obligatoire : une clé d'API y est refusée, y compris sur `/test`).
 *
 *   GET    /api/services             → liste des services nommés
 *   POST   /api/services             → création (validation : nom unique, providerId existant, bornes)
 *   POST   /api/services/:name/duplicate → COPIE d'un service (définition complète,
 *                                      nom neuf « <source>-copie », corps facultatif)
 *   POST   /api/services/:name/rename → RENOMMAGE (le nom EST l'identifiant
 *                                      appelé par les clients ; corps `{ name }`)
 *   PUT    /api/services/:name       → mise à jour
 *   DELETE /api/services/:name       → suppression
 *   POST   /api/services/:name/test  → TEST d'une étape (ou de la chaîne), résultat structuré
 *
 * ⚠️ Le test passe par le MÊME chemin de relais que la production
 * (`testServiceStep` → `relayServiceChat`/`attemptStep`) : aucune duplication de
 * la logique fournisseur, et l'appel est journalisé comme les autres.
 */
import { Router, type Request, type Response } from "express";
import {
  listServices,
  createService,
  duplicateService,
  renameService,
  updateService,
  deleteService,
  getService,
  runCatalogMutation,
} from "../catalog-store.js";
import { testServiceStep, TEST_TIMEOUT_MS } from "../llm/relay.js";
import { requestKeyName, requireCsrfForSession, rejectDefaultPassword } from "../middleware/api-auth.js";
import { ApiError, errorBody } from "../utils/api-error.js";

const router = Router();

// ── Bornes du test manuel d'étape (⚠️ c'est du QUOTA utilisateur) ──

/** Prompt par défaut : court, sans ambiguïté, facile à vérifier à l'œil. */
export const TEST_DEFAULT_PROMPT = "Réponds uniquement : ok";

/** Longueur maximale acceptée pour le prompt de test (garde-fou anti-dérive). */
export const TEST_MAX_PROMPT_CHARS = 4_000;

/** `max_tokens` par défaut et PLAFOND ABSOLU imposé côté serveur. */
export const TEST_DEFAULT_MAX_TOKENS = 64;
export const TEST_MAX_TOKENS = 256;

function testBody(body: unknown): { prompt: string; maxTokens: number; stepIndex?: number } {
  const record = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const errors: string[] = [];

  let prompt = TEST_DEFAULT_PROMPT;
  if (record.prompt !== undefined) {
    if (typeof record.prompt !== "string") errors.push("prompt: doit être une chaîne");
    else if (record.prompt.trim() === "") errors.push("prompt: ne peut pas être vide");
    else if (record.prompt.length > TEST_MAX_PROMPT_CHARS) {
      errors.push(`prompt: ${TEST_MAX_PROMPT_CHARS} caractères maximum`);
    } else prompt = record.prompt;
  }

  let maxTokens = TEST_DEFAULT_MAX_TOKENS;
  if (record.maxTokens !== undefined) {
    if (typeof record.maxTokens !== "number" || !Number.isFinite(record.maxTokens) || !Number.isInteger(record.maxTokens)) {
      errors.push("maxTokens: doit être un entier");
    } else if (record.maxTokens < 1) {
      errors.push("maxTokens: doit être supérieur ou égal à 1");
    } else {
      // Plafond SILENCIEUX vers le haut : une interface généreuse ne peut jamais
      // faire exploser la facture du fournisseur.
      maxTokens = Math.min(TEST_MAX_TOKENS, record.maxTokens);
    }
  }

  let stepIndex: number | undefined;
  if (record.stepIndex !== undefined && record.stepIndex !== null) {
    if (typeof record.stepIndex !== "number" || !Number.isInteger(record.stepIndex) || record.stepIndex < 0) {
      errors.push("stepIndex: doit être un entier positif ou nul");
    } else stepIndex = record.stepIndex;
  }

  if (errors.length > 0) throw ApiError.validation(errors);
  return { prompt, maxTokens, ...(stepIndex !== undefined ? { stepIndex } : {}) };
}

router.get("/", (_req: Request, res: Response) => {
  res.json({ services: listServices() });
});

router.post("/", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const service = await runCatalogMutation(() => createService(req.body));
    res.status(201).json({ service });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

// POST /api/services/:name/duplicate — copie d'un service CÔTÉ SERVEUR : la
// définition COMPLÈTE de la source est recopiée (étapes : provider, modèle,
// réflexion, `enabled` ; capacités ; `vision` tri-état ; `prioritaire`,
// `rolling`, `enabled`). Le corps est FACULTATIF : une liste blanche de
// surcharges (`name`, `description`, `principal`, `fallbacks`, `contextWindow`,
// `maxOutputTokens`, `vision`, `prioritaire`, `rolling`, `enabled`) permet de
// créer la copie avec un autre nom ou d'autres étapes. Un service ne porte
// AUCUN secret : la réponse est le service lui-même (`{ service }`).
router.post("/:name/duplicate", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const service = await runCatalogMutation(() => duplicateService(String(req.params.name), req.body));
    res.status(201).json({ service });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

// POST /api/services/:name/rename — RENOMMAGE d'un service.
//
// ⚠️ Le NOM d'un service est l'IDENTIFIANT que les clients envoient
// (`model: "Deepseek-Slow"` sur `/v1/chat/completions` et `/v1/responses`,
// `GET /v1/models/:id`) : renommer change ce que les clients doivent appeler.
// Rien d'autre ne bouge (étapes, capacités, réglages, `createdAt`, ordre) sinon
// `updatedAt`. Corps `{ name }` (liste blanche). Un service ne porte aucun
// secret : la réponse est le service lui-même (`{ service }`).
//
// Réponses : 200 `{ service }` (nom identique à l'actuel = 200 sans changement),
// 400 `VALIDATION_ERROR` (nom hors `NAME_PATTERN`, champ hors liste, nom
// manquant), 404 `NOT_FOUND` (service inconnu), 409 `CONFLICT` (nom déjà pris).
router.post("/:name/rename", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const service = await runCatalogMutation(() => renameService(String(req.params.name), req.body));
    res.json({ service });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

router.put("/:name", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const service = await runCatalogMutation(() => updateService(String(req.params.name), req.body));
    res.json({ service });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

router.delete("/:name", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    await runCatalogMutation(() => deleteService(String(req.params.name)));
    res.status(204).end();
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

/**
 * TEST d'une étape (bouton « Tester » par étape, et zone « Tester les modèles »).
 *
 * Corps : `{ stepIndex?: number, prompt?: string, maxTokens?: number }`
 *   - `stepIndex` absent → CHAÎNE COMPLÈTE (principal puis replis, comme la
 *     production) ;
 *   - `stepIndex: 0` → principal SEUL ;
 *   - `stepIndex: n` → repli n-1 SEUL (aucun repli derrière : on teste bien CETTE
 *     étape).
 *
 * Réponse 200 (même en cas d'échec fournisseur — le résultat est un DIAGNOSTIC) :
 * `{ ok, status, stepIndex, providerId, model, reasoning, latencyMs,
 *    tokens: { prompt, completion, reasoning }, text?, error?: { code, reason,
 *    message }, fellBack }`.
 *
 * 400 `VALIDATION_ERROR` (index hors bornes, prompt vide…), 404 `NOT_FOUND`
 * (service inconnu). ⚠️ Aucun secret, aucun corps amont brut, aucune URL de
 * fournisseur dans la réponse.
 */
router.post("/:name/test", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  let parsed: { prompt: string; maxTokens: number; stepIndex?: number };
  try {
    parsed = testBody(req.body);
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
    return;
  }

  // Nombre d'étapes connu AVANT l'appel : un index hors bornes est une erreur de
  // requête (400), pas un appel fournisseur inutile.
  const service = getService(String(req.params.name));
  if (!service) {
    res.status(404).json({ error: `service "${req.params.name}" not found`, code: "NOT_FOUND" });
    return;
  }
  if (parsed.stepIndex !== undefined && parsed.stepIndex >= 1 + service.fallbacks.length) {
    res.status(400).json({
      error: `stepIndex: doit être un entier entre 0 et ${service.fallbacks.length}`,
      code: "VALIDATION_ERROR",
      errors: [`stepIndex: doit être un entier entre 0 et ${service.fallbacks.length}`],
    });
    return;
  }

  try {
    const result = await testServiceStep({
      serviceName: service.name,
      body: {
        messages: [{ role: "user", content: parsed.prompt }],
        max_tokens: parsed.maxTokens,
      },
      ...(parsed.stepIndex !== undefined ? { stepIndex: parsed.stepIndex } : {}),
      timeoutMs: TEST_TIMEOUT_MS,
      keyName: requestKeyName(req),
      endpoint: "test",
    });
    res.json(result);
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

export default router;
