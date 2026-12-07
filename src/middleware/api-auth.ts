/**
 * Gardes d'authentification de l'API de Switchy.
 *
 * DEUX gardes, deux PORTÉES (cf. `index.ts`) :
 *   - `requireApiAuth` — routes CHAT (`/v1/*`, `/api/llm`, `/api/system`) :
 *     une CLÉ D'API valide (`Authorization: Bearer` ou `X-API-Key`) OU une
 *     SESSION d'administration (cookie signé HMAC). C'est le contrat des OUTILS
 *     (Pi-Web, Yuki, Kinoscribe…) : inchangé ;
 *   - `requireSession` — routes d'ADMINISTRATION (`/api/providers`, `/api/services`,
 *     `/api/settings`, `/api/keys`, `/api/calls`, `/api/dashboard`, `/api/native`) :
 *     la SESSION du navigateur UNIQUEMENT. Une clé y est refusée : une clé ne
 *     sert qu'à UTILISER les modèles, jamais à administrer. Il n'existe donc
 *     aucune « clé admin » — impossible d'escalader par une clé.
 *
 * ⚠️ Plus de « mode amorçage » : l'API n'est JAMAIS ouverte. Sans clé ni session
 * valide, la réponse est 401 `UNAUTHORIZED` (JSON, jamais l'interface).
 *
 * CSRF : les mutations autorisées par un COOKIE DE SESSION (auth « ambiante »)
 * exigent le double-submit `X-CSRF-Token` ; les appels scriptés (clé en en-tête)
 * ne sont pas concernés — leur contrat reste identique.
 *
 * Garde-fou mot de passe par défaut : tant que `isPasswordDefault` est vrai, une
 * action SENSIBLE demandée DEPUIS UNE SESSION est refusée en 403
 * `PASSWORD_NOT_CHANGED`. Se connecter, lire et changer le mot de passe restent
 * permis.
 */
import { type Request, type Response, type NextFunction } from "express";
import { extractApiKeys, validateKey, resolveKeyIdentity, recordUsage } from "../switchy-auth.js";
import { getSessionFromRequest, hasSessionCookie, verifyCsrfToken, isPasswordDefault } from "../session-store.js";

/**
 * Identité de l'appelant, attachée à la requête par `requireApiAuth` :
 * le NOM de la clé d'API utilisée (jamais sa valeur ni son hash), `"session"`
 * pour l'accès depuis l'interface web, `"inconnu"` quand aucune identité n'est
 * disponible (route non authentifiée, journal antérieur).
 */
export const KEY_NAME_SESSION = "session";
export const KEY_NAME_UNKNOWN = "inconnu";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Nom lisible de la clé d'API (ou `"session"` / `"inconnu"`) — JAMAIS un secret. */
      apiKeyName?: string;
    }
  }
}

/** Nom de la clé de la requête (jamais un secret) — `"inconnu"` par défaut. */
export function requestKeyName(req: Request): string {
  const name = typeof req.apiKeyName === "string" ? req.apiKeyName.trim() : "";
  return name === "" ? KEY_NAME_UNKNOWN : name;
}

/** Vrai si la requête porte une clé d'API valide OU une session admin valide. */
export function isApiAuthorized(req: Request): boolean {
  if (extractApiKeys(req).some((key) => validateKey(key))) return true;
  return getSessionFromRequest(req) !== null;
}

/**
 * Exige une clé d'API valide OU une session admin ; 401 sinon.
 * ⚠️ Réservé aux routes CHAT : l'ADMINISTRATION exige `requireSession`.
 */
export function requireApiAuth(req: Request, res: Response, next: NextFunction): void {
  for (const candidate of extractApiKeys(req)) {
    // ⚠️ UN SEUL passage : `resolveKeyIdentity` consulte les caches (positif puis
    // négatif) et renvoie l'identité. Un `validateKey` suivi d'un
    // `resolveIdentity` repayait loadKeys + scryptSync (~100 ms) à CHAQUE
    // requête relayée, hors cache.
    const identity = resolveKeyIdentity(candidate);
    if (identity) {
      recordUsage(identity.id);
      // ⚠️ Seul le NOM est attaché (et journalisé) : jamais la valeur ni le hash.
      req.apiKeyName = identity.name;
      next();
      return;
    }
  }
  if (getSessionFromRequest(req) !== null) {
    req.apiKeyName = KEY_NAME_SESSION;
    next();
    return;
  }
  res.status(401).json({
    error: "Authentication required",
    code: "UNAUTHORIZED",
    authRequired: true,
  });
}

/**
 * Exige une SESSION d'administration valide (cookie signé) et REFUSE une clé
 * d'API. C'est le garde des routes d'ADMINISTRATION (fournisseurs, services,
 * réglages, clés, journal, tableau de bord, relais natif) : une clé d'API ne
 * sert qu'à UTILISER les modèles, jamais à administrer le service.
 *
 * ⚠️ Aucun risque d'enfermement : `admin` (ou le mot de passe courant) reste
 * accepté par `POST /api/session/login`, qui émet précisément la session exigée.
 */
export function requireSession(req: Request, res: Response, next: NextFunction): void {
  if (getSessionFromRequest(req) === null) {
    res.status(401).json({
      error: "An admin session (browser login) is required for this action",
      code: "SESSION_REQUIRED",
      authRequired: true,
    });
    return;
  }
  req.apiKeyName = KEY_NAME_SESSION;
  next();
}

/** Exige le double-submit CSRF (en-tête `X-CSRF-Token` == cookie `switchy_csrf`). */
export function requireCsrf(req: Request, res: Response, next: NextFunction): void {
  if (!verifyCsrfToken(req)) {
    res.status(403).json({ error: "Invalid or missing CSRF token", code: "CSRF_FAILED" });
    return;
  }
  next();
}

/**
 * Exige le CSRF UNIQUEMENT quand l'authentification repose sur un cookie de
 * session (auth ambiante). Les appels scriptés (clé en en-tête) n'ont pas de
 * cookie : ils passent — leur contrat reste inchangé.
 *
 * ⚠️ Sur les montages d'ADMINISTRATION (`requireSession`), le cookie est par
 * construction TOUJOURS présent : ce garde y est donc équivalent à `requireCsrf`.
 */
export function requireCsrfForSession(req: Request, res: Response, next: NextFunction): void {
  if (hasSessionCookie(req)) {
    requireCsrf(req, res, next);
    return;
  }
  next();
}

/**
 * Garde-fou « mot de passe par défaut » : refuse une action sensible demandée
 * depuis une session tant que le mot de passe admin est resté le défaut.
 */
export function rejectDefaultPassword(req: Request, res: Response, next: NextFunction): void {
  if (getSessionFromRequest(req) !== null && isPasswordDefault()) {
    res.status(403).json({
      error: "The default admin password must be changed before performing this action",
      code: "PASSWORD_NOT_CHANGED",
    });
    return;
  }
  next();
}
