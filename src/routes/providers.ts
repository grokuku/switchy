/**
 * Routes des fournisseurs — `/api/providers` (SESSION d'administration
 * obligatoire : une clé d'API y est refusée).
 *
 *   GET    /api/providers       → liste (clé jamais réaffichée)
 *   POST   /api/providers       → création
 *   POST   /api/providers/:id/duplicate → COPIE d'un fournisseur (clé comprise,
 *                                  jamais réaffichée ; 404 si la source n'existe pas)
 *   PUT    /api/providers/:id   → mise à jour (champ vide = inchangé, null = efface)
 *   DELETE /api/providers/:id   → suppression (refusée si un service l'utilise)
 *
 *   GET    /api/providers/:id/models        → modèles exposés (sélecteur de modèle)
 *   GET    /api/providers/:id/models/:model → capacités d'un modèle (contexte, vision…)
 *
 * Forme de la LISTE (stable, enrichie EN PLACE — additif) :
 *
 *   { providerId, models: [{ id, label, contextWindow?, maxOutputTokens?,
 *                            capabilities?: { vision, tools, thinking },
 *                            reasoningLevels? }] }
 *
 * `id` et `label` gardent leur sens d'origine (identifiant wire / libellé
 * lisible) ; les autres champs ne sont présents que si le fournisseur les
 * déclare dans la MÊME réponse `GET {baseUrl}/models` — aucun appel
 * supplémentaire, donc aucun coût réseau par modèle.
 *
 * Les deux routes de découverte interrogent le FOURNISSEUR avec SA clé (jamais
 * celle du client) et sont protégées par l'authentification de Switchy.
 */
import { Router, type Request, type Response } from "express";
import {
  listProviders,
  createProvider,
  duplicateProvider,
  updateProvider,
  deleteProvider,
  toPublicProvider,
  runCatalogMutation,
} from "../catalog-store.js";
import { describeProviderModel, listProviderModels, cachedModelCount } from "../llm/model-catalog.js";
import { errorBody } from "../utils/api-error.js";
import { requireCsrfForSession, rejectDefaultPassword } from "../middleware/api-auth.js";

const router = Router();

/** Fournisseur public enrichi du compteur de modèles (calculé en mémoire,
 * jamais par appel réseau au fournisseur). */
function toPublicProviderWithCount(provider: ReturnType<typeof listProviders>[number]) {
  const record = provider as unknown as Record<string, unknown>;
  const storedModels = record.models
    ?? record.modelIds
    ?? record.availableModels
    ?? record.modelList;
  let count: number | undefined;
  if (Array.isArray(storedModels)) count = storedModels.length;
  else if (storedModels && typeof storedModels === "object") count = Object.keys(storedModels as Record<string, unknown>).length;
  if (count === undefined) count = cachedModelCount(provider.id) ?? 0;
  return { ...toPublicProvider(provider), modelCount: count };
}

router.get("/", (_req: Request, res: Response) => {
  res.json({ providers: listProviders().map(toPublicProviderWithCount) });
});

/** `?refresh=1` contourne le cache court (bouton « rafraîchir » de l'interface). */
function wantsRefresh(req: Request): boolean {
  const value = String(req.query.refresh ?? "").toLowerCase();
  return value === "1" || value === "true";
}

/** Décodage défensif d'un nom de modèle (le `%` littéral ne doit jamais lever). */
function decodeModel(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

// GET /api/providers/:id/models — liste des modèles du fournisseur (avec les
// métadonnées que le fournisseur expose : contexte, sortie max, capacités).
router.get("/:id/models", async (req: Request, res: Response) => {
  try {
    const models = await listProviderModels(String(req.params.id), { refresh: wantsRefresh(req) });
    res.json({ providerId: String(req.params.id), models });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

// GET /api/providers/:id/models/:model — capacités d'un modèle (route wildcard :
// un identifiant peut contenir `/` — ex. `vendor/model`).
router.get("/:id/models/*", async (req: Request, res: Response) => {
  try {
    const model = decodeModel(String((req.params as Record<string, unknown>)[0] ?? "")).trim();
    if (model === "") {
      res.status(400).json({ error: "model: required in the URL", code: "VALIDATION_ERROR" });
      return;
    }
    const details = await describeProviderModel(String(req.params.id), model, { refresh: wantsRefresh(req) });
    res.json({ model: details });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

router.post("/", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const provider = await runCatalogMutation(() => createProvider(req.body));
    res.status(201).json({ provider: toPublicProviderWithCount(provider) });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

// POST /api/providers/:id/duplicate — copie d'un fournisseur CÔTÉ SERVEUR, clé
// d'API comprise (utile quand la clé ne peut pas être régénérée : on duplique
// puis on édite les autres paramètres). Le corps est FACULTATIF : une liste
// blanche de surcharges (`type`, `label`, `id`, `baseUrl`, `nativeUrl`,
// `systemOneUrl`, `maxConcurrency`, `enabled`) permet de créer la copie avec un
// type DIFFÉRENT de la source (ex. `openai-responses`) — `apiKey` n'en fait pas
// partie, et la clé n'est JAMAIS renvoyée (`toPublicProvider`).
router.post("/:id/duplicate", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const provider = await runCatalogMutation(() => duplicateProvider(String(req.params.id), req.body));
    res.status(201).json({ provider: toPublicProviderWithCount(provider) });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

router.put("/:id", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    const provider = await runCatalogMutation(() => updateProvider(String(req.params.id), req.body));
    res.json({ provider: toPublicProviderWithCount(provider) });
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

router.delete("/:id", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  try {
    await runCatalogMutation(() => deleteProvider(String(req.params.id)));
    res.status(204).end();
  } catch (err) {
    const { status, body } = errorBody(err);
    res.status(status).json(body);
  }
});

export default router;
