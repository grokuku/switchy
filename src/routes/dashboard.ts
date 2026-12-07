/**
 * Tableau de bord d'activité — `GET /api/dashboard` (SESSION d'administration
 * obligatoire : une clé d'API y est refusée, cf. `src/index.ts`).
 *
 * Réponse UNIQUE pour tout l'onglet « Activité » : l'interface se rafraîchit
 * toutes les ~5 s et évite ainsi de multiplier les appels. Aucune donnée
 * sensible (le journal ne contient ni clé, ni prompt, ni corps).
 *
 * FENÊTRE : `?window=24h|7d|30d|90d` (défaut `24h`). C'est un paramètre
 * d'AFFICHAGE : une valeur absente, vide ou inconnue retombe sur `24h` — jamais
 * de 400, le tableau de bord doit toujours s'afficher. La fenêtre est propagée
 * aux agrégats ET aux séries temporelles (mêmes bornes pour les deux).
 * Les blocs `live` et `recent` restent indépendants de la fenêtre.
 */
import { Router, type Request, type Response } from "express";
import { buildDashboard } from "../llm/dashboard.js";

const router = Router();

router.get("/", (req: Request, res: Response) => {
  res.json(buildDashboard(Date.now(), req.query.window));
});

export default router;
