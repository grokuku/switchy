# Switchy — contrat d'API

Documente le contrat **réel** du service. Lot 2 : santé, configuration
(fournisseurs, services, réglages, clés). Le contrat de la passerelle
(`/api/*` de relais, streaming, journal) sera spécifié au Lot 3.

## Authentification — PUBLIC / CHAT / ADMIN

Trois catégories, trois règles. **Une clé d'API ne sert qu'à UTILISER les
modèles** : elle n'administre rien. Il n'existe donc **aucune « clé admin »** —
l'administration exige la **session** du navigateur (cookie `switchy_session`
signé HMAC, obtenu par `POST /api/session/login`), et c'est tout.

| Catégorie | Routes | Qui y accède |
| --- | --- | --- |
| **PUBLIC** | `GET /health`, `POST /api/session/login`, `GET /api/session` | personne / anonyme |
| **CHAT** | `POST /v1/chat/completions`, `GET /v1/models`, `GET /v1/models/:id`, `POST /v1/systemone`, `POST /api/llm/:service`, `POST /api/system/:service` | **clé d'API** (`Authorization: Bearer` ou `X-API-Key`) **ou** session |
| **ADMIN** | `/api/providers*`, `/api/services*` (dont `/:name/test`), `/api/settings`, `/api/keys*`, `/api/calls`, `/api/dashboard`, `ANY /api/native/:provider/*`, `WS /ws/activity` | **session uniquement** — une clé est refusée |

Sans identité valide, la réponse est 401 JSON (jamais l'interface). Deux codes
distincts disent **pourquoi** :

```json
{ "error": "Authentication required", "code": "UNAUTHORIZED", "authRequired": true }
```
```json
{ "error": "An admin session (browser login) is required for this action", "code": "SESSION_REQUIRED", "authRequired": true }
```

- `UNAUTHORIZED` : ni clé valide ni session (routes CHAT) ;
- `SESSION_REQUIRED` : une clé a bien été présentée, mais la route est
  d'administration — connectez-vous dans le navigateur.

Les **mutations d'administration** portent en plus le double-submit CSRF
(`X-CSRF-Token` == cookie `switchy_csrf`, 403 `CSRF_FAILED` sinon).

> ⚠️ Une clé ne peut donc **pas** créer une autre clé, révoquer une clé, changer
> le `baseUrl` d'un fournisseur, lancer un test facturé (`/api/services/:name/test`),
> ni lire le catalogue, les réglages, le journal ou le tableau de bord.

## GET /health

Liveness, aligné sur les autres services de l'écosystème. Public, sans clé.

```json
{ "service": "switchy", "status": "ok", "version": "0.1.0", "providers": 0, "services": 0 }
```

- `service` / `status` / `version` : forme historique, inchangée.
- `providers` / `services` : compteurs du catalogue (Lot 2).

## Fournisseurs — `/api/providers` (ADMIN : session)

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `GET` | `/api/providers` | Liste (clé jamais réaffichée) |
| `POST` | `/api/providers` | Création |
| `POST` | `/api/providers/:id/duplicate` | **Duplication** d'un fournisseur (clé comprise, jamais réaffichée) — `404` si la source n'existe pas |
| `PUT` | `/api/providers/:id` | Mise à jour |
| `DELETE` | `/api/providers/:id` | Suppression (refusée `409` si un service l'utilise) |
| `GET` | `/api/providers/:id/models` | Modèles du fournisseur (`?refresh=1` pour forcer) |
| `GET` | `/api/providers/:id/models/:model` | Capacités d'un modèle (contexte, vision, outils, réflexion) |

**Fournisseur** : `id`, `label`, `type` (`openai-compatible` \| `openai-responses` \|
`ollama-native` \| `anthropic` \| `google`), `baseUrl` (URL `/v1`), `nativeUrl?` (URL native, ex.
Ollama `/api/tags`), `systemOneUrl?` (URL **complète** de l'endpoint System One ;
absente = dérivée de `baseUrl` : `…/v1` → `…/v1/systemone`),
**`maxConcurrency?`** (appels simultanés du **compte** ;
absent = défaut global `SWITCHY_CONCURRENCY`, min 1 — `0` refusé),
`apiKey` (**secret**), `enabled`.

`openai-responses` : fournisseur étiqueté « Responses ». Le format de fil n'est
pas choisi par le type mais par l'ENDPOINT appelé (`POST /v1/responses` ⇒
`{baseUrl}/responses`) ; l'authentification (`Bearer`) et la découverte des
modèles (`GET {baseUrl}/models`) sont celles d'`openai-compatible`.

Les deux routes `/models` interrogent le fournisseur avec **sa clé** (OpenAI-
compatible `GET {baseUrl}/models` ; Ollama natif `GET {nativeUrl}/api/tags` et
`POST {nativeUrl}/api/show`), avec cache court ; fournisseur injoignable → `502`,
clé refusée → `502` `PROVIDER_AUTH_ERROR`.

⚠️ **La clé d'API d'un fournisseur n'est JAMAIS renvoyée en clair** : la vue
publique la remplace par `{ "configured": bool, "preview": "••••" }`.

Sémantique du champ `apiKey` :
- **absent ou chaîne vide** → inchangé ;
- `null` → efface la clé (sentinelle explicite) ;
- chaîne non vide → remplace la clé.

### `POST /api/providers/:id/duplicate` — copie d'un fournisseur

Copie **côté serveur** d'un fournisseur, **clé d'API comprise** : celle-ci reste
en base et ne transite jamais par le navigateur (réponse = vue publique,
`apiKey: { configured, preview }`). Utile quand la clé ne peut pas être
régénérée : on duplique, **avec un autre type si besoin**, puis on édite le
reste (`PUT`).

- **Copié** : `apiKey`, `type`, `baseUrl`, `nativeUrl`, `systemOneUrl`,
  `maxConcurrency`, `enabled`.
- **Réinitialisé** : `id` (neuf, libre : `<source>-copie`, puis `-copie-2`,
  `-copie-3`…), `label` (`<libellé source> (copie)`, borné à 200 caractères),
  `createdAt` / `updatedAt`.
- **Corps (facultatif)** : liste blanche de **surcharges** appliquées à la
  copie — `id`, `label`, `type` (validé : type inconnu ⇒ `400`), `baseUrl`,
  `nativeUrl`, `systemOneUrl`, `maxConcurrency`, `enabled`. Un champ hors liste
  (dont **`apiKey`**) ⇒ `400` : la clé de la source est recopiée telle quelle et
  ne se réécrit pas par la duplication (l'édition de la copie sert à ça).
  `null`/`""` sur `nativeUrl`/`systemOneUrl`/`maxConcurrency` efface le champ
  hérité de la source.
- **Réponse** : `201` `{ "provider": … }` (même forme que `POST /api/providers`,
  `modelCount` compris). La source n'est **pas** modifiée (son `type`, figé en
  édition, reste tel quel).
- **Erreurs** : `404` si le fournisseur source n'existe pas ; `409` si l'`id`
  de surcharge est déjà pris ; `400` si une surcharge est invalide (type, URL,
  nombre, champ hors liste). Une source **sans clé** se duplique quand même
  (`apiKey.configured: false`).

## Services — `/api/services` (ADMIN : session)

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `GET` | `/api/services` | Liste des services nommés |
| `POST` | `/api/services` | Création |
| `POST` | `/api/services/:name/duplicate` | **Duplication** d'un service (définition complète, nom neuf) — `404` si la source n'existe pas |
| `POST` | `/api/services/:name/rename` | **Renommage** (le nom = l'identifiant appelé par les clients) — `404` si le service n'existe pas |
| `PUT` | `/api/services/:name` | Mise à jour |
| `DELETE` | `/api/services/:name` | Suppression |

**Service** : `name`, `description`, `principal` `{providerId, model, reasoning, enabled}`,
`fallbacks[]` (mêmes champs, ordonnés), `contextWindow`, `maxOutputTokens`,
`vision` (tri-état : `true` / `false` / **absent** = non déclarée ; `null`
à la mise à jour efface la déclaration — l'absence n'est jamais convertie en
`false`), **`prioritaire`** (booléen : ses appels passent avant les autres quand
une place se libère chez le fournisseur), **`rolling`** (ne pas patienter : une
étape pleine est sautée) et `enabled`.

**`enabled` d'une ÉTAPE** (principal comme repli) : défaut `true`, booléen
**strict** (`"false"` → `400`). Une étape à `false` est **conservée** (position,
libellé `principal`/`repli n`, réglages) mais **sautée** à l'exécution, avec le
motif de journal `step_disabled` — distinct de `saturated` (charge) et des
erreurs fournisseur. Le `enabled` du SERVICE reste **maître** : service éteint =
rien n'est appelé. Le principal peut être éteint sans casser le service (la
chaîne démarre sur le premier repli actif) ; **toutes** les étapes éteintes →
`503` `NO_ENABLED_STEP`, sans aucun appel fournisseur.

> Migration douce : un ancien `catalog.json` contenant `reservations` reste
> lisible — le champ est **ignoré**, `prioritaire` vaut `false` par défaut ; une
> étape **sans** `enabled` vaut `true` (activée).

### `POST /api/services/:name/duplicate` — copie d'un service

Copie **côté serveur** d'un service : la **définition complète** de la source
est recopiée dans un enregistrement **distinct** (aucune référence partagée).
Un service ne porte **aucun secret** : la réponse est le service lui-même.

- **Copié** : `description`, `principal` et `fallbacks` (provider, modèle,
  réflexion, `enabled` **par étape**), `contextWindow`, `maxOutputTokens`,
  `vision` (tri-état), `prioritaire`, `rolling`, `enabled`.
- **Réinitialisé** : `name` (neuf, libre : `<source>-copie`, puis `-copie-2`,
  `-copie-3`…), `createdAt` / `updatedAt`.
- **Corps (facultatif)** : liste blanche de **surcharges** — `name`,
  `description`, `principal`, `fallbacks`, `contextWindow`, `maxOutputTokens`,
  `vision`, `prioritaire`, `rolling`, `enabled` — validées par les MÊMES règles
  que `POST /api/services` (fournisseur inconnu dans une étape ⇒ `400`). Un
  champ hors liste ⇒ `400`.
- **Réponse** : `201` `{ "service": … }` (même forme que `POST /api/services`).
  La source n'est **pas** modifiée.
- **Erreurs** : `404` si le service source n'existe pas ; `409` si le `name` de
  surcharge est déjà pris ; `400` si une surcharge est invalide (nom hors
  `NAME_PATTERN` — pas de parenthèses —, capacités hors bornes…).

**Validation** (réponses `400` `VALIDATION_ERROR` avec `errors[]`) : nom unique
(`409` `CONFLICT` si dupliqué), `providerId` existant, bornes numériques
(`contextWindow` ∈ [1, 100 000 000], `maxOutputTokens` ∈ [1, 10 000 000],
`maxConcurrency` ∈ [1, 1000], ≤ 16 replis).

### `POST /api/services/:name/rename` — renommage d'un service

Renomme un service **en place** : seul le `name` change (étapes, capacités,
`prioritaire`, `rolling`, `enabled`, `createdAt` et **l'ordre** dans la liste
sont intacts ; `updatedAt` est touché).

⚠️ **Le nom d'un service EST l'identifiant que les clients envoient** :
`model: "Deepseek-Slow"` sur `POST /v1/chat/completions` et
`POST /v1/responses`, `GET /v1/models/:id` ; il figure aussi dans
`GET /v1/models`. Après un renommage, **l'ancien nom ne répond plus** : chaque
client (Pi-Web, Yuki…) doit être mis à jour.

⚠️ **L'historique d'appels n'est pas migré** : le journal enregistre le nom du
service **par appel** — l'activité d'avant et d'après le renommage forme deux
séries distinctes (filtre `?service=` de `/api/calls`, tableau de bord).
Rien d'autre ne référence un service par son nom côté serveur (les niveaux de
réflexion appris sont indexés `provider|model`, la clé d'affinité porte sur le
fournisseur, les étapes portent `providerId`).

- **Corps** : `{ "name": "…" }` — liste blanche (`name` seul ; un autre champ
  ⇒ `400`).
- **Réponse** : `200` `{ "service": … }` (même forme que `PUT /api/services/:name`).
  Un `name` **identique** à l'actuel répond `200` sans rien écrire (idempotent).
- **Erreurs** : `404` `NOT_FOUND` si le service n'existe pas ; `400`
  `VALIDATION_ERROR` si le nom manque ou sort de `NAME_PATTERN` (lettres,
  chiffres, espace, point, souligné, tiret ; 63 caractères max ; **pas de
  parenthèses**) ; `409` `CONFLICT` si le nom est déjà pris (aucun écrasement).

```sh
curl -X POST http://switchy.local:3008/api/services/Deepseek-Slow/rename \
  -H 'Content-Type: application/json' -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  -d '{"name":"Deepseek-Rapide"}'
```

## Réglages — `/api/settings` (ADMIN : session)

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `GET` | `/api/settings` | Réglages groupés (valeur effective OU secret masqué) |
| `POST` | `/api/settings` | Écrit `$SWITCHY_DATA_DIR/config.json` |

Modèle de résolution : **`env ?? fichier ?? défaut`**. Chaque réglage porte sa
`source` (`env` \| `file` \| `default`), `editable` (faux si verrouillé par
l'env), `restartRequired`. Un réglage de type `secret` n'est JAMAIS réaffiché :
`{ configured, preview: "••••" }`.

Corps de `POST` : `{ "settings": { "SWITCHY_CONCURRENCY": "5", "SWITCHY_API_KEY": null } }`
(champ vide = inchangé, `null` = efface). Réglage verrouillé par l'env → `409`
`LOCKED_BY_ENV` ; valeur invalide → `400` `VALIDATION_ERROR`.

## Clés — `/api/keys` (ADMIN : session)

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `GET` | `/api/keys` | Liste (aperçu masqué ; jamais le secret ni le hash) |
| `POST` | `/api/keys` | Création ; renvoie le **secret une seule fois** |
| `DELETE` | `/api/keys/:id` | Révocation |

Les clés sont hachées (**scrypt**, sel par clé) dans
`$SWITCHY_DATA_DIR/switchy-keys.json` (0600).

## Tableau de bord — `/api/dashboard` (ADMIN : session)

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `GET` | `/api/dashboard?window=24h\|7d\|30d\|90d` | Tout l'onglet « Activité » en **une seule** réponse |

`window` est un paramètre d'**affichage** : absent, vide ou inconnu → `24h`
(jamais de `400`). La fenêtre pilote les agrégats ET les séries ; les blocs
`live` (« en ce moment ») et `recent` (« les plus récents ») y sont
**indépendants**.

### Direct `WS /ws/activity` — session obligatoire

Le temps réel de l'onglet « Activité » est poussé par **une seule** socket
(`GET /ws/activity`, handshake WebSocket RFC 6455, **lecture seule**) : frames
`snapshot`, `live` et `call`. Elle exige la **SESSION** (cookie `switchy_session`
signé) : une clé d'API est refusée au handshake (`401 SESSION_REQUIRED`), comme
sur `GET /api/dashboard`. Le navigateur envoie son cookie automatiquement —
`new WebSocket(url)` d'une page **same-origin** — donc **l'interface n'a rien à
changer**. Un client ne reçoit que l'état déjà affiché par `GET /api/dashboard`
(aucun secret, aucun prompt).

### Champs

| Champ | Sens |
| --- | --- |
| `generatedAt` | instant du calcul (ISO) |
| `window` | fenêtre **normalisée** (`24h` \| `7d` \| `30d` \| `90d`) |
| `windowHours` | durée de la fenêtre en heures (24 / 168 / 720 / 2160) |
| `live` | concurrence par fournisseur à l'instant du calcul |
| `activity` | appels logiques, réussite, replis, latence de la fenêtre |
| `tokens` | tokens `total` / `byService` / `byProvider` de la fenêtre |
| `byKey` | statistiques par **nom** de clé (+ appels en vol) |
| `recent` | dernières tentatives (≤ 12, indépendant de la fenêtre) |
| `series` | séries temporelles des graphiques (voir ci-dessous) |
| `coverage` | couverture réelle du journal sur la fenêtre |

### `series` — barème de granularité

| Fenêtre | Pas | Points |
| --- | --- | --- |
| `24h` | 1 h | 24 |
| `7d` | 1 h | **168** |
| `30d` | 1 jour | 30 |
| `90d` | 1 jour | 90 |

```jsonc
"series": {
  "calls":   { "labels": ["14h", …], "buckets": [ { "ok": 3, "aborted": 0, "error": 1 }, … ] },
  "tokens":  { "labels": ["14h", …], "buckets": [ { "prompt": 120, "completion": 40 }, … ] },
  "latency": { "labels": ["14h", …], "buckets": [ { "avgMs": 820, "maxMs": 1900, "samples": 4 }, … ] },
  "byKey":   [ { "key": "session", "calls": 42, "share": 0.62 }, … ]
}
```

- **Seaux de longueur FIXE**, couvrant exactement `[now − durée, now]` — les
  trois premières séries partagent les **mêmes bornes**. Les créneaux vides sont
  présents (c'est ce qui permet de dessiner un trou).
- **`labels` produits côté serveur** (heure locale du serveur) : `14h` (24 h),
  `12/03 14h` (7 j), `12/03` (30 j / 90 j). Aucune conversion de fuseau côté client.
- ⚠️ **`null` ≠ `0`** : un créneau sans donnée vaut `null` pour `tokens` et
  `latency` (aucune mesure ≠ mesure nulle) ; pour `calls`, un créneau sans appel
  est un **zéro légitime** `{ok:0, aborted:0, error:0}`. Les tentatives
  `skipped` (jamais exécutées) ne sont comptées dans aucun des trois compteurs.
- `byKey[].share` = `calls / appels de la fenêtre` (`0` si aucun appel, jamais
  `NaN`).

### `coverage` — garde-fou anti-mensonge

```jsonc
"coverage": { "from": "2026-12-01T09:00:00.000Z", "to": "2026-12-02T09:00:00.000Z", "complete": true, "reason": null }
```

`from` = plus ancienne donnée réellement disponible dans la fenêtre (ou la borne
basse si le journal est plus ancien) ; `to` = instant du calcul.
`complete: false` signale que le journal ne remonte **pas** jusqu'à la borne
basse (`reason: "retention"`, ou `"no-data"` si le journal est vide) :
une fenêtre de 90 j sur un journal de 7 j ne doit **jamais** s'afficher comme
« 83 jours sans appel » — l'interface annonce « données depuis le … ».

## Journal d'appels — `/api/calls` (ADMIN : session)

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `GET` | `/api/calls` | Tentatives journalisées (plus récent d'abord) + bilan des replis |

Pagination `limit` (défaut 50, max 500) / `offset` (défaut 0) ; filtres
`service` et `result` (`ok` \| `error` \| `aborted` \| `skipped`).

Chaque **tentative** est une entrée JSONL (`$SWITCHY_DATA_DIR/calls.jsonl`) :

| Champ | Sens |
| --- | --- |
| `ts` | horodatage ISO de fin de tentative |
| `callId` | identifiant de l'**appel logique**, commun à toutes ses tentatives |
| `service` | service nommé appelé |
| `attempt` | rang : `0` = principal, `1..` = repli n° |
| `isFallback` | `true` ⇔ cette tentative EST un repli (= `attempt > 0`) |
| `provider` / `model` | fournisseur et modèle visés |
| `result` | `ok` \| `error` \| `aborted` \| `skipped` |
| `status` | code HTTP amont (absent si échec réseau) |
| `reason` | motif **catégorisé** (voir ci-dessous) |
| `durationMs`, `tokens?`, `stream?` | durée, consommation, streaming |

`reason` appartient à une **liste blanche fermée** : `quota` (quota/limite
d'usage épuisé), `rate_limit` (429 de débit), `overloaded` (503), `auth_error`
(401/403), `network_error`, `upstream_error`. **Jamais** de clé, de prompt ni de
corps fournisseur dans le journal.

La réponse porte aussi `summary` (bilan des replis, **non filtré**) :
`windowHours`, `total`, `last24h`, `byService`, `byFallbackProvider`, `reasons`.
Les entrées antérieures à ce lot (sans `callId`/`reason`/`isFallback`) restent
lisibles et comptées (`attempt > 0` ⇒ repli).

### Politique de repli

Le relais bascule du principal vers les replis sur `404`, `408`, `409`, `429`,
les `5xx` et les échecs réseau. Il **ne bascule pas** sur une erreur manifeste de
la requête (`400`, `405`, `406`, `413`, `415`, `422`) **ni sur un échec
d'authentification** (`401`, `403`) : une clé invalide/expirée ne sera pas valide
chez le fournisseur suivant, et basculer vers un repli payant masquerait un
simple problème de configuration. L'échec est alors relayé tel quel et
journalisé avec `reason: "auth_error"`.

## API « System One » — `/api/system/:service` et `/v1/systemone` (CHAT : clé ou session)

Second **type d'API**, géré **nativement** : ce n'est pas du chat. Le client
envoie un `state` (texte ou JSON) et un **schéma de questions typées** ; le
modèle de décision (ex. `clef`, Ollama Cloud) rend une décision par question en
une passe, sans générer de texte.

| Méthode | Chemin | Effet |
| --- | --- | --- |
| `POST` | `/api/system/:service` | Relais pour le service nommé (canonique) |
| `POST` | `/v1/systemone` | Même chemin que le fournisseur, `model` = nom du service |

**Corps relayé TEL QUEL** (contrat Ollama `POST /v1/systemone`) :

```json
{
  "model": "triage",
  "state": { "ticket": "…" },
  "questions": {
    "team":    { "type": "choice", "instructions": "…", "criteria": { "billing": "…", "technical": "…" } },
    "refund":  { "type": "noul", "instructions": "…" },
    "urgency": { "type": "score", "instructions": "…", "criteria": ["Routine", "Soon", "Urgent"] }
  }
}
```

- **seul `model` est remplacé** (par le modèle réel de l'étape du service) ;
- `state`, `questions`, `images?`, `keep_alive?` passent inchangés ; aucune
  conversion vers/du format chat ;
- **aucun contrôle de génération** n'est ajouté (`reasoning_effort` compris) :
  le fournisseur les refuse (`400`) ;
- **pas de streaming** (la doc Ollama ne le prévoit pas) : la réponse est un
  unique corps JSON `{ model, answers, usage }`, relayé sans transformation ;
- l'auth, les clés (jamais celle du client), la concurrence par fournisseur, les
  replis, l'affinité, le mode rolling, `keyName`, le journal et le tableau de
  bord sont **ceux du relais chat** ;
- le **journal ne contient ni `state` ni `questions`** (contenu utilisateur),
  seulement les métadonnées habituelles.

Validation locale (`400 VALIDATION_ERROR`) : `state` non vide, `questions`
(1 à 64) avec `type` ∈ `choice`/`noul`/`score` et `instructions` non vides,
`score` à 2–10 niveaux, `choice` à au moins 2 options.

## Interface web

Servie depuis `public/` (vanilla, sans build), montée **après** `/health` et
`/api/*`. Aucun **fallback SPA** : une route inconnue répond 404 (l'index n'est
jamais servi pour une URL arbitraire). Trois onglets : **Services**,
**Fournisseurs**, **Réglages** — CRUD complet, sans jamais éditer un fichier.

## À venir (Lot 4)

- Relais transparent vers les fournisseurs (streaming SSE, tool-calling) et
  relais de l'API native Ollama (`/api/tags`, capacités) : **en place**.
- Comptage des appels en vol **par fournisseur** : **en place**.
- Replis, journal d'appels et compteur de replis : **en place** (voir
  « Journal d'appels »). Reste : le tableau de bord dédié.
