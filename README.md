# Switchy

**Passerelle LLM centralisée** de l'écosystème **holaf** : elle expose des
**services LLM nommés** (ex. `Deepseek-Fast`) — principal + replis ordonnés,
niveau de réflexion, taille de contexte, tokens de sortie max, vision,
priorité — que les autres projets (Pi-Web, Yuki, Kinoscribe,
Docky, protocore…) appellent **par nom de service**, jamais par modèle de
fournisseur.

Objectifs du service :

- **Relayer** les appels vers les fournisseurs (transparent : streaming SSE,
  tool-calling) et **relayer aussi l'API native Ollama** (`/api/tags`,
  capacités) — sans quoi la découverte des modèles côté Pi-Web serait cassée.
- **Compter les appels en vol PAR FOURNISSEUR** : la limite appartient au
  **compte** du fournisseur (ex. Ollama Pro autorise 3 requêtes simultanées par
  compte, toutes clés confondues). Chaque fournisseur a son propre « seau » :
  deux fournisseurs ne se limitent **jamais** mutuellement. Le service, lui,
  porte seulement un indicateur **« prioritaire »** (ses appels passent en
  premier quand une place se libère) — intrinsèque, sans en-tête client.
- Tenir un **journal d'appels** (un repli silencieux est un changement de
  qualité invisible).

> **Rien n'est obligatoire** : chaque projet peut rester en direct. Ce n'est
> **pas** une brique holaf — les conventions communes vivent dans `holaf-lib`
> (voir [`AGENTS.md`](./AGENTS.md)).

## État actuel — Lot 1 (fondations) + Lot 2 (modèle de données & configuration)

- Socle serveur Express, limitation de débit, `GET /health`, port **3008**.
- **Modèle de données** (Lot 2) : fournisseurs et services nommés vivent dans
  `$SWITCHY_DATA_DIR/catalog.json` (source de vérité versionnable, écriture
  atomique, permissions `0600`). Réglages scalaires dans `config.json`
  (`env ?? fichier ?? défaut`). Clés d'API hachées (scrypt) dans
  `switchy-keys.json`.
- **API de configuration** (Lot 2) : `GET/POST/PUT/DELETE /api/providers`,
  `GET/POST/PUT/DELETE /api/services`, `GET/POST /api/settings`,
  `GET/POST/DELETE /api/keys` — **ADMINISTRATION : session obligatoire** (cookie
  du navigateur), une clé d'API y est refusée. Les secrets ne sont jamais
  réaffichés.
- **Portée des clés d'API** : une clé ne sert qu'à **utiliser les modèles**
  (`POST /v1/chat/completions`, `GET /v1/models`, `GET /v1/models/:id`,
  `POST /v1/systemone`, `POST /api/llm/:service`, `POST /api/system/:service`) —
  clé **ou** session. Tout le reste est ADMIN (session seule) : fournisseurs,
  services, réglages, clés, journal d'appels, tableau de bord,
  `/api/native/:provider/*` et le direct `WS /ws/activity`. Il n'existe donc
  **aucune « clé admin »** : impossible d'escalader par une clé. Aucun « mode
  amorçage » : l'API n'est jamais ouverte sans identité valide.
- **Découverte des modèles** : `GET /api/providers/:id/models` (liste pour le
  formulaire de service) et `GET /api/providers/:id/models/:model` (capacités :
  contexte, vision, outils, réflexion). Switchy interroge le fournisseur avec
  **sa clé** (OpenAI-compatible `GET /models` ; Ollama natif `GET /api/tags` et
  `POST /api/show`), avec cache court.
- Interface web **pleine largeur** servie sans build : onglets **Services**
  (CRUD, principal + replis ordonnés, capacités), **Fournisseurs** (CRUD, clé
  jamais réaffichée) et **Réglages** (badges source, « redémarrage requis »,
  secrets masqués) — **toute la configuration se fait depuis l'interface**.
- Cinq briques holaf-lib **vendorisées** (`public/vendor/holaf/`), avec
  empreintes pinnées et garde-fou CI hors réseau.
- Image Docker **non-root**, `HEALTHCHECK` sur `/health`, publiée par GitHub
  Actions sur GHCR ; le `docker-compose.yml` **tire** l'image, il ne la
  reconstruit pas en production.
- Tests vitest + supertest, **aucun accès réseau**.

À venir : **cœur du gateway** (relais transparent + comptage global, journal,
replis), **tableau de bord**, **pilote Yuki**.

## Démarrage

```bash
npm install
cp .env.example .env      # adapter si besoin
npm run dev               # tsx watch (défaut : 0.0.0.0:3008)
```

## Mot de passe administrateur

La connexion à l'interface se fait par **mot de passe** (un seul compte :
`admin`), matérialisée par un cookie de session signé HMAC. Les **clés d'API**
(onglet Réglages / `SWITCHY_API_KEY`) restent le contrat des OUTILS pour
**utiliser les modèles** — elles ne se confondent pas avec la connexion de
l'humain et ne donnent **aucun** droit d'administration.

### Première connexion

- Mot de passe par défaut : **`admin`**.
- Il n'est accepté que **tant qu'aucun mot de passe n'a été enregistré** dans le
dossier de données (`$SWITCHY_DATA_DIR/config.json`).
- **Changez-le dès la première connexion** (onglet **Réglages**). Tant qu'il
reste `admin`, les actions sensibles sont refusées (`403 PASSWORD_NOT_CHANGED`)
et un bandeau le rappelle.

### « Le mot de passe ne marche plus » — trois causes, dans l'ordre

**1. Le dossier de données garde un ancien mot de passe.**
Le mot de passe est stocké (hashé) dans `$SWITCHY_DATA_DIR/config.json`. Dès
qu'il a été changé une fois, `admin` **ne fonctionne plus**, même après
redémarrage : le dossier **persiste** (volume Docker). Ce n'est pas un bug,
c'est la persistance.
→ **Remettre le compte à zéro** (accès à la machine requis) :

```bash
# Docker (conteneur `switchy`) : retour au mot de passe `admin`
docker compose exec switchy node scripts/reset-admin-password.mjs
# ou fixer directement un nouveau mot de passe :
docker compose exec switchy node scripts/reset-admin-password.mjs --password 'MonNouveauMotDePasse'
# depuis les sources (avec SWITCHY_DATA_DIR positionné) :
npm run reset:password
```

⚠️ Cette procédure n'est **volontairement pas** exposée par le réseau (aucune
route HTTP) : il faut un accès au système de fichiers. Elle invalide les sessions
déjà ouvertes.

**2. Trop de tentatives.** 5 **échecs** par minute au maximum. Au-delà, le
serveur répond `429` avec un message explicite (« Trop de tentatives… »),
**distinct** d'un mot de passe incorrect. Patientez une minute. Une connexion
*réussie* ne consomme pas le quota.

**3. Le dossier de données n'est pas accessible en écriture.** Typiquement après
avoir **supprimé le dossier de données** : Docker le recrée appartenant à `root`,
alors que Switchy tourne en **uid 10001** → la connexion échoue. Le message
d'erreur le dit désormais clairement (`503 STORAGE_NOT_WRITABLE`, affiché tel
quel par l'interface) et le démarrage en avertit dans les journaux. Remède :

```bash
mkdir -p /mnt/user/appdata-ssd/Switchy/data
chown -R 10001:10001 /mnt/user/appdata-ssd/Switchy/data
```

> **Piège à connaître** : supprimer le dossier de données efface aussi le mot de
> passe (retour à `admin`) — mais si Docker recrée le dossier avec le mauvais
> propriétaire, la connexion échoue quand même. Recréez-le avec le **bon
> propriétaire** avant de relancer.

**Diagnostic** — au démarrage, Switchy journalise deux lignes utiles :

```
[switchy] data dir: /app/data
[switchy] admin password: default ('admin' accepted — no hash stored yet)
```

ou, en cas de problème, un avertissement explicite
(`WARNING: data directory "…" is not writable (EACCES)`) et
`admin password: custom (a CHANGED password is stored…)`.

## Scripts

| Script | Rôle |
| --- | --- |
| `npm run dev` | Serveur en développement (`tsx watch`). |
| `npm run build` | Compilation TypeScript vers `dist/`. |
| `npm start` | Démarre le serveur compilé (`node dist/index.js`). |
| `npm test` | Tests (vitest). |
| `npm run typecheck` | Vérification de types sans émission. |
| `npm run check:vendor` | Empreintes des briques holaf vendorisées (CI, hors réseau). |
| `npm run reset:password` | Réinitialise le mot de passe admin (secours ; accès machine requis). |

## Interface web & briques holaf-lib

`public/` — l'interface (vanilla, servie sans build) — consomme cinq briques de
holaf-lib, copiées **verbatim** par le CLI de la librairie dans
`public/vendor/holaf/` :

| Brique | Rôle côté Switchy | Version pinnée |
| --- | --- | --- |
| `tokens` | SEULE à poser les variables `--holaf-*` ; `styles.css` les aliase avec repli hex | 0.6.0 |
| `icons` | icônes SVG (bascule clair/sombre) | 0.1.6 |
| `modal` | modale autonome (CSS extrait en fichier) | 0.7.0 |
| `toast` | notifications (CSS extrait en fichier) | 0.8.0 |
| `fetch` | client HTTP | 0.2.0 |

Source de vérité : `/projects/holaf-lib` — ne JAMAIS éditer
`public/vendor/holaf/*.js` à la main.

### Procédure d'upgrade d'une brique

1. `printf 'y\n' | /projects/holaf-lib/scripts/holaf upgrade <brique> /projects/Switchy/public`
   (le CLI cible toujours `<DEST>/vendor/holaf`).
2. `node scripts/extract-holaf-css.mjs` — ré-extraie `holaf-modal.css` /
   `holaf-toast.css` via `getCss()` (le CLI ne copie jamais les CSS).
3. `node scripts/generate-holaf-checksums.mjs` — refige les empreintes SHA-256.
4. `npm run check:vendor` puis `npm test`. La CI exécute `check:vendor` : le
   CLI holaf n'existe pas sur GitHub, ces empreintes sont l'invariant.

## Déploiement (serveur)

En production, Switchy **ne se reconstruit pas sur le serveur** : il **tire**
l'image que GitHub Actions a construite, testée et publiée sur GHCR
(`ghcr.io/grokuku/switchy`). L'**ordre** des étapes est important :

1. **Pousser le code sur GitHub** (`main`). Le workflow `ci.yml` construit et
   publie une image de test (`:test`, `:sha-<court>`).
2. **Lancer la release** : onglet *Actions* → *Release image* → *Run workflow*.
   `release.yml` publie `ghcr.io/grokuku/switchy:0.1.0` (version lue dans
   `package.json`) + `:latest`. ⚠️ **Tant que cette étape n'a pas été faite, le
   tag `0.1.0` n'existe pas sur GHCR.** Pour démarrer avant la première
   release, utiliser `:test` (publié par la CI à chaque push sur `main`) dans
   `docker-compose.yml`.
3. **Sur le serveur**, tirer l'image publiée puis relancer le service :

   ```bash
   docker compose pull   # télécharge l'image de GHCR — ne compile rien
   docker compose up -d
   ```

Avant le premier démarrage, créer le dossier de données et le donner à
l'utilisateur du conteneur (uid 10001) :

```bash
mkdir -p /mnt/user/appdata-ssd/Switchy/data
chown -R 10001:10001 /mnt/user/appdata-ssd/Switchy/data
```

Tags disponibles (une seule ligne à changer dans `docker-compose.yml`) :

| Tag | Ce qu'il suit | Quand l'utiliser |
| --- | --- | --- |
| `:0.1.0` (épinglé, utilisé) | La version `0.1.0`, figée. | Déploiement stable ; aucune mise à jour surprise. |
| `:latest` | La dernière release. | Suivre les releases sans changer le compose. |
| `:test` | La dernière CI de `main`. | Tester un correctif fraîchement poussé. |
| `:sha-<court>` | Un commit précis. | Traçabilité / retour en arrière. |

### Développement local : reconstruire l'image

`docker compose build` est réservé au **développement** : dans
`docker-compose.yml`, commenter la ligne `image:` et décommenter `build:`.

## Configuration

Toutes les variables propres à Switchy sont préfixées `SWITCHY_*` (voir
`.env.example`). Aucune n'est obligatoire : le service démarre avec ses
défauts. La configuration des services LLM et de leurs clés se fera depuis
l'**interface** (v1) — jamais par édition de fichier à la main.

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `SWITCHY_HOST` | `0.0.0.0` | Interface d'écoute (redémarrage requis). |
| `SWITCHY_PORT` | `3008` | Port (Pi-Web 3000/3005, WebClaw 3006, Libry 3007). |
| `SWITCHY_DATA_DIR` | `/app/data` | Répertoire de données persistant (volume). |
| `SWITCHY_RATE_LIMIT_PER_MIN` | `600` | Requêtes/minute/IP. |
| `SWITCHY_API_KEY` | — | Clé d'API optionnelle (secret) pour les OUTILS — accès aux **modèles** uniquement (routes CHAT), en plus des clés créées dans l'interface. |
| `SWITCHY_CONCURRENCY` | `3` | Concurrence **par défaut d'un fournisseur** sans `maxConcurrency` propre (à chaud). |
| `SWITCHY_LOG_LEVEL` | `info` | Niveau de log (à chaud). |
| `SWITCHY_CALLS_LOG_MODE` | `summary` | Journal d'appels : `off` \| `summary` \| `full`. |
| `SWITCHY_CALLS_LOG_RETENTION_DAYS` | `7` | Rétention du journal (jours). |
| `SWITCHY_CATALOG_FILE` | `$DATA_DIR/catalog.json` | Fournisseurs + services. |
| `SWITCHY_KEYS_FILE` | `$DATA_DIR/switchy-keys.json` | Clés d'API Switchy. |

Les réglages listés ci-dessus (sauf ceux marqués « redémarrage requis ») sont
**modifiables depuis l'onglet Réglages** (résolution `env ?? fichier ?? défaut`).

## Structure

```
src/
  index.ts          # serveur Express + /health (+ compteurs) + montage /api/* + statique
  config.ts         # getters de configuration (env ?? fichier ?? défaut)
  settings-store.ts # réglages scalaires ($DATA_DIR/config.json, catalogue déclaratif)
  catalog-store.ts  # fournisseurs + services ($DATA_DIR/catalog.json) + validation
  switchy-auth.ts   # clés d'API nommées/hachées/révocables (outils)
  middleware/       # garde d'authentification des routes /api
  routes/           # providers (+ modèles), services, settings, keys
  llm/              # relais, concurrence PAR FOURNISSEUR, découverte des modèles, journal
  utils/            # hachage scrypt, erreurs HTTP typées
public/
  index.html      # onglets Services / Fournisseurs / Réglages
  styles.css      # plein largeur, alias des jetons --holaf-*
  app.js          # onglets, thème, configuration (CRUD via /api/*)
  vendor/holaf/   # briques holaf-lib copiées verbatim (pinnées)
scripts/          # toolchain vendor holaf + reset-admin-password.mjs (secours)
tests/            # santé, catalogue, réglages, auth, statique, mise en page, vendor
            #   (hors réseau)
docs/api.md       # contrat d'API (santé + configuration)
```
