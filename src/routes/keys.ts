/**
 * Routes des clés d'API de Switchy — `/api/keys` (SESSION d'administration
 * obligatoire : une clé d'API y est refusée — une clé ne sert qu'à utiliser les
 * modèles, jamais à en créer ou en révoquer une autre).
 *
 *   GET    /api/keys       → liste (aperçu masqué, jamais le secret ni le hash)
 *   POST   /api/keys       → création ; renvoie le SECRET UNE SEULE FOIS
 *   DELETE /api/keys/:id   → révocation
 *
 * ⚠️ Ces clés sont destinées aux OUTILS (Pi-Web, Yuki, Kinoscribe…). Elles se
 * créent désormais APRÈS connexion depuis l'interface. Mutations depuis une
 * session : CSRF exigé, et refusées tant que le mot de passe admin est le
 * défaut (403 `PASSWORD_NOT_CHANGED`).
 */
import { Router, type Request, type Response } from "express";
import { listKeys, createKey, revokeKey, runKeysMutation } from "../switchy-auth.js";
import { requireCsrfForSession, rejectDefaultPassword } from "../middleware/api-auth.js";

const router = Router();

router.get("/", (_req: Request, res: Response) => {
  res.json({ keys: listKeys() });
});

router.post("/", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { name?: unknown };
  if (typeof body.name !== "string" || body.name.trim() === "") {
    return res.status(400).json({ error: "name is required", code: "VALIDATION_ERROR" });
  }
  const name = body.name;
  try {
    const { key, secret } = await runKeysMutation(() => createKey(name));
    res.status(201).json({ key, secret });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(400).json({ error: message, code: "VALIDATION_ERROR" });
  }
});

router.delete("/:id", requireCsrfForSession, rejectDefaultPassword, async (req: Request, res: Response) => {
  if (!(await runKeysMutation(() => revokeKey(String(req.params.id))))) {
    return res.status(404).json({ error: "key not found", code: "NOT_FOUND" });
  }
  res.status(204).end();
});

export default router;
