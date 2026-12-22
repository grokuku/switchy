/**
 * Switchy — interface web (Lot 2 : modèle de données + configuration).
 *
 * Quatre responsabilités, AUCUNE logique de passerelle :
 *   1. navigation entre les onglets (Services / Fournisseurs / Réglages) ;
 *   2. le THÈME : la brique `tokens` (vendorisée) est la SEULE à poser les
 *      variables --holaf-* sur :root ; ce fichier choisit un preset
 *      `<famille>-<mode>`, le persiste (`localStorage["switchy.theme"]`) et
 *      ALIGNE les briques modal/toast sur le même preset ;
 *   3. la configuration (Lot 2) : CRUD fournisseurs & services, réglages
 *      globaux, clés d'API — via l'API `/api/*` ;
 *   4. l'ACCÈS : un écran de CONNEXION (mot de passe admin + session, cookie
 *      signé HMAC) est la page d'entrée ; AUCUN contenu applicatif n'est
 *      affiché avant authentification. Les clés d'API des outils restent
 *      gérées dans l'onglet Réglages.
 *
 * Le premier rendu (anti-flash) est déjà posé par le boot inline du <head>.
 *
 * CSP / CSS : les feuilles de modal/toast sont servies en FICHIERS statiques
 * (public/vendor/holaf/*.css, extraits par scripts/extract-holaf-css.mjs),
 * d'où `configure({ injectStyles: false })` — aucune balise <style> ni attribut
 * `style=` n'est posé (CSP `style-src 'self'`).
 *
 * MISE EN PAGE : PLEINE LARGEUR (aucun `max-width`, aucun centrage).
 *
 * Chargement : ce fichier est un MODULE (comme les briques devant lui dans
 * <body>) — l'exécution est différée et strictement ordonnée, les globales
 * window.Holaf* sont donc déjà posées.
 *
 * ORDRE DES ÉTAPES : glisser-déposer, boutons ↑/↓, libellés (« principal »,
 * « repli n ») et conversion liste ↔ `{principal, fallbacks}` viennent de
 * `./service-steps.js` — la carte ET la fenêtre « Modifier » partagent donc
 * exactement la même logique (aucune duplication).
 *
 * SÉLECTEUR DE MODÈLE : la combobox (recherche, filtres de capacités, tri par
 * famille, détail, récents) vit dans `./model-picker.js` — composant autonome,
 * sans appel réseau propre (`fetchProviderModels` lui est injecté).
 */
import {
  dropToIndex,
  enabledSteps,
  isStepEnabled,
  moveStep,
  nonEmptySteps,
  serviceToSteps,
  stepRoleLabel,
  stepsToServiceShape,
  withStepEnabled,
} from "./service-steps.js";
import { createModelPicker, createPrefillTracker, declaresCapability, planPrefill } from "./model-picker.js";
(() => {
  "use strict";

  // ── Briques holaf ────────────────────────────────────────────────────────
  const tokens = window.HolafTokens || null;
  const icons = window.HolafIcons || null;
  const modal = window.HolafModal || null;
  const toast = window.HolafToast || null;
  const http = window.HolafFetch || null;
  const charts = window.HolafCharts || null;

  // ── Onglets ──────────────────────────────────────────────────────────────

  const tabs = Array.from(document.querySelectorAll(".tab"));
  const panels = {
    services: document.getElementById("panel-services"),
    activity: document.getElementById("panel-activity"),
    providers: document.getElementById("panel-providers"),
    settings: document.getElementById("panel-settings"),
  };

  /**
   * Onglet affiché. ⚠️ « Activité » est la PAGE D'ENTRÉE (état initial) : c'est
   * le tableau de bord temps réel. Les autres onglets restent à un clic.
   * (Décision : Activité par défaut, SAUF ancre explicite `#services`,
   * `#providers` ou `#settings` — voir `tabFromHash`.)
   */
  let activeTab = "activity";

  /** Affiche l'onglet demandé et masque les autres. */
  function activate(name) {
    activeTab = name;
    for (const tab of tabs) {
      const selected = tab.dataset.tab === name;
      tab.classList.toggle("is-active", selected);
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      // Motif ARIA « tabs » : un seul onglet est atteignable par Tab, les
      // flèches parcourent le groupe (voir onTabKeydown).
      tab.tabIndex = selected ? 0 : -1;
    }
    // Deep-link cohérent : l'ancre suit l'onglet affiché, pour qu'un F5 (ou un
    // partage d'URL) retombe sur le MÊME onglet. `replaceState` n'empile pas
    // d'historique et ne déclenche pas `hashchange` (pas de boucle).
    if (window.history && typeof window.history.replaceState === "function") {
      const hash = name === "activity" ? window.location.pathname + window.location.search : `#${name}`;
      if (window.location.hash !== (name === "activity" ? "" : `#${name}`)) {
        window.history.replaceState(null, "", hash);
      }
    }
    for (const [key, panel] of Object.entries(panels)) {
      if (panel) panel.hidden = key !== name;
    }
    if (name === "providers") loadProviders();
    else if (name === "settings") loadSettings();
    else if (name === "activity") {
      // Agrégats par requête + DIRECT par WebSocket : deux cadences distinctes.
      loadDashboard();
      startLive();
    } else loadServices();
    // Le direct n'est ouvert QUE sur l'onglet Activité (comme l'ancien
    // rafraîchissement, qui ne tournait que sur l'onglet visible).
    if (name !== "activity") stopLive();
  }

  // ── Thème (brique tokens) ────────────────────────────────────────────────

  /** Clé de persistance (relue par le boot inline du <head> au chargement). */
  const STORAGE_KEY = "switchy.theme";
  /** Preset par défaut, aligné sur le markup (`data-theme`) et le boot. */
  const DEFAULT_THEME = "neutre-dark";

  const root = document.documentElement;

  const themeControl = document.getElementById("theme-control");
  const familySelect = document.getElementById("theme-family");
  const modeToggle = document.getElementById("theme-toggle");

  /** État courant du sélecteur (toujours un preset appliqué). */
  let currentFamily = "neutre";
  let currentMode = "dark";

  // Feuilles servies en fichiers : jamais d'injection <style> par les briques.
  if (modal && typeof modal.configure === "function") {
    modal.configure({ injectStyles: false });
  }
  if (toast && typeof toast.configure === "function") {
    toast.configure({ injectStyles: false });
  }
  if (charts && typeof charts.configure === "function") {
    // Le CSS de la brique est DÉJÀ servi par
    // `<link href="vendor/holaf/holaf-charts.css">` : sans ce réglage la brique
    // injecterait un <style> en doublon (et un futur CSP `style-src 'self'`
    // le bloquerait).
    charts.configure({ injectStyles: false });
  }

  /** Découpe « famille-mode » (le mode est le DERNIER segment). */
  function splitPreset(preset) {
    const dash = String(preset).lastIndexOf("-");
    if (dash <= 0) return { family: String(preset), mode: "dark" };
    return { family: String(preset).slice(0, dash), mode: String(preset).slice(dash + 1) };
  }

  /**
   * Nom équivalent pour les catalogues modal/toast : ils connaissent les
   * 12 presets <famille>-<mode> des 6 familles couleur, PAS la famille
   * d'identité `matrix` (propre à la brique tokens) → repli sur `neutre-<mode>`.
   */
  function bridgePreset(preset) {
    const { family, mode } = splitPreset(preset);
    return family === "matrix" ? `neutre-${mode}` : preset;
  }

  /** Persiste le choix (mode privé / quota : toute erreur est non bloquante). */
  function saveTheme(preset) {
    try {
      window.localStorage.setItem(STORAGE_KEY, preset);
    } catch {
      /* Optionnel : le thème reste appliqué jusqu'au rechargement. */
    }
  }

  /**
   * Applique un preset : variables --holaf-* (HolafTokens), `data-theme` pour
   * les sélecteurs locaux (icône clair/sombre, color-scheme), puis alignement
   * modal/toast. Retourne false si la brique n'a rien appliqué.
   */
  function applyTheme(preset, persist) {
    if (!tokens) return false;
    try {
      tokens.setTheme(preset);
    } catch {
      return false;
    }
    root.setAttribute("data-theme", preset);
    if (persist) saveTheme(preset);
    const bridged = bridgePreset(preset);
    if (modal && typeof modal.setTheme === "function") {
      try {
        modal.setTheme(bridged);
      } catch {
        /* Brique optionnelle : la modale garde son thème précédent. */
      }
    }
    if (toast && typeof toast.setTheme === "function") {
      try {
        toast.setTheme(bridged);
      } catch {
        /* Brique optionnelle : le toast garde son thème précédent. */
      }
    }
    // Un thème peut changer les polices (donc la hauteur des en-têtes et des
    // graphiques) : les hauteurs de repère se recalculent sur la boîte réelle.
    scheduleFit();
    return true;
  }

  /** Icônes du bouton de mode (brique icons) — texte de repli sans la brique. */
  function renderModeIcons() {
    if (!modeToggle) return;
    if (icons && typeof icons.render === "function") {
      try {
        modeToggle.innerHTML =
          icons.render("sun", { class: "icon icon--sun" }) +
          icons.render("moon", { class: "icon icon--moon" });
        return;
      } catch {
        /* Nom d'icône indisponible : repli texte ci-dessous. */
      }
    }
    modeToggle.textContent = "◐";
  }

  /** Reflète l'état (famille, mode) dans les contrôles. */
  function setControls(family, mode) {
    currentFamily = family;
    currentMode = mode;
    if (familySelect && familySelect.value !== family) {
      familySelect.value = family;
    }
  }

  /** Construit le sélecteur depuis le catalogue holaf et câble les contrôles. */
  function initTheme() {
    if (!tokens || !themeControl || !familySelect || !modeToggle) return;

    const families = typeof tokens.listFamilies === "function" ? tokens.listFamilies() : [];
    for (const family of families) {
      const option = document.createElement("option");
      option.value = family;
      const label = tokens.FAMILIES && tokens.FAMILIES[family] ? tokens.FAMILIES[family].label : "";
      option.textContent = label || family.charAt(0).toUpperCase() + family.slice(1);
      familySelect.appendChild(option);
    }

    renderModeIcons();

    const applied = typeof tokens.getTheme === "function" ? tokens.getTheme() : null;
    const { family, mode } = splitPreset(applied && applied.name ? applied.name : DEFAULT_THEME);
    setControls(families.includes(family) ? family : "neutre", mode === "light" ? "light" : "dark");
    themeControl.hidden = false;

    function applySelection() {
      if (applyTheme(`${currentFamily}-${currentMode}`, true)) return;
      const fallback = typeof tokens.getTheme === "function" ? tokens.getTheme() : null;
      const { family: family2, mode: mode2 } = splitPreset(
        fallback && fallback.name ? fallback.name : DEFAULT_THEME,
      );
      setControls(family2, mode2 === "light" ? "light" : "dark");
    }

    familySelect.addEventListener("change", () => {
      currentFamily = familySelect.value;
      applySelection();
    });

    modeToggle.addEventListener("click", () => {
      currentMode = currentMode === "light" ? "dark" : "light";
      applySelection();
    });
  }

  // ════════════════════════════════════════════════════════════════════════
  // Outils DOM
  // ════════════════════════════════════════════════════════════════════════

  const $ = (id) => document.getElementById(id);

  /** Construit un élément DOM sans jamais interpréter de texte utilisateur. */
  function h(tag, opts, ...children) {
    const node = document.createElement(tag);
    opts = opts || {};
    if (opts.class) node.className = opts.class;
    if (opts.text !== undefined) node.textContent = String(opts.text);
    if (opts.value !== undefined) node.value = String(opts.value);
    if (opts.html !== undefined) node.innerHTML = opts.html;
    if (opts.attrs) for (const [k, v] of Object.entries(opts.attrs)) node.setAttribute(k, v);
    if (opts.on) for (const [k, v] of Object.entries(opts.on)) node.addEventListener(k, v);
    for (const child of children) if (child !== null && child !== undefined) node.append(child);
    return node;
  }

  /** SVG d'une icône de la brique `icons` (chaîne vide sans la brique). */
  function iconHtml(name) {
    if (icons && typeof icons.render === "function") {
      try {
        return icons.render(name);
      } catch {
        return "";
      }
    }
    return "";
  }

  /**
   * Bouton avec icône (brique `icons`) + libellé texte.
   * `opts.iconOnly` : bouton-icône compact (actions de carte) — le libellé
   * devient `aria-label` + infobulle, jamais un bouton muet pour l'écran
   * (repli texte si la brique `icons` est absente).
   */
  function iconButton(name, label, opts) {
    opts = opts || {};
    const btn = h("button", {
      class: opts.class || "btn",
      attrs: { type: "button", ...(opts.attrs || {}) },
      on: opts.on,
    });
    const svg = iconHtml(name);
    if (svg) {
      const span = h("span", { class: "icon", html: svg, attrs: { "aria-hidden": "true" } });
      btn.append(span);
    }
    if (opts.iconOnly) {
      btn.setAttribute("aria-label", label);
      btn.setAttribute("title", label);
      // Sans la brique d'icônes, un bouton-icône serait VIDE : on garde le mot.
      if (!svg) btn.append(document.createTextNode(label));
      return btn;
    }
    btn.append(document.createTextNode(label));
    return btn;
  }

  /** Petite étiquette d'état (source, redémarrage, activé…). */
  function badge(text, variant) {
    return h("span", { class: "badge" + (variant ? ` badge--${variant}` : ""), text });
  }

  function notify(message, type, opts) {
    if (toast) {
      try {
        const callOpts = opts || {};
        if (type === "error") toast.error(message, callOpts);
        else if (type === "warning") toast.warning(message, callOpts);
        else if (type === "info") toast.info(message, callOpts);
        else toast.success(message, callOpts);
        return;
      } catch {
        /* Brique indisponible : repli console ci-dessous. */
      }
    }
    if (type === "error") console.error("[switchy]", message);
    else console.log("[switchy]", message);
  }

  /**
   * Confirmation destructive via la brique `modal` (repli `window.confirm`).
   * Retourne une promesse booléenne — jamais d'exception.
   */
  function confirmAction(title, message, opts) {
    opts = opts || {};
    if (modal && typeof modal.confirm === "function") {
      return Promise.resolve(modal.confirm(title, message, opts))
        .then(Boolean)
        .catch(() => false);
    }
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }

  function showAlert(title, message) {
    if (modal && typeof modal.alert === "function") {
      try {
        return modal.alert(title, message);
      } catch {
        /* repli ci-dessous */
      }
    }
    window.alert(`${title}\n\n${message}`);
    return null;
  }

  /**
   * Copie `text` dans le presse-papiers (best-effort). Retourne une promesse
   * booléenne : true UNIQUEMENT si la copie a réellement réussi.
   */
  async function copyText(text) {
    const value = String(text == null ? "" : text);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        /* Contexte non sécurisé / permission refusée : repli ci-dessous. */
      }
    }
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.setAttribute("aria-hidden", "true");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    document.body.append(area);
    let ok = false;
    try {
      area.select();
      area.setSelectionRange(0, value.length);
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return !!ok;
  }

  const DATE_FMT = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });
  function fmtDate(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    return DATE_FMT.format(date);
  }

  // ════════════════════════════════════════════════════════════════════════
  // Client API (brique fetch ; repli natif si absente)
  // ════════════════════════════════════════════════════════════════════════

  /** Repli sans dépendance : fetch natif + JSON vérifié + erreur typée. */
  async function nativeRequest(path, init) {
    const opts = {
      method: init.method,
      credentials: "same-origin",
      headers: { ...(init.headers || {}) },
    };
    if (init.body !== undefined) {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(init.body);
    }
    // `fetch` ne connaît pas `timeout` : on le traduit en AbortController. Sans
    // cela, un appel qui pend (test d'étape, fournisseur muet) laisserait
    // « Appel en cours… » affiché indéfiniment et le bouton `#test-run`
    // désactivé : l'interface ne rendrait jamais la main.
    const timeoutMs = Number.isFinite(init.timeout) && init.timeout > 0 ? init.timeout : 0;
    let timer = null;
    if (timeoutMs > 0 && typeof AbortController === "function") {
      const controller = new AbortController();
      opts.signal = controller.signal;
      timer = setTimeout(() => controller.abort(), timeoutMs);
    }
    try {
      const res = await fetch(path, opts);
      const text = await res.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok) {
        const err = new Error((data && (data.error || data.detail)) || `Erreur HTTP ${res.status}`);
        err.status = res.status;
        err.data = data;
        err.body = text;
        throw err;
      }
      return data;
    } catch (err) {
      if (err && err.name === "AbortError") {
        const timeoutErr = new Error(`Délai dépassé (${Math.round(timeoutMs / 1000)} s).`);
        timeoutErr.timeout = true;
        throw timeoutErr;
      }
      throw err;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  /**
   * Appel API JSON. Le navigateur s'authentifie par SA SESSION (cookie) : aucun
   * en-tête de clé n'est posé (les clés d'API restent réservées aux outils).
   * Sur les mutations, le jeton CSRF de session est renvoyé en `X-CSRF-Token`
   * (double-submit avec le cookie `switchy_csrf`).
   */
  function apiRequest(path, options) {
    options = options || {};
    const method = String(options.method || "GET").toUpperCase();
    const init = {
      method,
      headers: {},
      credentials: "same-origin",
      // Délai de la requête HTTP : 20 s par défaut ; un test d'étape (appel
      // fournisseur) demande plus large et le passe explicitement.
      timeout: Number.isFinite(options.timeout) && options.timeout > 0 ? Math.round(options.timeout) : 20000,
    };
    if (state.csrfToken && method !== "GET" && method !== "HEAD") {
      init.headers["X-CSRF-Token"] = state.csrfToken;
    }
    if (options.body !== undefined) init.body = options.body;
    const pending = http && typeof http.request === "function"
      ? Promise.resolve(http.request(path, init))
      : nativeRequest(path, init);
    return pending.catch((err) => {
      // ⚠️ SUCCÈS SANS CORPS : un 204 (« No Content », réponse NORMALE d'un
      // DELETE) n'a ni corps ni `Content-Type`. La brique fetch (vendor, non
      // modifiable ici) exige du JSON et lève « réponse non-JSON » malgré un
      // statut 2xx : ce n'est PAS un échec, la mutation a bien eu lieu. On
      // traduit donc ce cas précis en succès `null` ; toute autre erreur
      // (4xx/5xx, page de login, corps JSON tronqué, réseau) est relancée.
      const status = err && err.status;
      if (typeof status === "number" && status >= 200 && status < 300) {
        if (status === 204 || status === 205 || (err && err.body === "")) return null;
      }
      throw err;
    });
  }

  /** Affiche/masque le bandeau « mot de passe par défaut » (session requise). */
  function showDefaultPasswordBanner(show) {
    const banner = $("default-password-banner");
    if (banner) banner.hidden = !show;
  }

  function handleApiError(err, fallbackMessage) {
    const status = err && err.status;
    const code = err && err.data && err.data.code;
    if (status === 401) {
      // Session absente/expirée : retour à l'écran de connexion SEUL.
      showLogin();
      notify(fallbackMessage || "Session expirée — reconnectez-vous.", "error");
      return;
    }
    if (status === 403 && code === "PASSWORD_NOT_CHANGED") {
      showDefaultPasswordBanner(true);
      notify("Changez le mot de passe administrateur par défaut avant cette action.", "error");
      return;
    }
    if (status === 400 || status === 409) {
      const errors = err && err.data && Array.isArray(err.data.errors) ? err.data.errors : [];
      notify(errors.length ? errors.join(" ; ") : (err.message || fallbackMessage || "Requête invalide."), "error");
      return;
    }
    if (status === 404) {
      notify((err && err.message) || "Ressource introuvable.", "error");
      return;
    }
    notify((err && err.message) || fallbackMessage || "Une erreur est survenue.", "error");
  }

  // ════════════════════════════════════════════════════════════════════════
  // État partagé
  // ════════════════════════════════════════════════════════════════════════

  const state = {
    providers: [],
    services: [],
    settingsGroups: [],
    keys: [],
    authenticated: false,
    passwordIsDefault: false,
    csrfToken: null,
    /** Fournisseur fraîchement dupliqué : sa carte est mise en évidence au
     * prochain rendu (puis la marque est levée). */
    duplicatedProviderId: null,
    /** Même marque, côté services (nom de la copie fraîchement créée). */
    duplicatedServiceName: null,
    /** Service fraîchement RENOMMÉ : sa carte est mise en évidence au prochain
     * rendu (puis la marque est levée) — même mécanique que la duplication. */
    renamedServiceName: null,
  };

  const PROVIDER_TYPES = [
    { value: "openai-compatible", label: "OpenAI-compatible (/v1)" },
    { value: "openai-responses", label: "OpenAI Responses (POST /v1/responses)" },
    { value: "ollama-native", label: "Ollama (API native)" },
    { value: "anthropic", label: "Anthropic" },
    { value: "google", label: "Google" },
  ];

  // ════════════════════════════════════════════════════════════════════════
  // Niveaux de réflexion
  //
  // La LISTE proposée vient de la DÉTECTION du fournisseur (`reasoningLevels`
  // et `reasoningDefault` renvoyés par `/api/providers/:id/models/:model`) ;
  // il n'y a donc AUCUNE liste figée en dur. Le standard OpenAI ne sert que de
  // repli quand le fournisseur n'expose rien. Ce bloc ne fait que NOMMER les
  // niveaux (le vocabulaire interne est partagé avec le serveur).
  // ════════════════════════════════════════════════════════════════════════

  const REASONING_LABELS = {
    off: "désactivée",
    minimal: "minimale",
    low: "faible",
    medium: "moyenne",
    high: "élevée",
    xhigh: "très élevée",
    max: "maximale",
  };

  /** Repli quand le fournisseur n'expose rien (affiché honnêtement, jamais « détecté »). */
  const STANDARD_REASONING_LEVELS = ["off", "low", "medium", "high"];

  function reasoningLabel(value) {
    return REASONING_LABELS[value] || value;
  }

  function reasoningOptions(levels) {
    const list = Array.isArray(levels) && levels.length ? levels : STANDARD_REASONING_LEVELS;
    return list.map((value) => ({ value, label: reasoningLabel(value) }));
  }

  /**
   * Remplit un <select> avec la LISTE STANDARD (niveaux inconnus du fournisseur
   * ou aucun modèle choisi). La valeur courante est CONSERVÉE : si elle n'est pas
   * dans la liste standard, elle y est ajoutée (tolérance — un service existant
   * n'est jamais modifié en silence).
   */
  function applyStandardReasoning(select) {
    const current = select.value;
    const list = STANDARD_REASONING_LEVELS.slice();
    if (current && !list.includes(current)) list.push(current);
    select.replaceChildren();
    for (const value of list) select.append(h("option", { value, text: reasoningLabel(value) }));
    if (current && list.includes(current)) select.value = current;
    return null;
  }

  /**
   * Remplit un <select> depuis la DÉTECTION serveur et renvoie une phrase d'état,
   * ou `null` si le fournisseur n'a rien exposé (on laisse le sélecteur tel quel).
   *
   * `preserve` = ne JAMAIS remplacer le niveau enregistré (édition) ; sinon on
   * propose le niveau par défaut du modèle quand il est connu et supporté.
   * ⚠️ Un niveau enregistré absent de la détection est CONSERVÉ (tolérance : un
   * service antérieur ne doit jamais être modifié en silence — le serveur le
   * replie à l'envoi sur le niveau supporté le plus proche).
   * ⚠️ Seulement si ce niveau est un CHOIX RÉEL (`preserve`) : la valeur par
   * défaut « off » d'une étape neuve n'est JAMAIS réintroduite, sinon on
   * proposerait « désactivée » à un modèle qui ne l'accepte pas (llama-swap
   * annonce `low, medium, high, xhigh` pour `muse-glimmer`).
   */
  function applyDetectedReasoning(select, info, preserve) {
    const detected = Array.isArray(info && info.reasoningLevels)
      ? info.reasoningLevels.filter(Boolean)
      : [];
    if (detected.length === 0) return null;
    const current = select.value;
    const list = detected.slice();
    if (preserve && current && !list.includes(current)) list.unshift(current);
    select.replaceChildren();
    for (const value of list) select.append(h("option", { value, text: reasoningLabel(value) }));
    const def = info.reasoningDefault;
    if (!preserve && def && list.includes(def)) select.value = def;
    else if (list.includes(current)) select.value = current;
    else select.value = list[0];
    const labels = detected.map(reasoningLabel).join(", ");
    const defNote = def ? ` — défaut du modèle : ${reasoningLabel(def)}` : "";
    return `réflexion : ${labels}${defNote}`;
  }

  function providerLabel(id) {
    const found = state.providers.find((p) => p.id === id);
    return found ? found.label || found.id : `(inconnu: ${id})`;
  }

  function typeLabel(value) {
    const found = PROVIDER_TYPES.find((t) => t.value === value);
    return found ? found.label : value;
  }

  // ════════════════════════════════════════════════════════════════════════
  // Formulaires : petits constructeurs réutilisables
  // ════════════════════════════════════════════════════════════════════════

  let fieldSeq = 0;
  function nextId(prefix) {
    fieldSeq += 1;
    return `${prefix}-${fieldSeq}`;
  }

  /** Champ étiqueté (label relié au contrôle). */
  function field(labelText, control, hint) {
    if (!control.id) control.id = nextId("f");
    const wrap = h("div", { class: "field" });
    wrap.append(h("label", { text: labelText, attrs: { for: control.id } }));
    wrap.append(control);
    if (hint) wrap.append(h("span", { class: "field-hint muted", text: hint }));
    return wrap;
  }

  function buildSelect(options, value, extraClass) {
    const sel = h("select", { class: extraClass || "" });
    for (const opt of options) sel.append(h("option", { text: opt.label, value: opt.value }));
    sel.value = value !== undefined && value !== null ? String(value) : "";
    return sel;
  }

  function inputText(value, type) {
    return h("input", { value: value == null ? "" : value, attrs: { type: type || "text" } });
  }

  function inputNumber(value, min, max) {
    const input = h("input", { value: value == null ? "" : String(value), attrs: { type: "number" } });
    if (min !== undefined) input.setAttribute("min", String(min));
    if (max !== undefined) input.setAttribute("max", String(max));
    return input;
  }

  function checkbox(checked, labelText) {
    const wrap = h("label", { class: "checkbox" });
    const input = h("input", { attrs: { type: "checkbox" } });
    input.checked = !!checked;
    wrap.append(input, document.createTextNode(" " + labelText));
    return { wrap, input };
  }

  /** Sous-titre de section dans un formulaire. */
  function formSection(title) {
    return h("h4", { class: "form-section-title", text: title });
  }

  /**
   * Ouvre une modale de formulaire : le contenu est le `<form>` fourni, la
   * soumission est déclenchée par l'action « Enregistrer » (bouton associé au
   * formulaire via `form=`). `save()` fait l'appel réseau ; à la réussite la
   * modale se ferme, à l'échec le message d'erreur est affiché sans fermer.
   */
  function openForm({ modalId, title, form, save }) {
    let ctrl = null;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (ctrl) ctrl.setBusy(true, "Enregistrement…");
      try {
        await save();
        if (ctrl) ctrl.close(true);
      } catch (err) {
        if (ctrl) ctrl.setBusy(false);
        handleApiError(err, "Échec de l'enregistrement.");
      }
    });

    if (!modal || typeof modal.open !== "function") {
      notify("La modale est indisponible : rechargez la page.", "error");
      return null;
    }
    ctrl = modal.open({
      id: modalId,
      title,
      size: "xl",
      content: form,
      actions: [
        { label: "Annuler", type: "cancel" },
        { label: "Enregistrer", type: "primary", form: form.id },
      ],
    });
    return ctrl;
  }

  // ════════════════════════════════════════════════════════════════════════
  // Modèles du fournisseur (liste + capacités)
  //
  // Switchy interroge le FOURNISSEUR (avec sa clé) pour proposer ses modèles ;
  // la liste est mise en cache côté page (le fournisseur n'est pas questionné à
  // chaque frappe). Le champ reste TOUJOURS saisissable à la main (un modèle
  // absent de la liste reste utilisable : Entrée valide le texte saisi).
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Cache page : identifiant de fournisseur → liste de modèles COMPLETS
   * (`id`, `label` et — quand le fournisseur les déclare — `contextWindow`,
   * `maxOutputTokens`, `capabilities`, `reasoningLevels`).
   * ⚠️ Tout vient du MÊME `GET /models` : aucun appel supplémentaire par
   * modèle, donc aucun coût réseau pour les métadonnées.
   */
  const modelLists = new Map();
  /**
   * Requêtes `/models` EN VOL, par fournisseur : on mémorise la PROMESSE, pas
   * seulement le résultat. Sans cela, N sélecteurs créés d'un coup (étapes
   * multiples, ajout d'un repli) lançaient N appels simultanés identiques.
   */
  const modelLoads = new Map();
  /**
   * Fournisseurs DÉJÀ rafraîchis depuis la dernière invalidation : la PREMIÈRE
   * lecture de chacun passe `?refresh=1` (sinon le cache serveur de 30 s
   * renverrait la même liste et l'invalidation resterait cosmétique).
   */
  const forcedOnce = new Set();

  /**
   * Vide le cache des listes. Appelé à l'OUVERTURE du formulaire de service :
   * c'est la solution la plus simple pour que la liste ne reste pas figée pour
   * toute la session (`api.reload(true)` restait du code mort). Le coût est
   * borné : un `GET /models?refresh=1` par fournisseur et par ouverture.
   */
  function invalidateModelLists() {
    modelLists.clear();
    modelLoads.clear();
    forcedOnce.clear();
  }

  async function fetchProviderModels(providerId, force) {
    if (!providerId) return [];
    if (force !== true && modelLists.has(providerId)) return modelLists.get(providerId);
    const inFlight = modelLoads.get(providerId);
    // Requête DÉJÀ en vol pour ce fournisseur : on partage la promesse (la
    // réponse attendue est au moins aussi fraîche que celle qu'on lancerait).
    if (inFlight) return inFlight;
    const refresh = force === true || !forcedOnce.has(providerId);
    const promise = (async () => {
      const data = await apiRequest(
        `/api/providers/${encodeURIComponent(providerId)}/models${refresh ? "?refresh=1" : ""}`,
      );
      const models = Array.isArray(data && data.models)
        ? data.models
            .map((m) => (m && typeof m === "object" ? m : { id: String(m == null ? "" : m) }))
            .filter((m) => typeof m.id === "string" && m.id !== "")
        : [];
      forcedOnce.add(providerId);
      modelLists.set(providerId, models);
      return models;
    })();
    modelLoads.set(providerId, promise);
    try {
      return await promise;
    } finally {
      if (modelLoads.get(providerId) === promise) modelLoads.delete(providerId);
    }
  }

  /**
   * Métadonnées d'un modèle de la LISTE mises à la forme du DÉTAIL serveur, pour
   * un pré-remplissage IMMÉDIAT à la sélection (sans attendre un aller-retour).
   * `detected` reste faux quand le fournisseur n'expose rien : on n'invente
   * jamais de capacité.
   */
  function listModelInfo(model, providerId) {
    if (!model || typeof model !== "object") return null;
    const reasoningDetected = Array.isArray(model.reasoningLevels);
    const detected =
      typeof model.contextWindow === "number" ||
      typeof model.maxOutputTokens === "number" ||
      !!model.capabilities ||
      reasoningDetected;
    return { ...model, providerId, detected, reasoningDetected };
  }

  // ════════════════════════════════════════════════════════════════════════
  // Fournisseurs
  // ════════════════════════════════════════════════════════════════════════

  async function loadProviders() {
    try {
      const data = await apiRequest("/api/providers");
      state.providers = Array.isArray(data && data.providers) ? data.providers : [];
      renderProviders();
    } catch (err) {
      handleApiError(err, "Impossible de charger les fournisseurs.");
    }
  }

  function renderProviders() {
    const list = $("providers-list");
    const empty = $("providers-empty");
    const status = $("providers-status");
    if (!list || !empty) return;

    const filter = ($("providers-filter") && $("providers-filter").value.trim().toLowerCase()) || "";
    const visible = state.providers.filter((p) => {
      if (!filter) return true;
      return [p.id, p.label, p.type].some((v) => String(v || "").toLowerCase().includes(filter));
    });

    const focusMemo = captureFocusKey(list);
    list.replaceChildren();
    if (state.providers.length === 0) {
      empty.hidden = false;
      empty.textContent = "Aucun fournisseur. Créez-en un pour relier un service.";
      if (status) status.textContent = "";
      return;
    }
    if (visible.length === 0) {
      empty.hidden = false;
      empty.textContent = "Aucun fournisseur ne correspond au filtre.";
      if (status) status.textContent = "";
      return;
    }
    empty.hidden = true;
    if (status) status.textContent = `${visible.length} / ${state.providers.length}`;

    for (const p of visible) list.append(renderProviderCard(p));
    restoreFocusKey(list, focusMemo);
  }

  /**
   * Mémo du focus avant recréation d'une liste : `replaceChildren()` détruit le
   * bouton qui porte le focus (bascule au clavier → focus sur <body>, `Tab`
   * repart du début de page). On note la CLÉ stable du bouton (data-focus-key)
   * et son rang parmi ses jumeaux, puis on la refocalise après reconstruction.
   */
  function captureFocusKey(list) {
    const active = document.activeElement;
    if (!list || !active || !list.contains(active)) return null;
    const key = active.getAttribute("data-focus-key");
    if (!key) return null;
    const same = Array.from(list.querySelectorAll("[data-focus-key]")).filter(
      (el) => el.getAttribute("data-focus-key") === key,
    );
    return { key, index: same.indexOf(active) };
  }

  function restoreFocusKey(list, memo) {
    if (!list || !memo) return;
    const same = Array.from(list.querySelectorAll("[data-focus-key]")).filter(
      (el) => el.getAttribute("data-focus-key") === memo.key,
    );
    const target = same[memo.index] || same[0];
    if (target && typeof target.focus === "function") target.focus();
  }

  function renderProviderCard(p) {
    const duplicate = p.id === state.duplicatedProviderId;
    const card = h("article", {
      class: "card item-card" + (duplicate ? " is-duplicated" : ""),
      attrs: { "data-provider-id": p.id },
    });

    const head = h("header", { class: "item-head" });
    const idBox = h("div", { class: "item-id" });
    // Titre tronqué à une ligne (CSS) : l'infobulle garde le libellé complet.
    const providerTitle = p.label || p.id;
    idBox.append(h("h3", { class: "item-title", text: providerTitle, attrs: { title: providerTitle } }));
    idBox.append(h("p", { class: "item-desc", text: `${typeLabel(p.type)} · ${p.id}` }));
    head.append(idBox);

    const actions = h("div", { class: "item-actions" });
    actions.append(
      iconButton("pencil", "Modifier", {
        class: "btn btn--icon",
        iconOnly: true,
        attrs: { "data-focus-key": `provider:${p.id}:edit` },
        on: { click: () => openProviderForm(p) },
      }),
    );
    actions.append(
      iconButton("copy", "Dupliquer", {
        class: "btn btn--icon",
        iconOnly: true,
        attrs: { "data-focus-key": `provider:${p.id}:duplicate` },
        on: { click: () => duplicateProvider(p) },
      }),
    );
    actions.append(
      iconButton("trash", "Supprimer", {
        class: "btn btn--icon btn--danger",
        iconOnly: true,
        attrs: { "data-focus-key": `provider:${p.id}:delete` },
        on: { click: () => deleteProvider(p) },
      }),
    );
    head.append(actions);
    card.append(head);

    // Rangée de pilules : état du compte, en un coup d'œil.
    const pills = h("div", { class: "badges item-pills" });
    pills.append(p.enabled ? badge("activé", "ok") : badge("désactivé", "warn"));
    pills.append(
      badge(
        p.maxConcurrency !== undefined && p.maxConcurrency !== null
          ? `${p.maxConcurrency} simultané(s)`
          : "simultané : défaut global",
      ),
    );
    pills.append(
      p.apiKey && p.apiKey.configured ? badge("clé enregistrée", "ok") : badge("sans clé", "warn"),
    );
    card.append(pills);

    // Détail des URL : mêmes informations qu'avant, en lignes lisibles.
    const dl = h("dl", { class: "kv provider-urls" });
    dl.append(h("div", null, h("dt", { text: "/v1" }), h("dd", { text: p.baseUrl })));
    if (p.nativeUrl) dl.append(h("div", null, h("dt", { text: "native" }), h("dd", { text: p.nativeUrl })));
    if (p.systemOneUrl) dl.append(h("div", null, h("dt", { text: "system one" }), h("dd", { text: p.systemOneUrl })));
    card.append(dl);

    // Pied de carte : parallélisme du compte + hôte (même langage que `.svc-foot`).
    const foot = h("footer", { class: "svc-foot" });
    foot.append(
      h(
        "span",
        null,
        "simultané ",
        h("b", {
          text:
            p.maxConcurrency !== undefined && p.maxConcurrency !== null
              ? String(p.maxConcurrency)
              : "défaut",
        }),
      ),
    );
    foot.append(h("span", null, "hôte ", h("b", { text: hostOf(p.baseUrl) || "—" })));
    if (p.modelCount !== undefined) {
      foot.append(h("span", null, "modèles ", h("b", { text: String(p.modelCount) })));
    }
    card.append(foot);
    return card;
  }

  /** Hôte d'une URL de base (`https://api.x.com/v1` → `api.x.com`), jamais l'URL entière. */
  function hostOf(url) {
    try {
      return new URL(String(url)).host;
    } catch {
      return String(url || "");
    }
  }

  /** Identifiant suggéré pour une copie (`<source>-copie`, tronqué à 64 car.). */
  function suggestedCopyId(sourceId) {
    const suffix = "-copie";
    const base = String(sourceId || "")
      .slice(0, 64 - suffix.length)
      .replace(/[._-]+$/, "");
    return `${base || "provider"}${suffix}`;
  }

  /**
   * Nom suggéré pour une copie de SERVICE : `<source>-copie`, tronqué à 63 car.
   * ⚠️ Pas de parenthèses ici (contrairement au libellé d'un fournisseur) : le
   * nom d'un service n'accepte que lettres, chiffres, espace, . _ - — même
   * règle que le serveur (`NAME_PATTERN`).
   */
  function suggestedCopyServiceName(sourceName) {
    const suffix = "-copie";
    const base = String(sourceName || "")
      .slice(0, 63 - suffix.length)
      .replace(/[ ._-]+$/, "");
    return `${base || "service"}${suffix}`;
  }

  /**
   * Formulaire d'un fournisseur — trois usages :
   *   - `openProviderForm()` : création ;
   *   - `openProviderForm(provider)` : édition (id figé, type inchangé côté PUT) ;
   *   - `openProviderForm(source, { duplicate: true })` : DUPLICATION — pré-rempli
   *     avec les valeurs de la source (id suggéré, libellé suffixé « (copie) »),
   *     le TYPE est librement choisi (ex. « openai-responses ») et la CLÉ n'est
   *     pas demandée : elle est recopiée CÔTÉ SERVEUR, jamais affichée.
   */
  function openProviderForm(provider, opts) {
    const duplicate = !!(opts && opts.duplicate);
    const editing = !!provider && !duplicate;
    const source = editing || duplicate ? provider : null;
    const form = h("form", { class: "form-grid", attrs: { id: nextId("provider-form") } });

    const idInput = inputText(source ? (duplicate ? suggestedCopyId(source.id) : source.id) : "");
    idInput.setAttribute("placeholder", "ex. ollama-cloud");
    if (editing) idInput.disabled = true;
    idInput.required = true;
    form.append(field("identifiant (id)", idInput, "Lettres, chiffres, . _ - (unique)"));

    const labelInput = inputText(source ? (duplicate ? `${source.label} (copie)` : source.label) : "");
    labelInput.required = true;
    form.append(field("libellé", labelInput));

    const typeSelect = buildSelect(PROVIDER_TYPES, source ? source.type : "openai-compatible");
    form.append(field("type", typeSelect));

    const baseInput = inputText(source ? source.baseUrl : "");
    baseInput.setAttribute("placeholder", "https://ollama.com/v1");
    baseInput.required = true;
    form.append(field("URL /v1 (OpenAI-compatible)", baseInput));

    const nativeInput = inputText(source ? source.nativeUrl || "" : "");
    nativeInput.setAttribute("placeholder", "https://ollama.com/api");
    form.append(field("URL native (optionnelle)", nativeInput, "Découverte des modèles (ex. Ollama /api/tags)"));

    // API System One : chemin DÉDIÉ (facultatif). Vide = dérivé de l'URL /v1
    // ci-dessus (`…/v1` → `…/v1/systemone`), ce qui couvre ollama.com.
    const systemOneInput = inputText(source ? source.systemOneUrl || "" : "");
    systemOneInput.setAttribute("placeholder", "dérivée (…/v1/systemone)");
    form.append(
      field(
        "URL System One (optionnelle)",
        systemOneInput,
        "Décisions typées (state + questions). Laisser vide = déduite de l'URL /v1.",
      ),
    );

    // Limite de concurrence DU COMPTE (la limite appartient au fournisseur).
    const concurrencyInput = inputNumber(
      source && source.maxConcurrency !== undefined && source.maxConcurrency !== null
        ? source.maxConcurrency
        : "",
      1,
      1000,
    );
    concurrencyInput.setAttribute("placeholder", "défaut global (3)");
    form.append(
      field(
        "appels simultanés du compte",
        concurrencyInput,
        "Limite du COMPTE chez ce fournisseur (ex. 3 pour Ollama Pro). Laisser vide = valeur par défaut globale. Minimum 1.",
      ),
    );

    // Clé : jamais réaffichée. Champ vide = inchangé. En DUPLICATION, on ne la
    // demande pas : la copie reçoit celle de la source, côté serveur.
    const keyWrap = h("div", { class: "field" });
    const keyLabel = h("label", { text: "clé d'API du fournisseur" });
    const keyInput = h("input", { attrs: { type: "password", autocomplete: "new-password" } });
    keyInput.id = nextId("f");
    keyLabel.setAttribute("for", keyInput.id);
    const keyState = h("div", { class: "field-inline" });
    let clearKey = null;
    if (duplicate) {
      // Aucun secret n'est affiché : on annonce seulement qu'il est recopié.
      keyState.append(
        source && source.apiKey && source.apiKey.configured
          ? badge("clé recopiée de la source", "ok")
          : badge("source sans clé", "warn"),
      );
      keyWrap.append(keyLabel, keyState);
    } else {
      if (editing && provider.apiKey && provider.apiKey.configured) {
        keyState.append(badge("configurée", "ok"), h("span", { class: "muted", text: provider.apiKey.preview }));
      } else {
        keyState.append(badge("non configurée", "warn"));
      }
      keyInput.setAttribute("placeholder", editing ? "•••• (vide = inchangé)" : "clé du fournisseur");
      clearKey = checkbox(false, "Effacer la clé");
      keyWrap.append(keyLabel, keyInput, keyState, clearKey.wrap);
    }
    form.append(keyWrap);

    const enabledBox = checkbox(source ? source.enabled !== false : true, "Activé");
    form.append(enabledBox.wrap);

    openForm({
      modalId: "provider-form",
      title: editing
        ? `Fournisseur — ${provider.id}`
        : duplicate
          ? `Dupliquer « ${provider.label || provider.id} »`
          : "Nouveau fournisseur",
      form,
      save: async () => {
        const body = {
          label: labelInput.value.trim(),
          type: typeSelect.value,
          baseUrl: baseInput.value.trim(),
          nativeUrl: nativeInput.value.trim(),
          systemOneUrl: systemOneInput.value.trim(),
          enabled: enabledBox.input.checked,
        };
        const mcRaw = concurrencyInput.value.trim();

        if (duplicate) {
          // DUPLICATION : la clé de la source est recopiée par le SERVEUR (elle
          // n'est ni demandée ni renvoyée) ; le type et les autres champs sont
          // ceux saisis ici — la copie peut donc passer en `openai-responses`.
          const overrides = { ...body, id: idInput.value.trim() };
          overrides.maxConcurrency = mcRaw === "" ? null : Number(mcRaw);
          const data = await apiRequest(
            `/api/providers/${encodeURIComponent(provider.id)}/duplicate`,
            { method: "POST", body: overrides },
          );
          const created = data && data.provider;
          state.duplicatedProviderId = created && created.id ? created.id : null;
          notify(
            created && created.id
              ? `Fournisseur dupliqué : « ${created.label || created.id} » (${created.id}).`
              : "Fournisseur dupliqué.",
          );
          await loadProviders();
          highlightCard(created && created.id);
          // La marque ne sert qu'UNE fois : le prochain rendu ne la rejoue pas.
          state.duplicatedProviderId = null;
          return;
        }

        if (mcRaw !== "") body.maxConcurrency = Number(mcRaw);
        else if (editing) body.maxConcurrency = null; // retour au défaut global
        if (editing) {
          if (clearKey && clearKey.input.checked) body.apiKey = null;
          else if (keyInput.value.trim() !== "") body.apiKey = keyInput.value.trim();
          await apiRequest(`/api/providers/${encodeURIComponent(provider.id)}`, { method: "PUT", body });
          notify(`Fournisseur « ${provider.id} » mis à jour.`);
        } else {
          body.id = idInput.value.trim();
          if (keyInput.value.trim() !== "") body.apiKey = keyInput.value.trim();
          await apiRequest("/api/providers", { method: "POST", body });
          notify(`Fournisseur « ${body.id} » créé.`);
        }
        await loadProviders();
      },
    });
  }

  /**
   * Duplique un fournisseur CÔTÉ SERVEUR : ouvre le formulaire PRÉ-REMPLI avec les
   * valeurs de la source (libellé suffixé « (copie) », id suggéré, type
   * librement modifiable). La clé d'API n'est ni demandée ni affichée : elle est
   * recopiée en base par le serveur. L'enregistrement crée un NOUVEAU
   * fournisseur (`POST /api/providers/:id/duplicate`).
   */
  function duplicateProvider(provider) {
    openProviderForm(provider, { duplicate: true });
  }

  /** Amène la carte donnée à l'écran (nouvelle copie en bas d'une longue liste). */
  function highlightCard(providerId) {
    if (!providerId) return;
    const list = $("providers-list");
    if (!list) return;
    const target = Array.from(list.querySelectorAll("[data-provider-id]")).find(
      (el) => el.getAttribute("data-provider-id") === String(providerId),
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }

  async function deleteProvider(provider) {
    const ok = await confirmAction(
      "Supprimer le fournisseur",
      `Supprimer « ${provider.label || provider.id} » ? Cette action est définitive. Un fournisseur utilisé par un service ne peut pas être supprimé.`,
      { danger: true, confirmText: "Supprimer" },
    );
    if (!ok) return;
    try {
      await apiRequest(`/api/providers/${encodeURIComponent(provider.id)}`, { method: "DELETE" });
      notify(`Fournisseur « ${provider.id} » supprimé.`);
      await loadProviders();
    } catch (err) {
      handleApiError(err, "Échec de la suppression.");
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Services
  // ════════════════════════════════════════════════════════════════════════

  async function loadServices() {
    try {
      // Les fournisseurs alimentent les menus du formulaire : on les charge aussi.
      const [servicesData, providersData] = await Promise.all([
        apiRequest("/api/services"),
        apiRequest("/api/providers").catch(() => null),
      ]);
      state.services = Array.isArray(servicesData && servicesData.services) ? servicesData.services : [];
      if (providersData && Array.isArray(providersData.providers)) state.providers = providersData.providers;
      renderServices();
    } catch (err) {
      handleApiError(err, "Impossible de charger les services.");
    }
  }

  function servicesView() {
    const filter = ($("services-filter") && $("services-filter").value.trim().toLowerCase()) || "";
    return state.services.filter((s) => {
      if (!filter) return true;
      const hay = [s.name, s.description, s.principal && s.principal.model, providerLabel(s.principal && s.principal.providerId)];
      for (const f of s.fallbacks || []) hay.push(f.model, providerLabel(f.providerId));
      return hay.some((v) => String(v || "").toLowerCase().includes(filter));
    });
  }

  function renderServices() {
    const list = $("services-list");
    const empty = $("services-empty");
    const status = $("services-status");
    if (!list || !empty) return;

    // La zone de test suit la même source de vérité que les cartes.
    renderTestServiceSelect();

    const visible = servicesView();
    const focusMemo = captureFocusKey(list);
    list.replaceChildren();
    if (state.services.length === 0) {
      empty.hidden = false;
      empty.textContent = "Aucun service. Créez-en un pour exposer un nom aux autres projets.";
      if (status) status.textContent = "";
      return;
    }
    if (visible.length === 0) {
      empty.hidden = false;
      empty.textContent = "Aucun service ne correspond au filtre.";
      if (status) status.textContent = "";
      return;
    }
    empty.hidden = true;
    if (status) status.textContent = `${visible.length} / ${state.services.length}`;

    for (const s of visible) list.append(renderServiceCard(s));
    restoreFocusKey(list, focusMemo);
  }

  // ════════════════════════════════════════════════════════════════════════
  // Activation d'un service (bascule ON/OFF depuis la carte)
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Bouton ON/OFF d'une carte : bascule `enabled` et enregistre TOUT DE SUITE
   * (`PUT /api/services/:name`) — aucun passage par « Modifier ».
   *
   * L'écran bascule immédiatement, puis le serveur confirme. Si l'enregistrement
   * ÉCHOUE, l'état PRÉCÉDENT est remis à l'écran et l'erreur est annoncée : jamais
   * un affichage qui ne correspond pas à ce qui est enregistré.
   */
  function serviceToggleButton(service) {
    const on = service.enabled === true;
    return h("button", {
      class: `btn btn--toggle ${on ? "is-on" : "is-off"}`,
      text: on ? "activé" : "désactivé",
      attrs: {
        type: "button",
        "aria-pressed": on ? "true" : "false",
        "data-focus-key": `service:${service.name}:toggle`,
        title: on ? `Désactiver « ${service.name} »` : `Activer « ${service.name} »`,
      },
      on: { click: () => void toggleServiceEnabled(service) },
    });
  }

  async function toggleServiceEnabled(service) {
    const previous = service.enabled === true;
    const next = !previous;
    service.enabled = next; // affichage optimiste (badge ET bouton)
    renderServices();

    try {
      const data = await apiRequest(`/api/services/${encodeURIComponent(service.name)}`, {
        method: "PUT",
        body: { enabled: next },
      });
      // Le SERVEUR fait foi : on recale l'affichage sur SA réponse.
      const saved = data && data.service;
      if (saved && typeof saved.enabled === "boolean") service.enabled = saved.enabled;
      renderServices();
      if (service.enabled === next) {
        notify(
          next
            ? `« ${service.name} » activé — de nouveau proposé dans /v1/models.`
            : `« ${service.name} » désactivé — retiré de /v1/models (les cartes restent visibles).`,
          next ? "success" : "info",
        );
      } else {
        notify(`« ${service.name} » : le serveur a enregistré « ${service.enabled ? "activé" : "désactivé"} ».`, "warning");
      }
    } catch (err) {
      service.enabled = previous; // retour à l'état réellement enregistré
      renderServices();
      const reason = (err && err.message) || "réseau indisponible";
      notify(`Changement non enregistré (${reason}) — « ${service.name} » reste ${previous ? "activé" : "désactivé"}.`, "error");
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Mode ROLLING d'un service (bascule ON/OFF depuis la carte)
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Bouton ROLLING d'une carte : bascule `rolling` et enregistre TOUT DE SUITE
   * (`PUT /api/services/:name`) — même mécanique que le bouton `enabled` :
   * affichage optimiste, puis recalage sur la réponse du serveur.
   *
   * Rolling actif = un fournisseur PLEIN est sauté sans attendre (on passe à
   * l'étape suivante) ; si TOUTES les étapes sont pleines, l'appel attend sur le
   * fournisseur déjà utilisé par cette clé d'API (cache chaud), sinon le principal.
   */
  function serviceRollingButton(service) {
    const on = service.rolling === true;
    return h("button", {
      class: `btn btn--toggle btn--toggle--rolling ${on ? "is-on" : "is-off"}`,
      text: on ? "rolling" : "file d'attente",
      attrs: {
        type: "button",
        "aria-pressed": on ? "true" : "false",
        title: on
          ? `Désactiver le mode rolling de « ${service.name} » (retour à la file d'attente)`
          : `Activer le mode rolling de « ${service.name} » (ne pas patienter : passer à l'étape suivante)`,
      },
      on: { click: () => void toggleServiceRolling(service) },
    });
  }

  async function toggleServiceRolling(service) {
    const previous = service.rolling === true;
    const next = !previous;
    service.rolling = next; // affichage optimiste (badge ET bouton)
    renderServices();

    try {
      const data = await apiRequest(`/api/services/${encodeURIComponent(service.name)}`, {
        method: "PUT",
        body: { rolling: next },
      });
      // Le SERVEUR fait foi : on recale l'affichage sur SA réponse.
      const saved = data && data.service;
      if (saved && typeof saved.rolling === "boolean") service.rolling = saved.rolling;
      renderServices();
      if (service.rolling === next) {
        notify(
          next
            ? `« ${service.name} » en mode rolling — une étape pleine est sautée, sans attente.`
            : `« ${service.name} » revient à la file d'attente (aucune étape sautée pour cause de charge).`,
          next ? "success" : "info",
        );
      } else {
        notify(
          `« ${service.name} » : le serveur a enregistré « ${service.rolling ? "rolling" : "file d'attente"} ».`,
          "warning",
        );
      }
    } catch (err) {
      service.rolling = previous; // retour à l'état réellement enregistré
      renderServices();
      const reason = (err && err.message) || "réseau indisponible";
      notify(
        `Changement non enregistré (${reason}) — « ${service.name} » reste en ${previous ? "rolling" : "file d'attente"}.`,
        "error",
      );
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Activation d'UNE ÉTAPE (bouton ON/OFF par modèle, depuis la carte)
  // ════════════════════════════════════════════════════════════════════════

  /**
   * Bouton ON/OFF d'une LIGNE d'étape (principal ou repli) : bascule
   * `step.enabled` et enregistre TOUT DE SUITE — même mécanique que les boutons
   * du service (affichage optimiste, recalage sur la réponse du serveur, retour
   * arrière + message honnête si l'enregistrement échoue).
   *
   * Une étape désactivée est CONSERVÉE (position, libellé `principal`/`repli n`,
   * fournisseur, modèle, réflexion) : la chaîne la saute simplement, avec un
   * motif distinct d'une saturation. Le bouton du SERVICE reste le MAÎTRE :
   * service éteint = rien n'est appelé, même si des étapes sont actives.
   */
  function stepEnabledButton(service, step, index) {
    const on = isStepEnabled(step);
    const role = stepRoleLabel(index);
    const model = step.model || "modèle vide";
    return h("button", {
      class: `btn btn--toggle btn--small btn--step-toggle ${on ? "is-on" : "is-off"}`,
      text: on ? "on" : "off",
      attrs: {
        type: "button",
        "aria-pressed": on ? "true" : "false",
        title: on
          ? `Désactiver le ${role} (${model}) — il sera sauté, sans être supprimé`
          : `Activer le ${role} (${model})`,
      },
      on: {
        click: (event) => {
          // Clic CLOS : ne démarre ni glisser-déposer ni test d'étape.
          event.preventDefault();
          event.stopPropagation();
          void toggleStepEnabled(service, index);
        },
      },
    });
  }

  async function toggleStepEnabled(service, index) {
    const previous = serviceToSteps(service);
    if (!previous[index]) return;
    const wasOn = isStepEnabled(previous[index]);
    const role = stepRoleLabel(index);
    const next = withStepEnabled(previous, index, !wasOn);

    clearStepTests(service.name); // le verdict portait sur l'état précédent de l'étape
    applyStepsToService(service, next); // affichage optimiste (ligne atténuée)
    renderServices();

    try {
      const data = await saveServiceSteps(service, next);
      // Le SERVEUR fait foi : on recale l'affichage sur SA réponse.
      const saved = data && data.service;
      if (saved) applyStepsToService(service, serviceToSteps(saved));
      renderServices();

      const steps = serviceToSteps(service);
      const nowOn = steps[index] ? isStepEnabled(steps[index]) : !wasOn;
      if (nowOn !== !wasOn) {
        notify(
          `« ${service.name} » : le serveur a enregistré le ${role} ${nowOn ? "activé" : "désactivé"}.`,
          "warning",
        );
      } else if (!nowOn && enabledSteps(steps).length === 0) {
        // Honnête : le service refuse désormais les appels, on le dit AVANT qu'il échoue.
        notify(
          `« ${service.name} » : plus aucune étape activée — les appels seront refusés tant qu'une étape n'est pas réactivée.`,
          "warning",
        );
      } else {
        notify(
          `« ${service.name} » : ${role} ${nowOn ? "activé — de nouveau dans la chaîne." : "désactivé — sauté, mais conservé dans la liste."}`,
          nowOn ? "success" : "info",
        );
      }
    } catch (err) {
      applyStepsToService(service, previous); // retour à l'état réellement enregistré
      renderServices();
      const reason = (err && err.message) || "réseau indisponible";
      notify(
        `Changement non enregistré (${reason}) — le ${role} de « ${service.name} » reste ${wasOn ? "activé" : "désactivé"}.`,
        "error",
      );
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Test d'une ÉTAPE (bouton « Tester » + zone « Tester les modèles »)
  // ════════════════════════════════════════════════════════════════════════

  /** Prompt par défaut : court, sans ambiguïté, facile à vérifier à l'œil. */
  const DEFAULT_TEST_PROMPT = "Réponds uniquement : ok";

  /** `max_tokens` de l'interface (le serveur plafonne de toute façon à 256). */
  const DEFAULT_TEST_MAX_TOKENS = 64;

  /** Résultats des tests d'étape, clé `service:index` — survivent à un re-rendu. */
  const stepTestResults = new Map();

  /** Tests en cours (clé `service:index`) : pas de double clic. */
  const stepTestsRunning = new Set();

  function stepTestKey(name, index) {
    return `${name}:${index}`;
  }

  /**
   * Oublie les verdicts d'un service : après un déplacement d'étape, une
   * modification ou une suppression, un ancien ✅ ne désigne plus la même ligne.
   */
  function clearStepTests(serviceName) {
    const prefix = `${serviceName}:`;
    for (const key of [...stepTestResults.keys()]) {
      if (key.startsWith(prefix)) stepTestResults.delete(key);
    }
  }

  /** Libellés COURTS des motifs d'échec (codes du serveur → français lisible). */
  const TEST_REASON_LABELS = {
    auth_error: "clé du fournisseur refusée",
    quota: "quota épuisé",
    rate_limit: "débit dépassé",
    overloaded: "fournisseur indisponible",
    network_error: "réseau injoignable",
    upstream_error: "requête refusée",
    provider_disabled: "fournisseur désactivé",
    provider_missing: "fournisseur inconnu",
    step_disabled: "étape désactivée",
    timeout: "délai dépassé",
    busy: "file d'attente saturée",
    password_default: "mot de passe par défaut",
    unauthorized: "session expirée",
    request_failed: "requête refusée",
    internal_error: "échec du relais",
  };

  /** Tokens lisibles ; « — » quand le fournisseur ne les expose pas. */
  function formatTestTokens(tokens) {
    const t = tokens || {};
    const show = (v) => (typeof v === "number" && Number.isFinite(v) ? formatNumber(v) : "—");
    return `entrée ${show(t.prompt)} · sortie ${show(t.completion)} · réflexion ${show(t.reasoning)}`;
  }

  /** Motif d'échec HUMAIN : code HTTP + motif catégorisé, jamais un JSON brut. */
  function describeTestError(result) {
    const err = (result && result.error) || {};
    const label = TEST_REASON_LABELS[err.reason] || "échec du fournisseur";
    const status = Number(result && result.status) || 0;
    return status > 0 ? `HTTP ${status} — ${label}` : label;
  }

  /**
   * Motif d'une requête de test REFUSÉE par Switchy (avant tout appel
   * fournisseur) : session expirée, mot de passe par défaut, validation. Le
   * message est celui du serveur — jamais un « échec » générique.
   */
  function testRequestError(err) {
    const code = err && err.data && err.data.code;
    if (code === "PASSWORD_NOT_CHANGED") {
      showDefaultPasswordBanner(true);
      return {
        code,
        reason: "password_default",
        message: "Changez le mot de passe administrateur par défaut (onglet Réglages) avant de tester un modèle.",
      };
    }
    if ((err && err.status) === 401) {
      return { code: "unauthorized", reason: "unauthorized", message: "Session expirée — reconnectez-vous." };
    }
    return {
      code: "request_failed",
      reason: "request_failed",
      message: (err && err.message) || "réseau indisponible",
    };
  }

  /** Peint (ou efface) le verdict d'un test d'étape sur la carte. */
  function paintStepTestResult(serviceName, index, resultEl) {
    if (!resultEl) return;
    const result = stepTestResults.get(stepTestKey(serviceName, index));
    if (!result) {
      resultEl.className = "step-test-result";
      resultEl.textContent = "";
      resultEl.removeAttribute("title");
      return;
    }
    if (result.ok) {
      resultEl.className = "step-test-result is-ok";
      resultEl.textContent = `✅ OK · ${formatDuration(result.latencyMs)}`;
      resultEl.title = `réponse : ${(result.text || "(vide)").slice(0, 200)}`;
    } else {
      resultEl.className = "step-test-result is-error";
      resultEl.textContent = `❌ ${describeTestError(result)}`;
      resultEl.title = (result.error && result.error.message) || "";
    }
  }

  /**
   * Teste UNE étape (fournisseur + modèle + réflexion) SANS passer par la chaîne
   * de replis, et affiche le verdict à côté de l'étape.
   *
   * Requête MINIMALE (prompt court, 64 tokens, 30 s côté serveur) : c'est du quota
   * utilisateur. Le bouton passe en état « en cours » et refuse le double clic.
   */
  async function runStepTest(service, index, button, resultEl) {
    const key = stepTestKey(service.name, index);
    if (stepTestsRunning.has(key)) return;
    stepTestsRunning.add(key);
    button.disabled = true;
    button.textContent = "Test…";
    if (resultEl) {
      resultEl.className = "step-test-result is-pending";
      resultEl.textContent = "en cours…";
    }

    let result;
    try {
      result = await apiRequest(`/api/services/${encodeURIComponent(service.name)}/test`, {
        method: "POST",
        body: { stepIndex: index, prompt: DEFAULT_TEST_PROMPT, maxTokens: DEFAULT_TEST_MAX_TOKENS },
        timeout: 40000,
      });
    } catch (err) {
      // Échec de la REQUÊTE (session, mot de passe par défaut, réseau) : honnête
      // et distinct d'un échec du fournisseur.
      result = {
        ok: false,
        status: (err && err.status) || 0,
        latencyMs: 0,
        error: testRequestError(err),
      };
    } finally {
      stepTestsRunning.delete(key);
      button.disabled = false;
      button.textContent = "Tester";
    }

    stepTestResults.set(key, result);
    paintStepTestResult(service.name, index, resultEl);
  }

  /** Remplit le sélecteur de SERVICE de la zone de test (sans perdre le choix courant). */
  function renderTestServiceSelect() {
    const select = $("test-service");
    if (!select) return;
    const current = select.value;
    select.replaceChildren();
    for (const s of state.services) {
      select.append(h("option", { text: s.enabled ? s.name : `${s.name} (désactivé)`, attrs: { value: s.name } }));
    }
    if (current && state.services.some((s) => s.name === current)) select.value = current;
    renderTestStepSelect();
  }

  /** Remplit le sélecteur d'ÉTAPE du service choisi (principal, repli 1…). */
  function renderTestStepSelect() {
    const serviceSelect = $("test-service");
    const stepSelect = $("test-step");
    if (!serviceSelect || !stepSelect) return;
    const current = stepSelect.value;
    const service = state.services.find((s) => s.name === serviceSelect.value);
    stepSelect.replaceChildren();
    if (!service) {
      stepSelect.disabled = true;
      return;
    }
    stepSelect.disabled = false;
    serviceToSteps(service).forEach((step, index) => {
      const off = !isStepEnabled(step) ? " (désactivé)" : "";
      const label = `${stepRoleLabel(index)} — ${step.model || "(modèle vide)"}${off}`;
      stepSelect.append(h("option", { text: label, attrs: { value: String(index) } }));
    });
    if (current !== "" && Number(current) < stepSelect.options.length) stepSelect.value = current;
  }

  /**
   * Zone « Tester les modèles » : envoie un appel COURT à l'étape choisie et
   * affiche texte, durée, tokens, fournisseur/modèle réellement utilisés et le
   * recours éventuel à un repli. Aucune clé, aucun JSON brut, aucune URL.
   */
  async function runZoneTest() {
    const button = $("test-run");
    const out = $("test-result");
    const serviceSelect = $("test-service");
    const stepSelect = $("test-step");
    const promptInput = $("test-prompt");
    const maxTokensInput = $("test-max-tokens");
    if (!button || !out || !serviceSelect || !stepSelect) return;

    const serviceName = serviceSelect.value;
    const service = state.services.find((s) => s.name === serviceName);
    if (!service) {
      notify("Choisissez un service à tester.", "warning");
      return;
    }
    const stepIndex = Number(stepSelect.value);
    if (!Number.isInteger(stepIndex) || stepIndex < 0) {
      notify("Choisissez une étape à tester.", "warning");
      return;
    }
    const prompt = String((promptInput && promptInput.value) || "").trim() || DEFAULT_TEST_PROMPT;
    const rawMax = Number((maxTokensInput && maxTokensInput.value) || DEFAULT_TEST_MAX_TOKENS);
    const maxTokens = Number.isFinite(rawMax) && rawMax >= 1 ? Math.min(256, Math.round(rawMax)) : DEFAULT_TEST_MAX_TOKENS;

    button.disabled = true;
    button.textContent = "Test…";
    out.hidden = false;
    out.className = "testzone-result is-pending";
    out.replaceChildren(h("p", { class: "muted", text: "Appel en cours…" }));

    let result = null;
    let failure = null;
    try {
      result = await apiRequest(`/api/services/${encodeURIComponent(serviceName)}/test`, {
        method: "POST",
        body: { stepIndex, prompt, maxTokens },
        timeout: 40000,
      });
    } catch (err) {
      failure = err;
    } finally {
      button.disabled = false;
      button.textContent = "Tester";
    }

    if (failure) {
      const info = testRequestError(failure);
      out.className = "testzone-result is-error";
      out.replaceChildren(
        h("p", { class: "testzone-verdict is-error", text: `❌ requête refusée par Switchy` }),
        h("p", { class: "muted", text: info.message }),
      );
      return;
    }

    renderTestOutcome(result || {}, out);
    // Le verdict de la CARTE suit celui de la zone : une seule vérité.
    stepTestResults.set(stepTestKey(serviceName, stepIndex), result);
    renderServices();
  }

  /** Affiche le résultat complet d'un test de zone (lecture immédiate, sans jargon). */
  function renderTestOutcome(data, out) {
    const ok = data && data.ok === true;
    out.className = `testzone-result ${ok ? "is-ok" : "is-error"}`;
    const verdict = ok ? "✅ Réponse reçue" : `❌ ${describeTestError(data)}`;
    const nodes = [h("p", { class: "testzone-verdict " + (ok ? "is-ok" : "is-error"), text: verdict })];
    if (!ok && data && data.error && data.error.message) {
      nodes.push(h("p", { class: "muted", text: data.error.message }));
    }

    const dl = h("dl", { class: "kv" });
    const row = (term, value) => dl.append(h("div", null, h("dt", { text: term }), h("dd", { text: value })));
    const stepIndex = data && Number.isInteger(data.stepIndex) ? data.stepIndex : 0;
    row("étape", `${stepRoleLabel(stepIndex)}${data && data.fellBack ? " (repli sollicité)" : " (aucun repli)"}`);
    row("fournisseur", data && data.providerId ? providerLabel(data.providerId) : "—");
    row("modèle", (data && data.model) || "—");
    row("réflexion", (data && data.reasoning) || "off");
    row("durée", formatDuration(data && data.latencyMs));
    row("tokens", formatTestTokens(data && data.tokens));
    nodes.push(dl);

    if (ok) {
      const text = String((data && data.text) || "").trim();
      nodes.push(h("pre", { class: "testzone-text", text: text === "" ? "(réponse vide)" : text }));
    }
    out.replaceChildren(...nodes);
  }

  function renderServiceCard(s) {
    // Un service désactivé reste VISIBLE (on doit pouvoir le réactiver) mais
    // atténué : l'écran ne laisse jamais croire qu'il sert des appels.
    const duplicate = s.name === state.duplicatedServiceName;
    const renamed = s.name === state.renamedServiceName;
    const card = h("article", {
      class:
        "card item-card" +
        (s.enabled ? "" : " is-disabled") +
        (duplicate ? " is-duplicated" : "") +
        (renamed ? " is-renamed" : ""),
      attrs: { "data-service-name": s.name },
    });

    const head = h("header", { class: "item-head" });
    const idBox = h("div", { class: "item-id" });
    // Titre tronqué à une ligne (CSS) : l'infobulle garde le nom complet.
    idBox.append(h("h3", { class: "item-title", text: s.name, attrs: { title: s.name } }));
    if (s.description) idBox.append(h("p", { class: "item-desc", text: s.description }));
    head.append(idBox);

    const actions = h("div", { class: "item-actions" });
    actions.append(
      iconButton("pencil", "Modifier", {
        class: "btn btn--icon",
        iconOnly: true,
        attrs: { "data-focus-key": `service:${s.name}:edit` },
        on: { click: () => openServiceForm(s) },
      }),
    );
    // Dupliquer : ouvre le formulaire PRÉ-REMPLI avec la définition complète de
    // la source (nom suggéré « <source>-copie ») — l'enregistrement crée un
    // NOUVEAU service (`POST /api/services/:name/duplicate`).
    actions.append(
      iconButton("copy", "Dupliquer", {
        class: "btn btn--icon",
        iconOnly: true,
        attrs: { "data-focus-key": `service:${s.name}:duplicate` },
        on: { click: () => duplicateService(s) },
      }),
    );
    // Renommer : le nom EST l'identifiant appelé par les clients — un flux
    // DÉDIÉ (avertissement + saisie du nouveau nom + confirmation), jamais un
    // champ libre dans le formulaire d'édition.
    actions.append(
      iconButton("edit", "Renommer", {
        class: "btn btn--icon",
        iconOnly: true,
        attrs: { "data-focus-key": `service:${s.name}:rename` },
        on: { click: () => renameService(s) },
      }),
    );
    actions.append(
      iconButton("trash", "Supprimer", {
        class: "btn btn--icon btn--danger",
        iconOnly: true,
        attrs: { "data-focus-key": `service:${s.name}:delete` },
        on: { click: () => deleteService(s) },
      }),
    );
    head.append(actions);
    card.append(head);

    // Rangée de PILULES : état du service, bascules immédiates (on/off,
    // rolling) et capacités — tout se lit sans déplier la carte.
    const pills = h("div", { class: "badges item-pills" });
    // Bouton ET pastille lisent le MÊME champ `enabled` : jamais deux vérités.
    pills.append(serviceToggleButton(s));
    pills.append(serviceRollingButton(s));
    if (s.prioritaire) pills.append(badge("prioritaire", "env"));
    if (s.vision) pills.append(badge("vision", "ok"));
    pills.append(badge(`${s.fallbacks ? s.fallbacks.length : 0} repli(s)`));
    // Étapes éteintes : annoncées sur la carte (une ligne grisée passe inaperçue).
    const offSteps = serviceToSteps(s).length - enabledSteps(serviceToSteps(s)).length;
    if (offSteps > 0) pills.append(badge(`${offSteps} étape(s) désactivée(s)`, "warn"));
    card.append(pills);

    // Chaîne d'étapes en RAIL VERTICAL : pastille de rang → modèle → méta.
    const stepsEl = h("ol", { class: "steps steps--sortable" });
    let currentSteps = serviceToSteps(s);
    const drawSteps = () => {
      stepsEl.replaceChildren();
      currentSteps.forEach((step, index) => {
        stepsEl.append(cardStepItem(s, step, index, currentSteps.length, (from, to) => void reorderServiceSteps(s, from, to)));
      });
    };
    drawSteps();
    attachStepReordering(stepsEl, (from, to) => void reorderServiceSteps(s, from, to));
    card.append(stepsEl);

    // Pied de carte : contexte / tokens max / charge (l'essentiel chiffré).
    const foot = h("footer", { class: "svc-foot" });
    foot.append(h("span", null, "contexte ", h("b", { text: formatNumber(s.contextWindow) })));
    foot.append(h("span", null, "tokens max ", h("b", { text: formatNumber(s.maxOutputTokens) })));
    foot.append(
      h(
        "span",
        null,
        "charge ",
        h("b", { text: s.rolling ? "rolling" : "file d'attente" }),
      ),
    );
    if (s.prioritaire) foot.append(h("span", null, "priorité ", h("b", { text: "passe en premier" })));
    card.append(foot);
    return card;
  }

  /**
   * Une étape de la CARTE : bouton ON/OFF de la ligne + poignée de glisser +
   * boutons ↑/↓ + bouton « Tester ».
   * La persistance de l'ordre est IMMÉDIATE (aucun bouton « Enregistrer ») :
   * `onMove` remonte des index de liste, traités par `reorderServiceSteps`.
   *
   * Une étape DÉSACTIVÉE garde sa place (on peut la réordonner, la modifier,
   * la supprimer) et reste lisible : seule la ligne est atténuée.
   *
   * « Tester » teste CETTE étape (fournisseur + modèle + réflexion) SANS passer
   * par la chaîne de replis : le verdict s'affiche juste à côté. Une étape
   * éteinte n'est pas testable (le serveur refuse aussi) : le bouton est
   * désactivé avec la raison en infobulle.
   */
  function cardStepItem(service, step, index, total, onMove) {
    const on = isStepEnabled(step);
    const role = stepRoleLabel(index);
    const li = h("li", {
      class: `step step--sortable${index === 0 ? " step--head" : ""}${on ? "" : " is-step-disabled"}`,
      attrs: { "data-step-index": String(index) },
    });

    // Pastille de RANG posée sur le rail (décor : le rôle reste écrit en toutes
    // lettres dans la méta, l'information ne dépend donc pas du chiffre).
    li.append(
      h("span", { class: "step-rank", text: String(index + 1), attrs: { "aria-hidden": "true" } }),
    );

    // Bloc central : modèle en gras, puis la méta (rôle · fournisseur · réflexion).
    const main = h("div", { class: "step-main" });
    const model = step.model || "(modèle vide)";
    main.append(h("span", { class: "step-model", text: model, attrs: { title: model } }));
    const meta = h("div", { class: "step-meta" });
    meta.append(h("span", { class: "step-role", text: role }));
    meta.append(h("span", { class: "step-provider", text: providerLabel(step.providerId) }));
    meta.append(h("span", { class: "step-reason", text: `réflexion ${step.reasoning || "off"}` }));
    main.append(meta);
    li.append(main);

    // Test de l'étape : le bouton rejoint les outils (à droite), le verdict
    // s'affiche sur SA PROPRE ligne — la carte ne se comprime jamais.
    const resultEl = h("span", { class: "step-test-result", attrs: { role: "status", "aria-live": "polite" } });
    const testBtn = h("button", {
      class: "btn btn--ghost btn--small",
      text: "Tester",
      attrs: {
        type: "button",
        title: on
          ? `Tester ${role} : ${step.model || "(modèle vide)"}`
          : `étape désactivée — réactivez-la (bouton « on ») pour la tester`,
      },
      on: { click: () => void runStepTest(service, index, testBtn, resultEl) },
    });
    if (!on) testBtn.disabled = true;
    const key = stepTestKey(service.name, index);
    if (stepTestsRunning.has(key)) {
      testBtn.disabled = true;
      testBtn.textContent = "Test…";
      resultEl.className = "step-test-result is-pending";
      resultEl.textContent = "en cours…";
    } else {
      paintStepTestResult(service.name, index, resultEl);
    }

    // Outils de la ligne : on/off · poignée · ↑ ↓ · Tester (tous à droite).
    const tools = stepMoveTools(index, total, role, onMove);
    tools.wrap.append(testBtn);
    tools.wrap.prepend(stepGrip(role));
    tools.wrap.prepend(stepEnabledButton(service, step, index));
    li.append(tools.wrap);
    li.append(resultEl);
    // Une seule étape : ni poignée ni flèches (rien à déplacer) — le test reste.
    if (total < 2) {
      for (const node of tools.wrap.querySelectorAll(".step-grip")) node.hidden = true;
      tools.up.hidden = true;
      tools.down.hidden = true;
    }
    return li;
  }

  /** Poignée de préhension EXPLICITE : seule zone qui démarre un glisser. */
  function stepGrip(role) {
    return h("span", {
      class: "step-grip",
      text: "⠿",
      attrs: {
        draggable: "true",
        "aria-hidden": "false",
        role: "button",
        tabindex: "-1",
        title: "Glisser pour changer l'ordre",
        "aria-label": `Déplacer l'étape ${role} (glisser)`,
      },
    });
  }

  /**
   * Boutons ↑/↓ d'une étape — OBLIGATOIRES (clavier, mobile, sans souris).
   * Bornes : les flèches impossibles sont désactivées (et `moveStep` ignore
   * de toute façon un index hors bornes).
   */
  function stepMoveTools(index, total, role, onMove) {
    const wrap = h("div", { class: "step-tools" });
    // Flèche seule à l'écran (le libellé complet reste dans aria-label/title).
    const arrow = (glyph, label, target, disabled) => {
      const btn = h("button", {
        class: "btn btn--ghost btn--icon",
        text: glyph,
        attrs: { type: "button", "aria-label": `${label} ${role}`, title: `${label} ${role}` },
        on: { click: () => onMove(index, target) },
      });
      btn.disabled = disabled;
      return btn;
    };
    const up = arrow("↑", "Monter", index - 1, index === 0);
    const down = arrow("↓", "Descendre", index + 1, index >= total - 1);
    wrap.append(up, down);
    return { wrap, up, down };
  }

  /**
   * Glisser-déposer d'une liste ordonnée d'étapes (`<li data-step-index>` avec
   * une `.step-grip`). UNE SEULE implémentation : la carte et la fenêtre
   * « Modifier » l'utilisent toutes les deux.
   *
   * Seule la POIGNÉE démarre un glisser (`draggable` sur elle) : un clic sur
   * « Modifier » / « Supprimer », une sélection de texte ou l'édition d'un
   * champ ne déplacent donc jamais rien.
   */
  function attachStepReordering(listEl, onMove) {
    let draggingIndex = null;

    const clearMarks = () => {
      for (const li of listEl.children) li.classList.remove("is-dragging", "insert-before", "insert-after");
    };

    /** Position d'insertion (0..n) dans la liste ORIGINALE, moitié haute/basse. */
    const insertionIndexAt = (event, li) => {
      const rect = li.getBoundingClientRect();
      const index = Number(li.dataset.stepIndex);
      const after = event.clientY > rect.top + rect.height / 2;
      return after ? index + 1 : index;
    };

    /** `onMove(from, to)` : même contrat que `moveStep`. */
    const fire = (from, to) => {
      if (typeof onMove === "function") onMove(from, to);
    };

    listEl.addEventListener("dragstart", (event) => {
      const grip = event.target && event.target.closest ? event.target.closest(".step-grip") : null;
      if (!grip) {
        // Glisser démarré ailleurs (sélection de texte, bouton…) : on le refuse.
        event.preventDefault();
        return;
      }
      const li = grip.closest("li");
      if (!li || !listEl.contains(li)) {
        event.preventDefault();
        return;
      }
      draggingIndex = Number(li.dataset.stepIndex);
      li.classList.add("is-dragging");
      listEl.classList.add("is-dragging-list");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(draggingIndex));
      }
    });

    listEl.addEventListener("dragover", (event) => {
      if (draggingIndex === null) return;
      const li = event.target && event.target.closest ? event.target.closest("li") : null;
      if (!li || !listEl.contains(li)) return;
      event.preventDefault(); // « drop » autorisé
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const index = Number(li.dataset.stepIndex);
      const insertion = insertionIndexAt(event, li);
      for (const el of listEl.children) el.classList.remove("insert-before", "insert-after");
      if (insertion !== draggingIndex && insertion !== draggingIndex + 1) {
        li.classList.add(insertion > index ? "insert-after" : "insert-before");
      }
    });

    listEl.addEventListener("dragleave", (event) => {
      if (!event.relatedTarget || !listEl.contains(event.relatedTarget)) {
        for (const el of listEl.children) el.classList.remove("insert-before", "insert-after");
      }
    });

    listEl.addEventListener("drop", (event) => {
      if (draggingIndex === null) return;
      event.preventDefault();
      const li = event.target && event.target.closest ? event.target.closest("li") : null;
      const from = draggingIndex;
      const to = li ? dropToIndex(from, insertionIndexAt(event, li)) : from;
      draggingIndex = null;
      clearMarks();
      listEl.classList.remove("is-dragging-list");
      if (to === from) return;
      fire(from, to);
    });

    listEl.addEventListener("dragend", () => {
      draggingIndex = null;
      clearMarks();
      listEl.classList.remove("is-dragging-list");
    });
  }

  /**
   * Persistance IMMÉDIATE de l'ordre des étapes d'un service (carte).
   *
   * Choix d'annulation : `toast` avec bouton « Annuler » (PAS de délai avant
   * enregistrement). Raison : un délai laisse une fenêtre où l'écran montre un
   * ordre non encore enregistré ; ici l'écran bascule tout de suite, puis le
   * serveur confirme. Et si l'enregistrement ÉCHOUE, l'ordre précédent est
   * remis à l'écran et une erreur honnête est affichée — jamais un affichage
   * qui ne correspond pas à ce qui est enregistré.
   */
  async function reorderServiceSteps(service, from, to) {
    const previous = serviceToSteps(service);
    const next = moveStep(previous, from, to);
    if (next.length === 0) return; // jamais de liste vide
    if (sameSteps(previous, next)) return;

    clearStepTests(service.name); // les verdicts portaient sur l'ordre précédent
    applyStepsToService(service, next); // affichage optimiste
    renderServices();

    try {
      await saveServiceSteps(service, next);
    } catch (err) {
      applyStepsToService(service, previous); // retour à l'ordre réellement enregistré
      renderServices();
      const reason = (err && err.message) || "réseau indisponible";
      notify(`Ordre non enregistré (${reason}). « ${service.name} » garde son ordre précédent.`, "error");
      return;
    }

    notify(`Ordre des étapes de « ${service.name} » enregistré.`, "success", {
      actions: [{ label: "Annuler", onClick: () => void undoServiceSteps(service, previous) }],
    });
  }

  /** « Annuler » du toast : remet l'ordre précédent (et le persiste). */
  async function undoServiceSteps(service, previous) {
    const current = serviceToSteps(service);
    if (sameSteps(current, previous)) return;
    applyStepsToService(service, previous);
    renderServices();
    try {
      await saveServiceSteps(service, previous);
      notify(`Ordre précédent rétabli pour « ${service.name} ».`, "info");
    } catch (err) {
      applyStepsToService(service, current);
      renderServices();
      const reason = (err && err.message) || "réseau indisponible";
      notify(`Annulation impossible (${reason}) : l'ordre enregistré est conservé.`, "error");
    }
  }

  /** Écrit l'ordre dans le service EN MÉMOIRE (l'écran ne ment jamais). */
  function applyStepsToService(service, steps) {
    const shape = stepsToServiceShape(steps);
    if (!shape.principal) return;
    service.principal = shape.principal;
    service.fallbacks = shape.fallbacks;
  }

  /** PUT partiel (le serveur n'exige que les champs fournis) — renvoie `{ service }`. */
  async function saveServiceSteps(service, steps) {
    const shape = stepsToServiceShape(steps);
    if (!shape.principal) throw new Error("un service garde toujours au moins une étape");
    return apiRequest(`/api/services/${encodeURIComponent(service.name)}`, {
      method: "PUT",
      body: { principal: shape.principal, fallbacks: shape.fallbacks },
    });
  }

  const sameSteps = (a, b) => a.length === b.length && a.every((step, i) => step === b[i]);

  function formatNumber(n) {
    const num = Number(n);
    return Number.isFinite(num) ? num.toLocaleString("fr-FR") : String(n == null ? "—" : n);
  }

  /**
   * ÉDITEUR D'ÉTAPES (fenêtre « Modifier ») : UNE liste ordonnée — la 1re étape
   * est le PRINCIPAL, les suivantes sont les replis 1, 2… Chaque ligne porte sa
   * poignée de glisser (⠿), ses boutons ↑/↓ et son couple (fournisseur, modèle,
   * réflexion). Les libellés sont RENUMÉROTÉS à chaque déplacement.
   *
   * `steps()` renvoie la liste ordonnée SANS les lignes restées vides, sauf la
   * 1re (le principal, toujours conservée pour un message d'erreur explicite) ;
   * l'appelant la convertit avec `stepsToServiceShape` — aucune logique de
   * conversion n'est dupliquée ici. `ignoredEmpty()` compte les replis écartés
   * pour pouvoir prévenir l'utilisateur au lieu de les supprimer en silence.
   *
   * `opts.onCapabilities(info, providerId)` : capacités du modèle PRINCIPAL
   * (ligne 0), remontées à l'appelant pour pré-remplir contexte / tokens /
   * vision. `opts.onModelChange()` : l'utilisateur a lui-même changé le modèle
   * principal (l'appelant lève alors la protection des champs déjà saisis).
   */
  function buildStepsEditor(initialSteps, opts) {
    opts = opts || {};
    const wrap = h("div", { class: "steps-editor-wrap" });
    const rows = h("ol", { class: "steps-editor" });
    /** Ligne (li) → sélecteur de modèle (public/model-picker.js). */
    const pickers = new Map();
    const firstProvider = (state.providers[0] && state.providers[0].id) || "";
    let steps =
      Array.isArray(initialSteps) && initialSteps.length > 0
        ? initialSteps.slice()
        : [{ providerId: firstProvider, model: "", reasoning: "off", enabled: true }];

    /** Relit une ligne du DOM : une saisie en cours n'est jamais perdue. */
    function readRow(li) {
      const providerSel = li.querySelector("select.step-provider-select");
      const picker = pickers.get(li);
      const reasoningSel = li.querySelector("select.step-reasoning-select");
      const enabledBox = li.querySelector("input.step-enabled-input");
      return {
        providerId: providerSel ? providerSel.value : "",
        // La valeur enregistrée = l'IDENTIFIANT du modèle (le champ n'affiche
        // que le libellé lisible quand un modèle est sélectionné).
        model: picker ? picker.getValue() : "",
        // Sélecteur DÉSACTIVÉ (aucun modèle choisi) ⇒ rien n'est envoyé : un
        // niveau de réflexion n'a de sens que pour un modèle donné.
        reasoning:
          reasoningSel && !reasoningSel.disabled ? reasoningSel.value : "off",
        // Absent = ACTIVÉE (rétro-compatible) ; la case est la seule vérité ici.
        enabled: enabledBox ? enabledBox.checked : true,
      };
    }

    /** Fige les saisies dans le modèle avant tout re-rendu. */
    function commit() {
      const read = [];
      for (const li of rows.children) read.push(readRow(li));
      if (read.length > 0) steps = read;
    }

    function move(from, to) {
      commit();
      const next = moveStep(steps, from, to);
      if (next.length === 0 || sameSteps(steps, next)) return;
      steps = next;
      draw();
    }

    function removeAt(index) {
      commit();
      if (steps.length <= 1) return; // jamais de liste vide : le principal reste
      if (index < 0 || index >= steps.length) return;
      steps = steps.filter((_, i) => i !== index);
      draw();
    }

    function makeRow(step, index) {
      const on = isStepEnabled(step);
      const li = h("li", {
        class: `step-editor-row${on ? "" : " is-step-disabled"}`,
        attrs: { "data-step-index": String(index) },
      });
      const role = stepRoleLabel(index);

      li.append(stepGrip(role));
      li.append(h("span", { class: "step-role", text: role }));

      // Case ON/OFF de l'étape — même champ `enabled` que le bouton de la carte.
      const enabledBox = h("input", {
        class: "step-enabled-input",
        attrs: { type: "checkbox", "aria-label": `Étape ${role} activée`, title: `Étape ${role} activée` },
      });
      enabledBox.checked = on;
      enabledBox.addEventListener("change", () => {
        li.classList.toggle("is-step-disabled", !enabledBox.checked);
      });
      li.append(enabledBox);

      const providerSel = buildSelect(
        state.providers.map((p) => ({ value: p.id, label: p.label || p.id })),
        step.providerId || firstProvider,
      );
      providerSel.className = "step-provider-select";
      providerSel.setAttribute("aria-label", `fournisseur — ${role}`);

      // Sélecteur de modèle (combobox : recherche, filtres, tri, détail, récents).
      // Aucun appel réseau propre : `fetchProviderModels` lui est injecté, et la
      // sélection remonte ici (`onSelect` / `onCommit`) pour la détection.
      const model = createModelPicker({
        providerId: step.providerId || providerSel.value,
        value: step.model,
        label: `modèle — ${role}`,
        providerLabel,
        loadModels: fetchProviderModels,
        onSelect: (picked) => {
          // 1) l'utilisateur a changé le modèle PRINCIPAL : les champs du service
          //    ne sont plus protégés (le pré-remplissage peut de nouveau écrire).
          // 2) pré-remplissage immédiat avec les métadonnées de la LISTE (aucun
          //    appel réseau), puis détection serveur (niveaux de réflexion).
          if (index === 0 && typeof opts.onModelChange === "function") opts.onModelChange();
          if (index === 0 && typeof opts.onCapabilities === "function") {
            opts.onCapabilities(listModelInfo(picked, providerSel.value), providerSel.value);
          }
          void detect(true);
        },
        onCommit: (modelId) => {
          if (index === 0 && typeof opts.onModelChange === "function") opts.onModelChange();
          void detect(modelId !== "");
        },
      });
      model.root.classList.add("step-model-picker");
      pickers.set(li, model);

      const reasoningSel = buildSelect(reasoningOptions(null), step.reasoning || "off");
      reasoningSel.className = "step-reasoning-select";
      reasoningSel.setAttribute("aria-label", `réflexion — ${role}`);
      reasoningSel.addEventListener("change", () => {
        reasoningSel.dataset.touched = "1";
      });

      /**
       * Le niveau de réflexion dépend du MODÈLE choisi : sans modèle, le
       * sélecteur est DÉSACTIVÉ (on ne règle pas la réflexion d'un modèle
       * qu'on n'a pas encore choisi). `readRow` renvoie alors « off ».
       */
      function setReasoningEnabled(enabled) {
        reasoningSel.disabled = !enabled;
        reasoningSel.title = enabled ? "" : "Choisissez d'abord un modèle";
        if (enabled) reasoningSel.removeAttribute("aria-disabled");
        else reasoningSel.setAttribute("aria-disabled", "true");
      }
      setReasoningEnabled(Boolean(step.model));

      const hint = h("p", { class: "step-hint muted", attrs: { hidden: "hidden" } });

      /**
       * Niveaux de réflexion réels du modèle (détection chez le fournisseur).
       * `userAction` = changement/blur volontaire : seul ce cas remonte les
       * capacités, pour ne jamais écraser une valeur saisie à la main lors
       * d'un simple ré-rendu (déplacement d'étape).
       */
      async function detect(userAction) {
        const providerId = providerSel.value;
        const modelId = model.getValue();
        hint.hidden = true;
        setReasoningEnabled(Boolean(modelId));
        if (!providerId || !modelId) {
          // Aucun modèle choisi : liste standard (comportement d'avant), aucune
          // détection à afficher — et sélecteur désactivé (voir ci-dessus).
          applyStandardReasoning(reasoningSel);
          return;
        }
        try {
          const data = await apiRequest(
            `/api/providers/${encodeURIComponent(providerId)}/models/${encodeURIComponent(modelId)}`,
          );
          const info = data && data.model ? data.model : null;
          if (!info) return;
          // Un niveau déjà enregistré (≠ défaut « off ») n'est jamais écrasé.
          const preserve =
            reasoningSel.dataset.touched === "1" || (step.reasoning && step.reasoning !== "off");
          // ⚠️ `reasoningDetected` (niveaux RÉELLEMENT lus), pas `detected` : un
          // fournisseur qui n'annonce que `context_window` ne doit pas faire
          // passer la liste standard pour une liste détectée.
          const levelsKnown =
            info.reasoningDetected === true ||
            (info.reasoningDetected === undefined && info.detected === true);
          const note = levelsKnown
            ? applyDetectedReasoning(reasoningSel, info, preserve)
            : applyStandardReasoning(reasoningSel);
          if (userAction && index === 0 && typeof opts.onCapabilities === "function") {
            opts.onCapabilities(info, providerId);
          }
          hint.textContent = note || info.note || "réflexion non exposée — liste standard.";
          hint.hidden = hint.textContent === "";
        } catch (err) {
          hint.textContent = (err && err.message) || "Niveaux de réflexion indisponibles.";
          hint.hidden = false;
        }
      }

      providerSel.addEventListener("change", () => {
        model.setProvider(providerSel.value);
        void detect(true);
      });

      const tools = stepMoveTools(index, steps.length, role, move);
      const removeBtn = h("button", {
        class: "btn btn--ghost btn--icon",
        text: "✕",
        attrs: { type: "button", "aria-label": `Retirer ${role}`, title: `Retirer ${role}` },
        on: { click: () => removeAt(index) },
      });
      removeBtn.disabled = steps.length <= 1;
      tools.wrap.append(removeBtn);
      if (steps.length < 2) {
        li.querySelector(".step-grip").hidden = true;
        tools.up.hidden = true;
        tools.down.hidden = true;
      }

      li.append(providerSel, model.root, reasoningSel, tools.wrap, hint);
      // Toujours appelé : sans modèle, `detect` se contente de mettre la liste
      // standard et de désactiver le sélecteur de réflexion (aucun réseau).
      void detect(false);
      return li;
    }

    function draw() {
      rows.replaceChildren();
      pickers.clear(); // les lignes (et leurs sélecteurs) sont reconstruites
      steps.forEach((step, index) => rows.append(makeRow(step, index)));
    }

    draw();
    attachStepReordering(rows, move);
    wrap.append(rows);

    const add = iconButton("plus", "Ajouter une étape (repli)", {
      class: "btn",
      on: {
        click: () => {
          commit();
          const last = steps[steps.length - 1];
          steps = steps.concat([
            {
              providerId: (last && last.providerId) || firstProvider,
              model: "",
              reasoning: "off",
              enabled: true,
            },
          ]);
          draw();
          const lastRow = rows.lastElementChild;
          const input = lastRow && lastRow.querySelector("input.mp-input");
          if (input) input.focus();
        },
      },
    });
    wrap.append(add);

    return {
      wrap,
      /**
       * Liste ordonnée finale (1re = principal) — lue au moment d'enregistrer.
       * Une ligne de repli sans modèle n'est jamais envoyée au serveur (il la
       * refuserait : `fallbacks[i].model: required`). La 1re ligne est toujours
       * conservée, même vide : c'est le principal, jamais supprimé en silence.
       */
      steps() {
        commit();
        return nonEmptySteps(steps);
      },
      /** Nombre de lignes de repli écartées à l'enregistrement (sans modèle). */
      ignoredEmpty() {
        commit();
        return steps.filter((step, i) => i > 0 && !step.model).length;
      },
    };
  }

  /**
   * Formulaire d'un service — trois usages :
   *   - `openServiceForm()` : création ;
   *   - `openServiceForm(service)` : édition (nom figé : le nom EST l'identifiant
   *     appelé par les clients) ;
   *   - `openServiceForm(source, { duplicate: true })` : DUPLICATION — pré-rempli
   *     avec la DÉFINITION COMPLÈTE de la source (nom suggéré `<source>-copie`,
   *     étapes, capacités, priorité, rolling…), le nom reste MODIFIABLE, et
   *     l'enregistrement crée un NOUVEAU service
   *     (`POST /api/services/:name/duplicate`).
   */
  function openServiceForm(service, opts) {
    const duplicate = !!(opts && opts.duplicate);
    const editing = !!service && !duplicate;
    const source = editing || duplicate ? service : null;
    if (state.providers.length === 0) {
      notify("Créez d'abord un fournisseur (onglet « Fournisseurs »).", "warning");
      return;
    }
    // Liste des modèles re-validée à chaque ouverture : sans cela le cache de
    // page restait figé pour toute la session (`?refresh=1` n'était jamais
    // utilisé). Le serveur garde son propre cache court de 30 s.
    invalidateModelLists();

    const form = h("form", { class: "form-grid", attrs: { id: nextId("service-form") } });
    const formId = form.id;

    const nameInput = inputText(source ? (duplicate ? suggestedCopyServiceName(source.name) : source.name) : "");
    nameInput.setAttribute("placeholder", "ex. Deepseek-Fast");
    nameInput.required = true;
    if (editing) nameInput.disabled = true;
    form.append(field("nom du service", nameInput, "Le nom appelé par les clients (unique)"));

    const descInput = h("textarea", { value: source ? source.description || "" : "", attrs: { rows: "2" } });
    form.append(field("description", descInput));

    const enabledBox = checkbox(source ? source.enabled !== false : true, "Activé");
    form.append(enabledBox.wrap);

    // Étapes d'appel : UNE liste ordonnée (1re = principal, puis replis 1, 2…).
    // Le glisser-déposer, les flèches et la renumérotation viennent de
    // public/service-steps.js (source de vérité unique, partagée avec la carte).
    form.append(formSection("Étapes d'appel"));
    form.append(
      h("p", {
        class: "field-hint muted",
        text: "La 1re étape est le principal ; les suivantes sont les replis, essayés dans cet ordre. Glissez la poignée ⠿ ou utilisez les flèches ↑/↓ (clavier, mobile).",
      }),
    );
    /**
     * Suivi de la règle de préservation (`touched` + valeurs écrites
     * AUTOMATIQUEMENT) : un champ que l'utilisateur a saisi lui-même n'est
     * JAMAIS écrasé par une détection de modèle. À l'ÉDITION d'un service
     * existant, les valeurs affichées viennent de son propre enregistrement :
     * elles sont protégées d'emblée, mais un changement de modèle principal
     * peut les rafraîchir tant qu'elles n'ont pas été retouchées (elles
     * décrivaient l'ancien modèle) — voir `releaseForModelChange`.
     */
    const prefill = createPrefillTracker({ editing: !!source });
    const touched = prefill.touched;
    const stepsEditor = buildStepsEditor(source ? serviceToSteps(source) : [], {
      onCapabilities,
      onModelChange,
    });
    form.append(stepsEditor.wrap);

    // Capacités
    form.append(formSection("Capacités"));
    const caps = h("div", { class: "form-cols" });
    const contextInput = inputNumber(source ? source.contextWindow : 128000, 1, 100000000);
    contextInput.required = true;
    caps.append(field("taille de contexte", contextInput));
    const maxOutInput = inputNumber(source ? source.maxOutputTokens : 8192, 1, 10000000);
    maxOutInput.required = true;
    caps.append(field("tokens de sortie max", maxOutInput));
    form.append(caps);

    // Vision : TRI-ÉTAT (déclaré oui / déclaré non / NON DÉCLARÉ). Une case à
    // cocher ne sait pas dire « je ne sais pas » : elle forçait l'absence en
    // `false`, qui était ensuite annoncé comme capacité niée sur `/v1/models`.
    // « non déclaré » n'annonce rien (capabilities.vision absent).
    const visionSel = buildSelect(
      [
        { value: "", label: "non déclaré (inconnu)" },
        { value: "true", label: "oui" },
        { value: "false", label: "non" },
      ],
      source && typeof source.vision === "boolean" ? String(source.vision) : "",
    );
    form.append(
      field(
        "Vision (entrée image)",
        visionSel,
        "« non déclaré » n'annonce rien à /v1/models ; « non » y annonce vision: false.",
      ),
    );

    // ⚠️ Seules les saisies d'ORIGINE UTILISATEUR posent le drapeau : une
    // écriture programmatique (pré-remplissage) ne doit jamais se protéger
    // elle-même, sinon le second passage de détection ne corrigerait plus rien.
    contextInput.addEventListener("input", () => {
      prefill.markTouched("context");
    });
    maxOutInput.addEventListener("input", () => {
      prefill.markTouched("maxOut");
    });
    visionSel.addEventListener("change", () => {
      prefill.markTouched("vision");
    });
    // Édition / duplication : les valeurs affichées sont « écrites par le
    // système » (elles viennent de l'enregistrement), donc rafraîchissables
    // tant que l'utilisateur ne les modifie pas lui-même.
    if (source) {
      prefill.seed({
        context: contextInput.value,
        maxOut: maxOutInput.value,
        vision: visionSel.value,
      });
    }

    const capStatus = h("p", { class: "model-status muted" });

    /** Retour visuel BREF sur un champ pré-rempli (jamais une animation permanente). */
    function flashControl(node) {
      if (!node || !node.classList) return;
      node.classList.remove("is-prefilled");
      void node.offsetWidth; // relance l'animation CSS
      node.classList.add("is-prefilled");
      setTimeout(() => node.classList.remove("is-prefilled"), 1200);
    }

    /**
     * Écrit les valeurs DÉTECTÉES dans les seuls champs non protégés, et
     * MÉMORISE chaque valeur écrite (`markAuto`) : c'est cette mémoire qui
     * permet, au changement de modèle suivant, de distinguer une valeur
     * automatique (rafraîchissable) d'une saisie de l'utilisateur (préservée).
     * Renvoie les noms des champs effectivement proposés (pour la ligne d'état).
     */
    function applyPrefill(info) {
      const plan = planPrefill(info, touched);
      const written = [];
      if (plan.contextWindow !== undefined) {
        const next = String(plan.contextWindow);
        if (contextInput.value !== next) {
          contextInput.value = next;
          flashControl(contextInput);
        }
        prefill.markAuto("context", contextInput.value);
        written.push("contexte");
      }
      if (plan.maxOutputTokens !== undefined) {
        const next = String(plan.maxOutputTokens);
        if (maxOutInput.value !== next) {
          maxOutInput.value = next;
          flashControl(maxOutInput);
        }
        prefill.markAuto("maxOut", maxOutInput.value);
        written.push("sortie max");
      }
      if (plan.vision !== undefined) {
        const next = plan.vision ? "true" : "false";
        if (visionSel.value !== next) flashControl(visionSel);
        visionSel.value = next;
        prefill.markAuto("vision", visionSel.value);
        written.push("vision");
      }
      return written;
    }

    /**
     * L'utilisateur change lui-même le modèle principal. La protection ne tombe
     * que sur les champs restés EXACTEMENT sur la valeur écrite automatiquement
     * (`releaseForModelChange`) : un contexte, une sortie max ou une vision
     * saisis à la main survivent donc au changement de modèle.
     */
    function onModelChange() {
      prefill.releaseForModelChange({
        context: contextInput.value,
        maxOut: maxOutInput.value,
        vision: visionSel.value,
      });
    }

    /**
     * Pré-remplit les capacités du service d'après le modèle PRINCIPAL (1re
     * étape), détecté par l'éditeur d'étapes ; aucune valeur n'est imposée.
     * `providerId` sert uniquement au libellé de la ligne d'état.
     *
     * Écart assumé : « outils » et « réflexion » sont de l'INFORMATION (badges
     * du panneau de détail + ligne d'état). Le service n'a pas de champ
     * « outils », et la réflexion se règle PAR ÉTAPE (select dédié).
     */
    function onCapabilities(info, providerId) {
      if (!info) {
        capStatus.textContent = "";
        return;
      }
      if (info.detected !== true) {
        capStatus.textContent =
          info.note || "Capacités non exposées par ce fournisseur — saisissez-les à la main.";
        return;
      }
      const written = applyPrefill(info);
      const detected = [];
      if (typeof info.contextWindow === "number") detected.push(`contexte : ${formatNumber(info.contextWindow)}`);
      if (typeof info.maxOutputTokens === "number") {
        detected.push(`sortie max : ${formatNumber(info.maxOutputTokens)}`);
      }
      if (info.capabilities) {
        // Seules les capacités RÉELLEMENT DÉCLARÉES sont annoncées : un champ
        // ABSENT veut dire « non exposé », jamais « non » (depuis que le
        // fournisseur ne force plus les drapeaux muets à `false`).
        for (const [cap, label] of [
          ["vision", "vision"],
          ["tools", "outils"],
          ["thinking", "réflexion"],
        ]) {
          if (declaresCapability(info, cap)) {
            detected.push(`${label} : ${info.capabilities[cap] ? "oui" : "non"}`);
          }
        }
      }
      const where = providerId ? providerLabel(providerId) : "le fournisseur";
      const suffix =
        written.length > 0 ? " Champs pré-remplis, corrigez si besoin." : " Champs déjà saisis conservés.";
      capStatus.textContent = `Détecté chez ${where} — ${detected.join(" · ")}.${suffix}`;
    }

    form.append(capStatus);

    // Priorité (intrinsèque au service — plus aucune réservation par classe).
    form.append(formSection("Priorité"));
    const prioritaireBox = checkbox(source ? source.prioritaire === true : false, "Prioritaire");
    form.append(prioritaireBox.wrap);
    form.append(
      h("p", {
        class: "field-hint muted",
        text: "Ses appels passent en premier quand une place se libère chez le fournisseur (le léger n'attend pas derrière le lourd).",
      }),
    );

    // Mode « rolling » : répartition de la charge entre les étapes.
    form.append(formSection("Charge"));
    const rollingBox = checkbox(source ? source.rolling === true : false, "Rolling");
    form.append(rollingBox.wrap);
    form.append(
      h("p", {
        class: "field-hint muted",
        text: "Si une étape n'a plus de place libre, on ne patiente pas : on passe à l'étape suivante. Si toutes sont pleines, l'appel attend sur le fournisseur déjà utilisé par la clé d'API (cache chaud), sinon sur le principal.",
      }),
    );

    openForm({
      modalId: "service-form",
      title: editing
        ? `Service — ${service.name}`
        : duplicate
          ? `Dupliquer « ${service.name} »`
          : "Nouveau service",
      form,
      save: async () => {
        // Liste ordonnée → forme du catalogue (une seule conversion, partagée).
        const shape = stepsToServiceShape(stepsEditor.steps());
        // Des replis laissés sans modèle sont écartés (comportement historique) :
        // on le dit explicitement plutôt que de les supprimer en silence.
        const ignored = stepsEditor.ignoredEmpty();
        if (ignored > 0) {
          notify(
            ignored === 1
              ? "Une étape de repli sans modèle a été ignorée à l'enregistrement."
              : `${ignored} étapes de repli sans modèle ont été ignorées à l'enregistrement.`,
            "warning",
          );
        }
        if (!shape.principal) throw new Error("Ajoutez au moins une étape : le principal est obligatoire.");
        if (!shape.principal.model) throw new Error("L'étape principale doit avoir un modèle.");
        const body = {
          description: descInput.value.trim(),
          principal: shape.principal,
          fallbacks: shape.fallbacks,
          contextWindow: Number(contextInput.value),
          maxOutputTokens: Number(maxOutInput.value),
          // `null` = efface la déclaration (« non déclaré », tri-état).
          vision: visionSel.value === "" ? null : visionSel.value === "true",
          prioritaire: prioritaireBox.input.checked,
          rolling: rollingBox.input.checked,
          enabled: enabledBox.input.checked,
        };
        if (duplicate) {
          // DUPLICATION : le serveur recopie la définition de la source (nom
          // libre + surcharges saisies ici). La copie est un service DISTINCT.
          const overrides = { ...body, name: nameInput.value.trim() };
          const data = await apiRequest(
            `/api/services/${encodeURIComponent(service.name)}/duplicate`,
            { method: "POST", body: overrides },
          );
          const created = data && data.service;
          state.duplicatedServiceName = created && created.name ? created.name : null;
          notify(
            created && created.name
              ? `Service dupliqué : « ${created.name} ».`
              : "Service dupliqué.",
          );
          await loadServices();
          highlightServiceCard(created && created.name);
          // La marque ne sert qu'UNE fois : le prochain rendu ne la rejoue pas.
          state.duplicatedServiceName = null;
          return;
        }
        if (editing) {
          await apiRequest(`/api/services/${encodeURIComponent(service.name)}`, { method: "PUT", body });
          // Les modèles ont peut-être changé : les anciens verdicts ne valent plus.
          clearStepTests(service.name);
          notify(`Service « ${service.name} » mis à jour.`);
        } else {
          body.name = nameInput.value.trim();
          await apiRequest("/api/services", { method: "POST", body });
          notify(`Service « ${body.name} » créé.`);
        }
        await loadServices();
      },
    });
    // formId conservé pour lisibilité (le bouton Enregistrer est associé via openForm).
    void formId;
  }

  /**
   * Duplique un service CÔTÉ SERVEUR : ouvre le formulaire PRÉ-REMPLI avec la
   * définition COMPLÈTE de la source (nom suggéré `<source>-copie`, étapes,
   * capacités, priorité, rolling). L'enregistrement crée un NOUVEAU service
   * (`POST /api/services/:name/duplicate`).
   */
  function duplicateService(service) {
    openServiceForm(service, { duplicate: true });
  }

  /**
   * RENOMMAGE d'un service — flux DÉDIÉ (jamais un champ libre dans le
   * formulaire d'édition) : un avertissement explicite, le nom actuel
   * pré-rempli et modifiable, puis la confirmation (`POST
   * /api/services/:name/rename`). Le nom d'un service est l'IDENTIFIANT que les
   * clients envoient (`model: "..."` sur `/v1/chat/completions`, `/v1/responses`,
   * `/v1/models/:id`) : après le renommage, l'ancien nom ne répond plus.
   */
  function renameService(service) {
    const form = h("form", { class: "form-grid", attrs: { id: nextId("service-rename-form") } });

    // AVERTISSEMENT — l'essentiel de la demande : dit ce qui casse, sans
    // jargon et sans dramatiser. Ton calme, sans ambiguïté.
    const warning = h("div", { class: "rename-warning", attrs: { role: "note" } });
    warning.append(
      h("p", {
        class: "rename-warning-title",
        text: "⚠ Renommer ce service change le nom que les clients utilisent",
      }),
    );
    warning.append(
      h("p", {
        text: `Les clients appellent ce service par son nom (modèle : « ${service.name} ») sur /v1/chat/completions et /v1/responses. Après le renommage, l'ancien nom ne répondra plus : il faudra le mettre à jour dans Pi-Web, Yuki et tout autre client qui l'utilise.`,
      }),
    );
    warning.append(
      h("p", {
        text: "Le reste du service ne change pas (étapes, fournisseurs, capacités, priorité). L'historique d'appels n'est pas déplacé : l'activité d'avant et d'après le renommage apparaît en deux séries distinctes dans le tableau de bord.",
      }),
    );
    form.append(warning);

    const nameInput = inputText(service.name);
    nameInput.setAttribute("placeholder", "ex. Deepseek-Fast");
    nameInput.required = true;
    form.append(
      field(
        "nouveau nom du service",
        nameInput,
        "Le nom appelé par les clients (unique ; lettres, chiffres, espace, point, souligné, tiret).",
      ),
    );

    openForm({
      modalId: "service-rename",
      title: `Renommer « ${service.name} »`,
      form,
      save: async () => {
        const wanted = nameInput.value.trim();
        if (wanted === "") throw new Error("Saisissez le nouveau nom du service.");
        if (wanted === service.name) {
          throw new Error("Le nouveau nom est identique à l'actuel : rien à changer.");
        }
        const data = await apiRequest(`/api/services/${encodeURIComponent(service.name)}/rename`, {
          method: "POST",
          body: { name: wanted },
        }).catch((err) => {
          // Refus de l'API : message FRANÇAIS clair, la modale reste ouverte et
          // RIEN ne change à l'écran (la carte garde son ancien nom).
          const status = err && err.status;
          if (status === 409) {
            throw new Error(`Ce nom est déjà utilisé par un autre service : « ${wanted} » n'est pas libre.`);
          }
          if (status === 400) {
            throw new Error(
              "Nom refusé : lettres, chiffres, espace, point, souligné ou tiret ; 63 caractères maximum ; pas de parenthèses.",
            );
          }
          if (status === 404) {
            throw new Error("Ce service n'existe plus : fermez et rechargez la liste.");
          }
          throw err;
        });
        const renamed = data && data.service;
        const nextName = renamed && renamed.name ? renamed.name : wanted;
        // Les verdicts de test de l'ANCIEN nom ne valent plus.
        clearStepTests(service.name);
        state.renamedServiceName = nextName;
        notify(`Service renommé : « ${service.name} » → « ${nextName} ».`);
        await loadServices();
        highlightServiceCard(nextName);
        // La marque ne sert qu'UNE fois : le prochain rendu ne la rejoue pas.
        state.renamedServiceName = null;
      },
    });
  }

  /** Amène la carte donnée à l'écran (copie nouvelle en bas d'une longue liste). */
  function highlightServiceCard(serviceName) {
    if (!serviceName) return;
    const list = $("services-list");
    if (!list) return;
    const target = Array.from(list.querySelectorAll("[data-service-name]")).find(
      (el) => el.getAttribute("data-service-name") === String(serviceName),
    );
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }

  async function deleteService(service) {
    const ok = await confirmAction(
      "Supprimer le service",
      `Supprimer le service « ${service.name} » ? Les clients qui l'appellent par ce nom ne seront plus servis.`,
      { danger: true, confirmText: "Supprimer" },
    );
    if (!ok) return;

    // 1) L'appel qui décide : s'il échoue, rien n'a bougé à l'écran.
    try {
      await apiRequest(`/api/services/${encodeURIComponent(service.name)}`, { method: "DELETE" });
    } catch (err) {
      handleApiError(err, "Échec de la suppression.");
      return;
    }

    // 2) SUCCÈS : l'état local et l'écran passent AVANT tout appel réseau qui
    // pourrait échouer (patron du glisser-déposer, `reorderServiceSteps`). La
    // carte disparaît donc TOUJOURS quand le serveur a supprimé le service —
    // jamais un écran qui contredit le catalogue.
    clearStepTests(service.name);
    state.services = state.services.filter((s) => s && s.name !== service.name);
    renderServices();
    notify(`Service « ${service.name} » supprimé.`);

    // 3) Réconciliation avec le serveur (source de vérité) ; une relecture
    // impossible laisse l'écran déjà correct et n'affiche pas d'erreur de
    // suppression (elle a réussi).
    await loadServices();
  }

  // ════════════════════════════════════════════════════════════════════════
  // Réglages globaux
  // ════════════════════════════════════════════════════════════════════════

  const settingState = new Map();
  const SOURCE_LABEL = { env: "env", file: "fichier", default: "défaut" };

  const GROUP_LABEL = {
    server: "Serveur",
    data: "Données",
    runtime: "Runtime",
    callsLog: "Journal d'appels",
    security: "Sécurité / accès",
  };

  function renderSettings(groups) {
    const container = $("settings-form");
    if (!container) return;
    container.replaceChildren();
    settingState.clear();

    for (const group of groups) {
      const section = h("section", { class: "settings-group" });
      section.append(h("h4", { text: GROUP_LABEL[group.id] || group.id }));
      for (const spec of group.settings) section.append(renderSettingRow(spec));
      container.append(section);
    }
  }

  function renderSettingRow(spec) {
    const row = h("div", { class: "setting-row" });

    const label = h("div", { class: "setting-label" });
    label.append(h("span", { class: "name", text: spec.name }));
    // Source de la valeur : accent pour l'environnement (verrouillé), vert pour
    // le fichier, NEUTRE pour le défaut (une absence de réglage n'est pas une
    // alerte) — le badge « redémarrage requis » reste, lui, en avertissement.
    const sourceVariant = spec.source === "env" ? "env" : spec.source === "file" ? "ok" : "";
    label.append(badge(SOURCE_LABEL[spec.source] || spec.source, sourceVariant));
    if (spec.restartRequired) label.append(badge("redémarrage requis", "warn"));
    if (!spec.editable) {
      label.append(
        h("span", {
          class: "setting-help",
          text: "Fourni par l'environnement : lecture seule, non modifiable depuis l'interface.",
        }),
      );
    }
    row.append(label);

    const control = h("div", { class: "setting-control" });

    if (spec.sensitive) {
      const configured = spec.configured === true;
      control.append(badge(configured ? "configuré" : "non configuré", configured ? "ok" : "warn"));
      const input = h("input", {
        attrs: {
          type: "password",
          autocomplete: "new-password",
          placeholder: "•••• (vide = inchangé)",
          "aria-label": `Nouvelle valeur de ${spec.name}`,
        },
      });
      if (!spec.editable) input.disabled = true;
      control.append(input);

      let cleared = false;
      const clearBtn = h("button", {
        class: "btn btn--ghost",
        text: "Effacer",
        attrs: { type: "button" },
      });
      if (!spec.editable) {
        clearBtn.disabled = true;
      } else {
        clearBtn.addEventListener("click", () => {
          cleared = !cleared;
          input.disabled = cleared;
          if (cleared) input.value = "";
          clearBtn.textContent = cleared ? "Effacer (annulé)" : "Effacer";
        });
      }
      control.append(clearBtn);

      settingState.set(spec.name, { sensitive: true, editable: spec.editable, input, getCleared: () => cleared });
      row.append(control);
      return row;
    }

    const original = spec.value !== undefined ? String(spec.value) : "";
    let input;
    if (spec.type === "boolean") {
      input = buildSelect([{ value: "true", label: "true" }, { value: "false", label: "false" }], original === "true" ? "true" : "false");
    } else if (spec.type === "number") {
      input = inputNumber(original, spec.min, spec.max);
    } else if (Array.isArray(spec.options) && spec.options.length) {
      input = buildSelect(spec.options.map((o) => ({ value: o, label: o })), original);
    } else {
      input = inputText(original);
    }
    input.setAttribute("aria-label", spec.name);
    if (!spec.editable) input.disabled = true;
    control.append(input);

    settingState.set(spec.name, { sensitive: false, editable: spec.editable, input, original });
    row.append(control);
    return row;
  }

  async function loadSettings() {
    try {
      const data = await apiRequest("/api/settings");
      state.settingsGroups = Array.isArray(data && data.groups) ? data.groups : [];
      renderSettings(state.settingsGroups);
      showDefaultPasswordBanner(state.authenticated && state.passwordIsDefault);
      await loadKeys();
    } catch (err) {
      handleApiError(err, "Impossible de charger les paramètres.");
    }
  }

  async function saveSettings() {
    const payload = {};
    for (const [name, st] of settingState) {
      if (!st.editable) continue;
      if (st.sensitive) {
        if (st.getCleared()) payload[name] = null;
        else if (st.input.value.trim() !== "") payload[name] = st.input.value;
        continue;
      }
      const value = st.input.value;
      if (value !== st.original) payload[name] = value;
    }

    if (Object.keys(payload).length === 0) {
      notify("Aucune modification à enregistrer.", "info");
      return;
    }

    try {
      const data = await apiRequest("/api/settings", { method: "POST", body: { settings: payload } });
      const updated = Array.isArray(data && data.updated) ? data.updated : [];
      notify(`Réglages enregistrés (${updated.length}).`);
      if (Array.isArray(data && data.groups)) {
        state.settingsGroups = data.groups;
        renderSettings(state.settingsGroups);
      } else {
        await loadSettings();
      }
    } catch (err) {
      handleApiError(err, "Échec de l'enregistrement des paramètres.");
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Clés d'API du serveur
  // ════════════════════════════════════════════════════════════════════════

  async function loadKeys() {
    try {
      const data = await apiRequest("/api/keys");
      state.keys = Array.isArray(data && data.keys) ? data.keys : [];
      renderKeys();
    } catch (err) {
      handleApiError(err, "Impossible de charger les clés d'API.");
    }
  }

  function renderKeys() {
    const list = $("keys-list");
    const empty = $("keys-empty");
    if (!list || !empty) return;
    const focusMemo = captureFocusKey(list);
    list.replaceChildren();
    if (state.keys.length === 0) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    for (const k of state.keys) {
      const li = h("li", { class: "list-item" });
      const main = h("div", { class: "list-main" });
      main.append(h("strong", { text: k.name || "(sans nom)" }));
      main.append(h("span", { class: "muted", text: k.keyPreview || "" }));
      const meta = h("span", { class: "muted", text: `créée le ${fmtDate(k.createdAt)}${k.lastUsedAt ? ` · vue le ${fmtDate(k.lastUsedAt)}` : ""}` });
      main.append(meta);
      li.append(main);

      const actions = h("div", { class: "list-actions" });
      actions.append(
        iconButton("trash", "Révoquer", {
          class: "btn btn--danger",
          attrs: { "data-focus-key": `key:${k.name || k.keyPreview || ""}:revoke` },
          on: { click: () => revokeKey(k) },
        }),
      );
      li.append(actions);
      list.append(li);
    }
    restoreFocusKey(list, focusMemo);
  }

  async function createKey() {
    const input = $("key-name");
    const name = input ? input.value.trim() : "";
    if (!name) {
      notify("Nommez la clé avant de la créer.", "warning");
      return;
    }
    try {
      const data = await apiRequest("/api/keys", { method: "POST", body: { name } });
      if (input) input.value = "";
      await loadKeys();
      showSecret(data, name);
    } catch (err) {
      handleApiError(err, "Échec de la création de la clé.");
    }
  }

  /** Modale « secret affiché une seule fois » (copie + avertissement). */
  function showSecret(data, name) {
    const secret = data && data.secret ? String(data.secret) : "";
    const box = h("div", { class: "secret-box" });
    const value = h("code", { class: "secret-value", text: secret });
    box.append(value);
    const copyBtn = h("button", { class: "btn btn--accent", text: "Copier la clé", attrs: { type: "button" } });
    copyBtn.addEventListener("click", async () => {
      const ok = await copyText(secret);
      notify(ok ? "Clé copiée." : "Copie impossible — sélectionnez le texte à la main.", ok ? "success" : "warning");
    });
    const btns = h("div", { class: "form-row" }, copyBtn);
    box.append(btns);
    box.append(
      h("p", {
        class: "muted",
        text: "Ce secret ne sera plus jamais affiché. Conservez-le en lieu sûr ; en cas de perte, révoquez la clé et créez-en une autre.",
      }),
    );

    if (modal && typeof modal.open === "function") {
      modal.open({
        id: "secret-modal",
        title: `Clé « ${name} » créée`,
        size: "md",
        content: box,
        closeOnOverlay: false,
        actions: [{ label: "J'ai copié la clé", type: "primary" }],
      });
    } else {
      showAlert("Clé créée", secret);
    }
  }

  async function revokeKey(k) {
    const ok = await confirmAction(
      "Révoquer la clé",
      `Révoquer « ${k.name || k.id} » ? Les appels qui l'utilisent cesseront immédiatement d'être acceptés.`,
      { danger: true, confirmText: "Révoquer" },
    );
    if (!ok) return;
    try {
      await apiRequest(`/api/keys/${encodeURIComponent(k.id)}`, { method: "DELETE" });
      notify("Clé révoquée.");
      await loadKeys();
    } catch (err) {
      handleApiError(err, "Échec de la révocation.");
    }
  }

  // ════════════════════════════════════════════════════════════════════════
  // Tableau de bord « Activité » — TEMPS RÉEL (PLEINE LARGEUR)
  //
  // ⚠️ Deux natures de données, deux canaux, deux cadences :
  //
  //   DIRECT (WebSocket `/ws/activity`)          | AGRÉGATS (GET /api/dashboard)
  //   ------------------------------------------+-------------------------------
  //   places occupées / en attente / plafond   | période choisie : appels, réussite,
  //   par fournisseur                          | replis, latence, sauts pour charge,
  //   appels en vol par clé                    | affinité, tokens, séries temporelles
  //   chaque tentative terminée (ligne)        | « Par clé » (volumétrie, tokens)
  //
  // Le direct arrive en poussée serveur (frames `snapshot` / `live` / `call`) ;
  // les agrégats, eux, ne sont JAMAIS recalculés à chaque événement : une
  // requête toutes les ~30 s (et au retour sur l'onglet). Recalculer la période
  // entière du journal à chaque token serait absurde — les GRAPHIQUES suivent
  // donc cette cadence lente, JAMAIS les frames `call`.
  //
  // Le re-rendu est local : seuls les blocs DIRECT (« En ce moment », la colonne
  // « en cours » de « Par clé », « Derniers appels ») sont repeints — les blocs
  // agrégés et les graphiques gardent leur DOM jusqu'à la requête suivante.
  // ════════════════════════════════════════════════════════════════════════

  /**
   * FENÊTRES proposées par le sélecteur de durée — SOURCE UNIQUE des libellés.
   *
   * Les clés `id` sont celles de l'API (`/api/dashboard?window=…`), les `label`
   * exactement ce que l'interface écrit à l'écran. ⚠️ AUCUN autre endroit du
   * fichier ne doit écrire « 24 h » : tout libellé de période passe par
   * `periodLabel()` (sinon les blocs divergent au premier ajout de durée).
   */
  const DASHBOARD_WINDOWS = [
    { id: "24h", label: "24 h" },
    { id: "7d", label: "7 j" },
    { id: "30d", label: "30 j" },
    { id: "90d", label: "90 j" },
  ];
  const DASHBOARD_DEFAULT_WINDOW = "24h";

  /** Fenêtre courante : elle commande l'URL de la requête ET tous les libellés. */
  let dashboardWindow = DASHBOARD_DEFAULT_WINDOW;

  /**
   * Libellé COURT de la période (fonction UNIQUE : « 24 h » → « 7 j » …).
   * Argument facultatif pour libeller une réponse dont la fenêtre est connue
   * (une requête périmée ne doit pas être étiquetée avec la fenêtre courante).
   */
  function periodLabel(windowId) {
    const wanted = windowId === undefined ? dashboardWindow : windowId;
    const found = DASHBOARD_WINDOWS.find((win) => win.id === wanted);
    return (found || DASHBOARD_WINDOWS[0]).label;
  }

  /** « 12/03/2026 » — date locale lisible (aucune heure, aucun fuseau affiché). */
  function formatDate(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("fr-FR");
  }

  /**
   * Sélecteur de durée : un VRAI groupe de boutons (`role="group"` côté HTML,
   * `<button aria-pressed>` ici — jamais des `<div>` cliquables). Construit une
   * seule fois depuis `DASHBOARD_WINDOWS`, puis SYNCHRONISÉ en place : remplacer
   * les boutons à chaque clic ferait perdre le focus clavier.
   */
  function renderPeriodSelector() {
    const host = $("activity-period");
    if (!host) return;
    host.replaceChildren(
      ...DASHBOARD_WINDOWS.map((win) =>
        h("button", {
          class: "period-btn" + (win.id === dashboardWindow ? " is-active" : ""),
          text: win.label,
          attrs: {
            type: "button",
            "data-window": win.id,
            "aria-pressed": win.id === dashboardWindow ? "true" : "false",
            title: `Agrégats sur ${win.label}`,
          },
          on: { click: () => selectDashboardWindow(win.id) },
        }),
      ),
    );
  }

  /** Reflète la fenêtre courante dans le sélecteur SANS recréer les boutons. */
  function syncPeriodSelector() {
    const host = $("activity-period");
    if (!host) return;
    for (const button of host.querySelectorAll("[data-window]")) {
      const active = button.dataset.window === dashboardWindow;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  /**
   * Change la fenêtre affichée : sélecteur, puis RECHARGEMENT des agrégats.
   * Le poll de 30 s relit `dashboardWindow` : il CONSERVE la fenêtre choisie.
   */
  function selectDashboardWindow(windowId) {
    if (!DASHBOARD_WINDOWS.some((win) => win.id === windowId)) return;
    if (windowId === dashboardWindow) return;
    dashboardWindow = windowId;
    syncPeriodSelector();
    loadDashboard({ force: true });
  }

  /** Cadence des AGRÉGATS (ms) — le DIRECT, lui, est poussé par le serveur. */
  const AGGREGATES_REFRESH_MS = 30000;

  /**
   * Nombre de lignes « Derniers appels » AFFICHÉES.
   *
   * Le serveur en envoie jusqu'à `DASHBOARD_RECENT_LIMIT` (12) : on n'en garde
   * que huit côté client — c'est la solution la moins invasive (aucune
   * constante du backend touchée) et c'est ce qui rend la carte compatible
   * avec un tiers de la hauteur de la grille. La carte pouvant défiler en
   * interne, la limite n'est pas une contrainte de lisibilité : c'est un
   * plafond de contenu.
   */
  const RECENT_LIMIT = 8;

  let dashboardTimer = null;
  let dashboardLoading = false;
  /** Numéro de la dernière requête d'agrégats LANCÉE (réponses périmées ignorées). */
  let dashboardRequest = 0;

  /** Dernière réponse `/api/dashboard` (source des agrégats affichés). */
  let lastDashboard = null;
  /** Dernier état direct reçu (providers / keys / totals) — `null` avant. */
  let liveState = null;
  /** Lignes « Derniers appels » : reprise serveur + frames `call`. */
  let recentEntries = [];
  /** Blocs repeints en place (jamais tout le tableau). */
  let dashHosts = null;

  // ── Connexion directe (WebSocket) ──
  let liveSocket = null;
  /** Tentatives de reconnexion consécutives (index du backoff). */
  let liveRetry = 0;
  let liveRetryTimer = null;
  /** Backoff progressif : on ne martèle pas un serveur qui redémarre. */
  const LIVE_BACKOFF_MS = [1000, 2000, 4000, 8000, 15000];

  /** Grand nombre lisible : 1234567 → « 1,2 M », 340000 → « 340 k ». */
  function formatCompact(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "—";
    const abs = Math.abs(num);
    if (abs >= 1e6) return `${(num / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} M`;
    if (abs >= 1e3) return `${(num / 1e3).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} k`;
    return num.toLocaleString("fr-FR");
  }

  /** Token : « — » si inconnu (jamais un 0 trompeur). */
  function formatTokens(value) {
    return value === null || value === undefined ? "—" : formatCompact(value);
  }

  /** Pourcentage à partir d'un ratio 0..1 : « 98 % », « — » si inconnu. */
  function formatPercent(ratio) {
    if (ratio === null || ratio === undefined) return "—";
    const num = Number(ratio);
    return Number.isFinite(num) ? `${Math.round(num * 100)} %` : "—";
  }

  /** Durée lisible : « 850 ms », « 1,5 s », « 2 min 05 s ». */
  function formatDuration(ms) {
    const num = Number(ms);
    if (!Number.isFinite(num) || num < 0) return "—";
    if (num < 1000) return `${Math.round(num)} ms`;
    if (num < 60000) return `${(num / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s`;
    const minutes = Math.floor(num / 60000);
    const seconds = Math.round((num % 60000) / 1000);
    return `${minutes} min ${String(seconds).padStart(2, "0")} s`;
  }

  /** Heure locale d'une entrée du journal (HH:MM:SS). */
  function formatClock(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("fr-FR", { hour12: false });
  }

  /** Élément SVG (le helper `h` ne construit que du HTML). */
  function svgEl(tag, attrs, children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    for (const child of children || []) node.append(child);
    return node;
  }

  /**
   * Micro-graphique de tendance (SVG, zéro dépendance) tracé sur une série
   * RÉELLE — les derniers appels journalisés. Jamais de courbe inventée :
   * sans deux points connus, on n'affiche qu'un trait discret (`is-empty`).
   */
  function sparkline(values) {
    const W = 100;
    const H = 28;
    const PAD = 2;
    const series = (Array.isArray(values) ? values : []).map((v) => {
      const num = Number(v);
      return Number.isFinite(num) ? num : null;
    });
    const known = series.filter((v) => v !== null);
    const svg = svgEl("svg", {
      class: "kpi-spark" + (known.length < 2 ? " is-empty" : ""),
      viewBox: `0 0 ${W} ${H}`,
      preserveAspectRatio: "none",
      "aria-hidden": "true",
      focusable: "false",
    });
    if (known.length < 2) {
      svg.append(svgEl("line", { class: "kpi-spark-line", x1: 0, y1: H - PAD, x2: W, y2: H - PAD }));
      return svg;
    }
    const max = Math.max(...known);
    const min = Math.min(...known);
    const span = max - min || 1;
    const stepX = (W - PAD * 2) / (series.length - 1);
    const points = [];
    series.forEach((value, index) => {
      if (value === null) return;
      points.push([PAD + index * stepX, H - PAD - ((value - min) / span) * (H - PAD * 2)]);
    });
    const round = (n) => Number(n.toFixed(2));
    const path = points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${round(x)} ${round(y)}`).join(" ");
    const first = points[0];
    const last = points[points.length - 1];
    const area = `${path} L${round(last[0])} ${H - PAD} L${round(first[0])} ${H - PAD} Z`;
    svg.append(svgEl("path", { class: "kpi-spark-area", d: area }));
    svg.append(svgEl("path", { class: "kpi-spark-line", d: path }));
    return svg;
  }

  /**
   * Série temporelle RÉELLE des derniers appels : le journal récent est réparti
   * en tranches égales entre la plus ancienne et la plus récente entrée.
   * `reduce(bucketRows)` renvoie la valeur d'une tranche (null = tranche vide),
   * donc un trou n'est jamais comblé par une valeur inventée.
   */
  function recentSeries(recent, reduce, buckets = 10) {
    const rows = (Array.isArray(recent) ? recent : []).filter((r) => r && typeof r === "object");
    if (rows.length === 0) return [];
    const stamp = (row) => {
      const t = new Date(String(row.ts || "")).getTime();
      return Number.isFinite(t) ? t : null;
    };
    const times = rows.map(stamp).filter((t) => t !== null);
    if (times.length === 0) return [];
    const start = Math.min(...times);
    const end = Math.max(...times);
    const span = end - start;
    const slots = Array.from({ length: buckets }, () => []);
    for (const row of rows) {
      const t = stamp(row);
      if (t === null) continue;
      const index = span <= 0 ? buckets - 1 : Math.min(buckets - 1, Math.floor(((t - start) / span) * buckets));
      slots[index].push(row);
    }
    return slots.map((bucket) => (bucket.length === 0 ? null : reduce(bucket)));
  }

  const isOk = (row) => (row.result || "") === "ok";
  const isSkipped = (row) => (row.result || "") === "skipped" || row.charge === true;

  /** Tuile compacte du bandeau KPI (une seule ligne à grand écran). */
  function dashboardStat(label, value, opts) {
    opts = opts || {};
    const tile = h("article", {
      class: "kpi" + (opts.alert ? " kpi--alert" : ""),
      attrs: opts.title ? { title: opts.title } : null,
    });
    tile.append(h("span", { class: "kpi-label", text: label }));
    tile.append(
      h("span", {
        class: "kpi-value" + (opts.valueClass ? ` ${opts.valueClass}` : ""),
        text: value,
        attrs: { title: String(value) },
      }),
    );
    return tile;
  }

  /**
   * Barre de capacité SEGMENTÉE (remplace les anciennes pastilles) : nombre de
   * segments ∝ au plafond du compte, jamais plus de 24 (un plafond de 2500 ne
   * dessine pas 2500 traits). Le chiffre exact reste écrit à côté et la barre
   * porte `role="progressbar"` avec ses bornes réelles.
   */
  function capacityBar(active, limit) {
    const max = Math.max(Number(limit) || 0, 0);
    const used = Math.max(Number(active) || 0, 0);
    const total = Math.max(1, Math.min(max > 0 ? max : used || 1, 24));
    let filled = max > 0 ? Math.round((used / max) * total) : used > 0 ? total : 0;
    if (used > 0 && filled === 0) filled = 1;
    if (max > 0 && used >= max) filled = total;
    const bar = h("div", {
      class: "cap-bar",
      attrs: {
        role: "progressbar",
        "aria-valuemin": "0",
        "aria-valuemax": String(max > 0 ? max : total),
        "aria-valuenow": String(max > 0 ? Math.min(used, max) : used),
        "aria-label": max > 0 ? `${used} place(s) sur ${max}` : `${used} place(s) occupée(s)`,
      },
    });
    for (let i = 0; i < total; i++) {
      bar.append(h("span", { class: "cap-seg" + (i < filled ? " is-on" : ""), attrs: { "aria-hidden": "true" } }));
    }
    return bar;
  }

  const LIVE_STATE_LABEL = { free: "libre", busy: "occupé", saturated: "saturé" };

  /** Bloc — « En ce moment » : une ligne dense par fournisseur. */
  function renderLiveBlock(live) {
    const block = h("section", { class: "dash-block card live-card" });
    const providers = (live && live.providers) || [];
    const active = Number(live && live.active) || 0;
    const queued = Number(live && live.queued) || 0;

    const head = h("div", { class: "card-h" });
    head.append(h("h3", { class: "dash-title", text: "En ce moment" }));
    head.append(h("span", { class: "card-h-meta", text: `${active} actif(s) · ${queued} en attente` }));
    block.append(head);

    const body = h("div", { class: "dash-body" });
    const list = h("div", { class: "cap-list" });
    if (providers.length === 0) {
      list.append(h("p", { class: "muted", text: "Aucun fournisseur configuré." }));
    }
    for (const p of providers) {
      const state = p.state || "free";
      const used = Number(p.active) || 0;
      const limit = Number(p.limit) || 0;
      const waiting = Number(p.queued) || 0;
      const row = h("div", { class: "cap-row", attrs: { "data-state": state } });
      row.dataset.provider = p.id;
      row.append(h("span", { class: "cap-name", text: p.label || p.id, attrs: { title: p.label || p.id } }));
      row.append(capacityBar(used, limit));
      row.append(h("span", { class: "cap-count", text: limit > 0 ? `${used}/${limit}` : `${used}` }));
      row.append(
        h("span", {
          class: "cap-note" + (waiting > 0 ? " cap-note--busy" : ""),
          text: waiting > 0 ? `${waiting} en attente` : "file vide",
        }),
      );
      list.append(row);
    }
    body.append(list);
    block.append(body);
    block.append(
      h("p", {
        class: "dash-foot",
        text: `actifs · attente · ${active} appel(s) en cours · ${queued} en attente au total`,
      }),
    );
    return block;
  }

  /** Huit KPI en bandeau : agrégats de la période, tokens et concurrence directe. */
  function renderSummaryBlock(activity, tokens, live) {
    activity = activity || {};
    const grid = h("section", { class: "kpi-grid", attrs: { "aria-label": "Indicateurs synthétiques" } });
    const fallbacks = Number(activity.fallbacks) || 0;
    const loadFallbacks = Number(activity.loadFallbacks) || 0;
    const latency = activity.latency || {};
    const active = Number(live && live.active) || 0;
    const queued = Number(live && live.queued) || 0;

    grid.append(dashboardStat(`Appels · ${periodLabel()}`, formatCompact(activity.calls)));
    grid.append(dashboardStat("Réussite", formatPercent(activity.successRate), { valueClass: "good" }));
    grid.append(dashboardStat("Replis", formatCompact(activity.fallbacks), { alert: fallbacks > 0, valueClass: "accent-text" }));
    grid.append(dashboardStat("Sautés charge", formatCompact(activity.loadFallbacks), { alert: loadFallbacks > 0 }));
    grid.append(
      dashboardStat("Affinité cache", formatCompact(activity.affinityHits), {
        title: "Tentatives servies par le fournisseur repris pour cette clé",
      }),
    );
    grid.append(
      dashboardStat(
        "Latence moy. / max",
        `${formatDuration(latency.avgMs)} / ${formatDuration(latency.maxMs)}`,
      ),
    );
    grid.append(dashboardStat(`Tokens · ${periodLabel()}`, formatTokens(totalTokenCount(tokens && tokens.total))));
    grid.append(
      dashboardStat("En cours / attente", `${active} / ${queued}`, { valueClass: "kpi-live-value" }),
    );
    return grid;
  }

  /** Statistique compacte de la carte de période (distincte des tuiles KPI). */
  function activityStat(label, value, valueClass) {
    const row = h("div", { class: "stat" });
    row.append(h("span", { text: label }));
    row.append(h("strong", { class: valueClass || "", text: value }));
    return row;
  }

  /** Total dérivé des seules parts CONNUES (`null` si aucune n'est exposée). */
  function totalTokenCount(totals) {
    const values = [totals && totals.prompt, totals && totals.completion, totals && totals.reasoning]
      .filter((value) => value !== null && value !== undefined && Number.isFinite(Number(value)))
      .map(Number);
    return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) : null;
  }

  /** Ligne du tableau de tokens ; le libellé de groupe précède sa première ligne. */
  function tokenRow(name, totals, opts) {
    opts = opts || {};
    const tr = h("tr", { class: "token-row" + (opts.group ? " group-start" : "") });
    const label = h("th", { attrs: { scope: "row" } });
    if (opts.group) {
      label.append(h("span", { class: "token-group-label", text: opts.group }));
      label.append(h("br"));
    }
    label.append(document.createTextNode(name));
    tr.append(label);
    tr.append(h("td", { text: formatTokens(totalTokenCount(totals)) }));
    tr.append(h("td", { text: formatTokens(totals.prompt) }));
    tr.append(h("td", { text: formatTokens(totals.completion) }));
    tr.append(h("td", { text: formatTokens(totals.reasoning) }));
    return tr;
  }

  /** Total et répartition entrée / sortie / réflexion, sans valeur inventée. */
  function tokensSplit(total) {
    const wrap = h("div", { class: "token-summary" });
    const totalLine = h("div", { class: "token-total" });
    totalLine.append(h("strong", { text: formatTokens(totalTokenCount(total)) }));
    totalLine.append(h("span", { text: "tokens au total" }));
    wrap.append(totalLine);

    const split = h("div", { class: "token-split" });
    for (const part of [
      ["Entrée", total.prompt],
      ["Sortie", total.completion],
      ["Réflexion", total.reasoning],
    ]) {
      const cell = h("div");
      cell.append(h("span", { text: part[0] }));
      cell.append(h("b", { text: formatTokens(part[1]) }));
      split.append(cell);
    }
    wrap.append(split);
    return wrap;
  }

  /** Bloc Tokens : total, répartition, services et fournisseurs. */
  function renderTokensBlock(tokens) {
    tokens = tokens || {};
    const block = h("section", { class: "dash-block card tokens-card" });

    const head = h("div", { class: "card-h" });
    head.append(h("h3", { class: "dash-title", text: `Tokens · ${periodLabel()}` }));
    head.append(h("span", { class: "card-h-meta", text: "entrée / sortie / réflexion" }));
    block.append(head);

    const body = h("div", { class: "dash-body" });
    const totals = tokens.total || { prompt: null, completion: null, reasoning: null };
    body.append(tokensSplit(totals));

    const table = h("table", { class: "token-table", attrs: { "aria-label": `Tokens sur ${periodLabel()}` } });
    const headRow = h("tr");
    for (const label of ["Service / fournisseur", "Total", "Entrée", "Sortie", "Réfl."]) {
      headRow.append(h("th", { text: label }));
    }
    const thead = h("thead");
    thead.append(headRow);
    table.append(thead);

    const tbody = h("tbody");
    const services = Object.entries(tokens.byService || {});
    services.forEach(([name, values], index) => {
      tbody.append(tokenRow(name, values, { group: index === 0 ? "Services" : "" }));
    });
    const providers = Object.entries(tokens.byProvider || {});
    providers.forEach(([name, values], index) => {
      tbody.append(tokenRow(name, values, { group: index === 0 ? "Fournisseurs" : "" }));
    });
    table.append(tbody);
    if (services.length === 0 && providers.length === 0) {
      body.append(h("p", { class: "dash-note muted", text: "Aucune consommation rapportée sur la période." }));
    } else {
      body.append(h("div", { class: "table-wrap" }, table));
    }
    block.append(body);
    return block;
  }

  /** Carte centrale : synthèse de la période puis lignes compactes par NOM de clé. */
  function renderKeyBlock(byKey, activity) {
    const block = h("section", { class: "dash-block card activity-key-card" });
    const rows = Array.isArray(byKey) ? byKey : [];
    activity = activity || {};
    const latency = activity.latency || {};

    const headCard = h("div", { class: "card-h" });
    headCard.append(h("h3", { class: "dash-title", text: periodLabel() }));
    headCard.append(
      h("span", {
        class: "card-h-meta",
        text: `${formatCompact(activity.succeeded)} réussis / ${formatCompact(activity.calls)}`,
      }),
    );
    block.append(headCard);

    const stats = h("div", { class: "stats-grid" });
    stats.append(activityStat("Appels", formatCompact(activity.calls)));
    stats.append(activityStat("Réussite", formatPercent(activity.successRate), "good"));
    stats.append(activityStat("Replis", formatCompact(activity.fallbacks), "accent-text"));
    stats.append(activityStat("Sautés charge", formatCompact(activity.loadFallbacks), "warn-text"));
    stats.append(activityStat("Affinité cache", formatCompact(activity.affinityHits)));
    stats.append(
      activityStat(
        "Latence moy. / max",
        `${formatDuration(latency.avgMs)} / ${formatDuration(latency.maxMs)}`,
      ),
    );
    block.append(stats);

    const subhead = h("div", { class: "subhead" });
    subhead.append(h("span", { text: "Par clé d’API" }));
    subhead.append(h("span", { text: "E / S / R" }));
    block.append(subhead);

    if (rows.length === 0) {
      block.append(h("div", { class: "dash-body" }, h("p", { class: "muted", text: "Aucune clé d'API utilisée sur la période." })));
      return block;
    }

    const table = h("table", { class: "token-table key-table" });
    const tbody = h("tbody");
    for (const row of rows) {
      const tr = h("tr", { class: "key-row" });
      // Identifiant stable : seule la cellule « en cours » est repeinte ensuite.
      tr.dataset.key = row.key || "inconnu";
      const inFlight = Number(row.inFlight) || 0;
      const fallbacks = Number(row.fallbacks) || 0;
      const keyLatency = row.latency || {};
      const tokens = row.tokens || {};

      const name = h("th", { attrs: { scope: "row", title: row.key || "inconnu" } });
      name.append(h("span", { class: "key-name", text: row.key || "inconnu" }));
      name.append(
        h("span", {
          class: "key-sub",
          text: `${formatCompact(fallbacks)} repli(s) · ${formatDuration(keyLatency.avgMs)} · E/S/R ${formatTokens(
            tokens.prompt,
          )} / ${formatTokens(tokens.completion)} / ${formatTokens(tokens.reasoning)}`,
        }),
      );
      tr.append(name);
      tr.append(
        h("td", {
          class: inFlight > 0 ? "key-inflight key-inflight--on" : "key-inflight",
          text: `${inFlight} en cours`,
        }),
      );
      tr.append(h("td", { class: "key-calls", text: `${formatCompact(row.calls)} appels` }));
      tr.append(h("td", { class: "key-rate", text: formatPercent(row.successRate) }));
      tbody.append(tr);
    }
    table.append(tbody);
    block.append(h("div", { class: "key-list" }, table));
    return block;
  }

  /**
   * Motifs d'abandon en français COURT (ils vivent dans une pilule). La liste
   * fait foi côté serveur (`CALL_REASONS`, src/llm/calls-log.ts) : une valeur
   * absente d'ici retombe sur la valeur BRUTE — jamais un libellé inventé.
   * Un test de couverture échoue si une nouvelle valeur apparaît sans libellé.
   */
  const REASON_LABELS = {
    quota: "quota épuisé",
    rate_limit: "débit",
    overloaded: "surchargé",
    auth_error: "clé refusée",
    network_error: "réseau",
    upstream_error: "amont",
    saturated: "pas de place",
    step_disabled: "étape désactivée",
    watchdog: "watchdog 30 min",
    client_disconnect: "client parti",
  };

  /** Libellé d'un motif d'abandon (`""` si absent, valeur brute si inconnue). */
  function reasonLabel(reason) {
    if (reason === null || reason === undefined || reason === "") return "";
    const key = String(reason);
    return REASON_LABELS[key] || key;
  }

  /** Valeur non nulle d'un champ compteur, ou `—` (jamais un 0 trompeur). */
  function countOrDash(value) {
    if (value === null || value === undefined || value === "") return "—";
    return Number.isFinite(Number(value)) ? String(Number(value)) : "—";
  }

  /**
   * Infobulle du motif : de quoi CORRÉLER au journal (`callId`, tentative) et de
   * quoi COMPRENDRE. Le motif seul ne suffit pas — il vaut presque toujours
   * « client parti » (l'utilisateur a fermé l'onglet). Le volume de contexte est
   * le symptôme le plus parlant : seule la décomposition entrée / sortie /
   * réflexion dit s'il s'agit de contexte réel ou d'une comptabilité amont.
   * « — » quand le fournisseur n'expose pas la valeur.
   */
  function reasonTitle(entry) {
    const tokens = entry.tokens || {};
    return [
      `Motif : ${reasonLabel(entry.reason)}`,
      `appel ${entry.callId || "—"} · tentative ${countOrDash(entry.attempt)}`,
      `tokens — entrée ${formatTokens(tokens.promptTokens)} · sortie ${formatTokens(
        tokens.completionTokens,
      )} · réflexion ${formatTokens(tokens.reasoningTokens)}`,
    ].join("\n");
  }

  function resultBadge(entry) {
    const result = entry.result || "error";
    const labels = { ok: "OK", error: "erreur", aborted: "interrompu", skipped: "ignoré" };
    const variant = result === "ok" ? "ok" : result === "error" ? "danger" : "warn";
    let text = labels[result] || result;
    // Le code HTTP d'un échec était INVISIBLE : « erreur 429 » dit tout de suite
    // débit, clé refusée ou panne amont — sans ouvrir le journal.
    if (result === "error") {
      const status = Number(entry.status);
      if (Number.isFinite(status) && status > 0) text += ` ${Math.trunc(status)}`;
    }
    return badge(text, variant);
  }

  /** Total de tokens d'une ligne du journal (`—` si le fournisseur ne l'expose pas). */
  function recentTokens(entry) {
    const tokens = entry.tokens || {};
    if (Number.isFinite(Number(tokens.totalTokens))) return formatCompact(tokens.totalTokens);
    const parts = [tokens.promptTokens, tokens.completionTokens, tokens.reasoningTokens]
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v > 0);
    return parts.length === 0 ? "—" : formatCompact(parts.reduce((a, b) => a + b, 0));
  }

  /** Une ligne du tableau « Derniers appels » (état en PILULE, aucune clé, aucun prompt). */
  function recentRow(entry) {
    const tr = h("tr");
    tr.append(h("td", { class: "calls-time", text: formatClock(entry.ts) }));

    // Le MOTIF reste DANS la cellule d'état : aucune colonne ajoutée, donc
    // l'alignement du tableau est préservé tel quel (et sur mobile les colonnes
    // service/modèle sont déjà masquées).
    const state = h("td", { class: "calls-state" });
    state.append(resultBadge(entry));
    if (entry.isFallback) state.append(h("span", { class: "badge badge--danger repli-badge", text: "REPLI" }));
    // Rien pour un succès : jamais de pilule vide.
    if (reasonLabel(entry.reason)) {
      state.append(
        h("span", {
          class: "badge badge--reason reason-badge",
          text: reasonLabel(entry.reason),
          attrs: { title: reasonTitle(entry) },
        }),
      );
    }
    tr.append(state);

    tr.append(h("td", { class: "calls-service", text: entry.service || "?", attrs: { title: entry.service || "?" } }));

    const model = entry.model || "—";
    const modelCell = h("td", { class: "calls-model" });
    modelCell.append(h("span", { class: "ellipsis", text: model, attrs: { title: model } }));
    tr.append(modelCell);

    tr.append(h("td", { class: "calls-duration", text: formatDuration(entry.durationMs) }));
    tr.append(h("td", { class: "calls-tokens", text: recentTokens(entry) }));
    return tr;
  }

  /** Bloc — « Derniers appels » : tableau dense, borné à RECENT_LIMIT. */
  function renderRecentBlock(recent) {
    const block = h("section", { class: "dash-block card calls-card" });
    const rows = (Array.isArray(recent) ? recent : []).slice(0, RECENT_LIMIT);

    const headCard = h("div", { class: "card-h" });
    headCard.append(h("h3", { class: "dash-title", text: "Derniers appels" }));
    headCard.append(
      h("span", {
        class: "card-h-meta",
        text: rows.length === 0 ? "—" : `${rows.length} plus récent(s) · heure locale`,
      }),
    );
    block.append(headCard);

    if (rows.length === 0) {
      block.append(h("div", { class: "dash-body" }, h("p", { class: "muted", text: "Aucun appel journalisé." })));
      return block;
    }

    const table = h("table", { class: "calls-table" });
    const head = h("tr");
    // Chaque en-tête porte la MÊME classe que sa cellule : le masquage mobile
    // (`@media (max-width: 560px)` sur `.calls-service`/`.calls-model`) retire
    // donc aussi le titre de colonne — sinon les valeurs glissaient sous les
    // mauvais libellés.
    for (const [label, cls, title] of [
      ["heure", "calls-time", "heure de la tentative"],
      ["état", "calls-state", "verdict de la tentative — motif d'abandon en infobulle"],
      ["service", "calls-service", "nom du service appelé"],
      ["modèle", "calls-model", "modèle réellement appelé"],
      ["durée", "calls-duration", "durée de la tentative"],
      ["tokens", "calls-tokens", "tokens consommés (— = non exposé)"],
    ]) {
      head.append(h("th", { class: cls, text: label, attrs: { title } }));
    }
    const thead = h("thead");
    thead.append(head);
    table.append(thead);

    const tbody = h("tbody");
    for (const entry of rows) tbody.append(recentRow(entry));
    table.append(tbody);

    block.append(h("div", { class: "dash-body" }, h("div", { class: "table-wrap" }, table)));
    block.append(
      h("p", {
        class: "dash-foot",
        text: "Les motifs distinguent repli, interruption, départ du client et erreur fournisseur.",
      }),
    );
    return block;
  }

  // ── Direct : mise à jour EN PLACE des blocs concernés ──────────────────

  /**
   * Forme d'affichage du direct : le payload WebSocket est compact
   * (`{id, active, queued, max}`) ; les libellés et le plafond effectif sont
   * repris du dernier `/api/dashboard` pour éviter tout doublon de calcul.
   */
  function liveView() {
    if (!liveState) return lastDashboard ? lastDashboard.live : null;
    const known = new Map(
      (((lastDashboard && lastDashboard.live && lastDashboard.live.providers) || [])).map((p) => [p.id, p]),
    );
    const totals = liveState.totals || { active: 0, queued: 0 };
    return {
      active: Number(totals.active) || 0,
      queued: Number(totals.queued) || 0,
      providers: (liveState.providers || []).map((p) => {
        const ref = known.get(p.id) || null;
        const limit = Number(p.max) || Number(ref && ref.limit) || 0;
        const active = Number(p.active) || 0;
        return {
          id: p.id,
          label: (ref && ref.label) || p.id,
          limit,
          active,
          queued: Number(p.queued) || 0,
          state: active <= 0 ? "free" : limit > 0 && active >= limit ? "saturated" : "busy",
        };
      }),
    };
  }

  /**
   * Lignes « Par clé » : les AGRÉGATS (volumétrie, tokens) viennent de la
   * dernière requête ; SEULE la colonne « en cours » est remplacée par le
   * direct. Sans direct (onglet hors ligne), on garde la valeur du serveur.
   */
  function keysWithLive(byKey) {
    const rows = Array.isArray(byKey) ? byKey : [];
    if (!liveState) return rows;
    const inFlight = new Map((liveState.keys || []).map((k) => [k.key, Number(k.inFlight) || 0]));
    const out = rows.map((row) => ({ ...row, inFlight: inFlight.has(row.key) ? inFlight.get(row.key) : 0 }));
    // Une clé peut avoir un appel en vol sans agrégat encore calculé.
    for (const [key, count] of inFlight) {
      if (count <= 0 || out.some((row) => row.key === key)) continue;
      out.push({
        key,
        inFlight: count,
        calls: 0,
        attempts: 0,
        successRate: null,
        fallbacks: 0,
        latency: { avgMs: null, maxMs: null, samples: 0 },
        tokens: { calls: 0, prompt: null, completion: null, reasoning: null },
      });
    }
    return out;
  }

  /** Repeint les seules valeurs directes ; repli complet si la forme change. */
  function paintLiveBlock(full) {
    if (!dashHosts || !dashHosts.live) return;
    const view = liveView();
    if (!view) return;
    const providers = Array.isArray(view.providers) ? view.providers : [];
    const list = full ? null : dashHosts.live.querySelector(".cap-list");
    const domRows = list ? Array.from(list.querySelectorAll(".cap-row")) : [];
    const wanted = providers.map((provider) => provider.id);
    const sameShape =
      domRows.length === wanted.length &&
      domRows.every((row, index) => (row.dataset.provider || "") === wanted[index]);
    if (!list || !sameShape) {
      dashHosts.live.replaceChildren(...Array.from(renderLiveBlock(view).childNodes));
    } else {
      providers.forEach((provider, index) => {
        const row = domRows[index];
        const active = Number(provider.active) || 0;
        const limit = Number(provider.limit) || 0;
        const queued = Number(provider.queued) || 0;
        row.dataset.state = provider.state || "free";
        const count = row.querySelector(".cap-count");
        if (count) count.textContent = limit > 0 ? `${active}/${limit}` : String(active);
        const note = row.querySelector(".cap-note");
        if (note) {
          note.textContent = queued > 0 ? `${queued} en attente` : "file vide";
          note.className = "cap-note" + (queued > 0 ? " cap-note--busy" : "");
        }
        const bar = row.querySelector(".cap-bar");
        if (bar) bar.replaceWith(capacityBar(active, limit));
      });
      const meta = dashHosts.live.querySelector(".card-h-meta");
      if (meta) meta.textContent = `${view.active} actif(s) · ${view.queued} en attente`;
      const foot = dashHosts.live.querySelector(".dash-foot");
      if (foot) {
        foot.textContent = `actifs · attente · ${view.active} appel(s) en cours · ${view.queued} en attente au total`;
      }
    }
    const kpi = dashHosts.summary && dashHosts.summary.querySelector(".kpi-live-value");
    if (kpi) {
      kpi.textContent = `${view.active} / ${view.queued}`;
      kpi.setAttribute("title", kpi.textContent);
    }
  }

  /**
   * « Par clé » : sur une frame `live` (jusqu'à ~3 fois par seconde), SEULE la
   * cellule « en cours » est réécrite. Le rendu COMPLET n'a lieu que pour le
   * snapshot initial (reconnexion) ou si la composition du tableau a changé —
   * un `replaceChildren` global à chaque frame détruisait la sélection, le
   * focus et le défilement.
   */
  function paintKeyBlock(full) {
    if (!dashHosts || !dashHosts.key || !lastDashboard) return;
    const rows = keysWithLive(lastDashboard.byKey);
    const tbody = full ? null : dashHosts.key.querySelector("tbody");
    const domRows = tbody ? Array.from(tbody.querySelectorAll("tr.key-row")) : [];
    const wanted = rows.map((row) => row.key || "inconnu");
    const sameShape =
      domRows.length === wanted.length &&
      domRows.every((tr, i) => (tr.dataset.key || "") === wanted[i]);
    if (!tbody || !sameShape) {
      dashHosts.key.replaceChildren(...Array.from(renderKeyBlock(rows, lastDashboard.activity).childNodes));
      return;
    }
    rows.forEach((row, i) => {
      const cell = domRows[i].querySelector("td.key-inflight");
      if (!cell) return;
      const inFlight = Number(row.inFlight) || 0;
      cell.textContent = `${inFlight} en cours`;
      cell.className = inFlight > 0 ? "key-inflight key-inflight--on" : "key-inflight";
    });
  }

  /**
   * « Derniers appels » : une frame `call` PRÉPEND la nouvelle ligne et retire
   * la dernière (au-delà de RECENT_LIMIT), au lieu de reconstruire tout le
   * tableau à chaque appel. Rendu complet seulement pour le snapshot.
   */
  function paintRecent(full) {
    if (!dashHosts || !dashHosts.recent) return;
    const tbody = full ? null : dashHosts.recent.querySelector("tbody");
    const entry = recentEntries[0];
    if (!tbody || !entry) {
      dashHosts.recent.replaceChildren(...Array.from(renderRecentBlock(recentEntries).childNodes));
      return;
    }
    tbody.prepend(recentRow(entry));
    while (tbody.children.length > RECENT_LIMIT) tbody.removeChild(tbody.lastElementChild);
    const meta = dashHosts.recent.querySelector(".card-h-meta");
    if (meta) meta.textContent = `${recentEntries.length} plus récent(s) · heure locale`;
    // Le tableau vient d'être modifié : la coupure des lignes se recale sur la
    // place réelle de la carte (une ligne de plus peut entrer).
    scheduleFit();
  }

  /** Applique une frame du direct (`snapshot`, `live` ou `call`). */
  function applyLiveFrame(frame) {
    if (!frame || typeof frame !== "object") return;
    if (frame.type === "call") {
      const entry = frame.call;
      if (!entry || typeof entry !== "object") return;
      recentEntries.unshift(entry);
      if (recentEntries.length > RECENT_LIMIT) recentEntries.length = RECENT_LIMIT;
      // ⚠️ Une frame `call` n'alimente QUE « Derniers appels » (et, via `live`,
      // la colonne « en cours »). Les AGRÉGATS et les GRAPHIQUES ne sont jamais
      // recalculés par événement : ils suivent la requête de 30 s, quelle que
      // soit la fenêtre affichée.
      paintRecent(false);
      return;
    }
    if (frame.type !== "snapshot" && frame.type !== "live") return;
    const isSnapshot = frame.type === "snapshot";
    liveState = {
      providers: Array.isArray(frame.providers) ? frame.providers : [],
      keys: Array.isArray(frame.keys) ? frame.keys : [],
      totals: frame.totals || { active: 0, queued: 0 },
    };
    paintLiveBlock(isSnapshot);
    // Snapshot (connexion / reconnexion) = rendu COMPLET ; `live` = en place.
    paintKeyBlock(isSnapshot);
    if (isSnapshot) paintRecent(true);
  }

  // ── Rangée des quatre graphiques (brique `HolafCharts`) ─────────────────

  /**
   * Blocs de la rangée 1 `.dash-row--trends` + poignées des graphiques.
   * Construite UNE fois, mise à jour ENSUITE en place.
   */
  let chartsRow = null;

  /**
   * Valeur transmise TELLE QUELLE à la brique : un nombre fini reste un nombre
   * (zéro compris), tout le reste devient `null` (= TROU, rien n'est dessiné).
   * ⚠️ Jamais `|| 0` : ce serait réintroduire le zéro mensonger supprimé côté
   * serveur (un créneau sans données n'est pas un créneau à zéro).
   */
  function seriesValue(raw) {
    return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
  }

  /**
   * Options COMMUNES aux quatre graphiques (holaf-charts) :
   *
   *   – `fontSizePx: 11` : la brique convertit ses polices en PIXELS RÉELS
   *     (mesure du conteneur, `ResizeObserver` interne). Sans elle, un
   *     libellé d'axe était rendu à ~6 px dans une carte de ~600 px.
   *   – `legend: true` : légende HTML de la brique DANS le conteneur, sous le
   *     `<svg>` (une entrée par série, pastille à la couleur réellement
   *     peinte) — remplace la légende que l'hôte composait à la main.
   *   – `tooltip: true` : infobulle au survol ET au clavier (`Tab` puis
   *     flèches, `Échap` ferme), en HTML dans le conteneur, hors du `<svg>`.
   */
  const chartOptions = { fontSizePx: 11, legend: true, tooltip: true };

  // ── Graphique « Latence » : DEUX vues de la même série, commutables ──────
  //
  //   – `bars`   (variante C, DÉFAUT) : barres groupées par heure (moyenne et
  //     maximum côte à côte), échelle linéaire PLAFONNÉE — la plus lisible
  //     quand les heures actives sont éparses (une heure sans appel n'a AUCUNE
  //     barre, elle ne trace pas de faux zéro) ;
  //   – `points` (variante B) : courbes à points et DEUX axes (moyenne à
  //     gauche, maximum à droite, chaque axe de la couleur de sa série).
  //
  // Le choix est mémorisé (`localStorage["switchy.latency.chartMode"]`) pour
  // survivre au rechargement. Hors ligne de commande : la donnée reste `null`
  // pour une heure sans appel, dans les DEUX vues (jamais transformée en 0).
  const LATENCY_MODE_KEY = "switchy.latency.chartMode";
  const LATENCY_MODES = {
    bars: {
      short: "Barres",
      aria: "Vue : barres par heure — cliquer pour afficher les points et deux axes",
    },
    points: {
      short: "Points",
      aria: "Vue : points et deux axes — cliquer pour afficher les barres par heure",
    },
  };

  /**
   * Paliers lisibles du plafond de l'échelle de latence (ms) : 6 s, 12 s, 30 s,
   * 60 s. Leur division par `ticks: 6` donne des graduations rondes
   * (1 s, 2 s, 5 s, 10 s).
   */
  const LATENCY_CAPS = [6000, 12000, 30000, 60000];
  const LATENCY_TICKS = 6;

  /**
   * Vue courante du graphique « Latence » : « bars » (variante C, défaut) ou
   * « points » (variante B). Toute erreur de stockage (mode privé, quota)
   * retombe sur le défaut — le graphique reste utilisable.
   */
  function latencyMode() {
    try {
      return window.localStorage.getItem(LATENCY_MODE_KEY) === "points" ? "points" : "bars";
    } catch {
      return "bars";
    }
  }

  /** Persiste la vue choisie (toute erreur est non bloquante). */
  function saveLatencyMode(mode) {
    try {
      window.localStorage.setItem(LATENCY_MODE_KEY, mode === "points" ? "points" : "bars");
    } catch {
      /* Optionnel : la vue reste appliquée jusqu'au rechargement. */
    }
  }

  /**
   * Plafond d'échelle de la vue « barres par heure » : premier palier lisible
   * (6 / 12 / 30 / 60 s) AU-DESSUS du plus grand maximum observé, saturé à
   * 60 s. Conséquence : un appel de 400 s n'écrase plus l'axe — sa barre est
   * coupée (dents de scie) et sa valeur réelle affichée ; et quand toutes les
   * mesures tiennent sous 6 s, l'axe se resserre au lieu de rester vide.
   */
  function latencyCap(series) {
    let max = 0;
    for (const entry of series) {
      for (const value of entry.values) {
        if (typeof value === "number" && Number.isFinite(value) && value > max) max = value;
      }
    }
    for (const cap of LATENCY_CAPS) if (max <= cap) return cap;
    return LATENCY_CAPS[LATENCY_CAPS.length - 1];
  }

  /** Étiquettes d'une série du backend (jamais `undefined`). */
  function seriesLabels(part) {
    return part && Array.isArray(part.labels) ? part.labels : [];
  }

  /** Seaux d'une série du backend (jamais `undefined`). */
  function seriesBuckets(part) {
    return part && Array.isArray(part.buckets) ? part.buckets : [];
  }

  /**
   * Un bloc de la rangée : en-tête (titre + période), corps avec le conteneur
   * du `<svg>` ET son état vide écrit.
   *
   * ⚠️ Aucune légende n'est composée ici : la brique en fournit une depuis
   * 0.2.0 (`legend: true`) qu'elle rend en HTML DANS le conteneur, sous le
   * `<svg>` — c'est elle qui porte les noms et les pastilles aux couleurs
   * exactement peintes.
   */
  function chartBlock(title, extra) {
    const block = h("section", { class: "dash-block card chart-card" });
    const head = h("div", { class: "card-h" });
    const titleEl = h("h3", { class: "dash-title" });
    head.append(titleEl);
    // Élément d'en-tête OPTIONNEL (bouton de bascule de vue, carte « Latence »).
    if (extra) head.append(extra);
    block.append(head);

    const body = h("div", { class: "dash-body chart-body" });
    const host = h("div", { class: "chart-host" });
    const empty = h("p", { class: "dash-note muted chart-empty" });
    empty.hidden = true;
    body.append(host);
    body.append(empty);
    block.append(body);
    return { block, titleEl, host, empty, handle: null, title };
  }

  /**
   * Diagnostic d'une série : `null` partout = AUCUNE DONNÉE ; des zéros
   * explicites = activité nulle. Les deux méritent un état vide ÉCRIT — jamais
   * un cadre blanc muet, jamais un zéro dessiné là où la donnée manque.
   *
   * @returns `null` si la série est représentable, sinon le texte à afficher.
   */
  function seriesState(series) {
    let numbers = 0;
    let nonZero = false;
    for (const entry of series) {
      for (const value of entry.values) {
        if (value === null || value === undefined) continue;
        numbers += 1;
        if (value !== 0) {
          nonZero = true;
          break;
        }
      }
      if (nonZero) break;
    }
    if (nonZero) return null;
    return numbers > 0 ? "Rien à représenter sur cette période." : "Aucune donnée sur cette période.";
  }

  /**
   * Met à jour un bloc de graphique : titre + période, état vide puis données.
   * `handle.update()` re-rend le MÊME `<svg>` (aucun clignotement).
   *
   * @param block  bloc rendu par `chartBlock()`
   * @param type   `barsStacked` | `stackedArea` | `lines` | `hbars`
   * @param series séries du bloc (`[{name, tone, values}]`) : elles décident de
   *               l'état vide, de la légende et de l'infobulle de la brique
   * @param spec   options passées à la brique (labels / series / values…)
   */
  function paintChart(block, type, series, spec, baseHeight) {
    // Trace du dernier rendu : `fitCharts()` rejoue la MÊME recette avec une
    // autre hauteur de repère (aucune donnée n'est recalculée ici).
    // `baseHeight` = hauteur NATURELLE du bloc (celle du rendu hors grille
    // pondérée), mémorisée pour pouvoir y revenir si la fenêtre rétrécit.
    // ⚠️ Changer de TYPE (bascule de vue du graphique « Latence ») impose une
    // NOUVELLE instance de la brique : un handle ne change pas de constructeur.
    // À type égal, `update()` re-rend le MÊME `<svg>` (aucun clignotement).
    if (block.handle && block.type !== type) {
      block.handle.destroy();
      block.handle = null;
    }
    block.type = type;
    block.seriesData = series;
    block.baseHeight = typeof baseHeight === "number" ? baseHeight : spec.height;
    block.spec = spec;
    block.titleEl.replaceChildren(
      document.createTextNode(`${block.title} · `),
      h("b", { class: "chart-period", text: periodLabel() }),
    );
    const state = seriesState(series);
    block.empty.textContent = state || "";
    block.empty.hidden = state === null;
    block.host.hidden = state !== null;

    if (!block.handle) block.handle = charts[type](block.host, spec);
    else block.handle.update(spec);
  }

  /**
   * Crée les blocs de graphique (une seule fois) et les range dans les DEUX
   * rangées de la grille :
   *   – rangée 1 (`.dash-row--trends`) : appels · tokens · latence ;
   *   – rangée 2 (`.dash-row--panels`) : répartition par clé (avec « 24 h »
   *     et « Tokens », insérés par `renderDashboard`).
   *
   * La rangée de la répartition n'est PAS créée ici : elle est reconstruite à
   * chaque rendu autour de ce bloc PERSISTANT (son `<svg>` survit donc au
   * rafraîchissement, comme avant).
   */
  function buildChartsRow() {
    const callsBlock = chartBlock("Appels dans le temps");
    const tokensBlock = chartBlock("Tokens dans le temps");
    const latencyBlock = chartBlock("Latence", latencyToggleButton());
    // Le bouton vit dans l'en-tête de la carte ; on garde sa poignée sur le
    // bloc pour que `paintLatency()` mette à jour son libellé et son aria.
    latencyBlock.toggle = latencyBlock.block.querySelector(".chart-toggle");
    const byKeyBlock = chartBlock("Répartition par clé");
    const trends = h("div", { class: "dash-row dash-row--trends" });
    trends.append(callsBlock.block, tokensBlock.block, latencyBlock.block);
    chartsRow = { trends, calls: callsBlock, tokens: tokensBlock, latency: latencyBlock, byKey: byKeyBlock };
    return chartsRow;
  }

  /**
   * Petit bouton de BASCULE de la vue du graphique « Latence » (C ⇄ B), posé
   * dans l'en-tête de la carte. Vrai `<button type="button">`, libellé court
   * (« Barres » / « Points »), `aria-label` + `title` explicites (vue courante
   * ET action). Il ne recharge rien : `toggleLatencyView()` redessine
   * UNIQUEMENT cette carte, depuis la dernière série reçue (aucun appel API).
   */
  function latencyToggleButton() {
    return h("button", {
      class: "chart-toggle",
      attrs: { type: "button" },
      on: { click: () => toggleLatencyView(chartsRow && chartsRow.latency) },
    });
  }

  /**
   * Met le bouton de bascule en accord avec la vue COURANTE (libellé, `title`,
   * `aria-label`, `data-mode`). Appelé après chaque rendu du graphique et à la
   * création : le bouton ne peut jamais annoncer autre chose que ce qui est
   * dessiné.
   */
  function syncLatencyToggle(block) {
    const btn = block && block.toggle;
    if (!btn) return;
    const mode = latencyMode();
    const meta = LATENCY_MODES[mode];
    btn.textContent = meta.short;
    btn.setAttribute("aria-label", meta.aria);
    btn.setAttribute("title", meta.aria);
    btn.setAttribute("data-mode", mode);
  }

  /**
   * Bascule C ⇄ B : enregistre le choix, redessine LA CARTE « Latence » (même
   * série, aucune requête) puis laisse `fitCharts()` recalculer sa hauteur.
   */
  function toggleLatencyView(block) {
    saveLatencyMode(latencyMode() === "bars" ? "points" : "bars");
    if (block && Array.isArray(block.seriesData)) {
      paintLatency(block, block.seriesData, Array.isArray(block.labels) ? block.labels : []);
    }
    scheduleFit();
  }

  /**
   * Graphique « Latence » : deux VUES de la même série.
   *
   *   – vue par défaut (`latencyMode() === "bars"`) : **barres groupées** par
   *     heure (`barsGrouped`), moyenne (vert) et maximum (jaune) côte à côte,
   *     échelle linéaire **plafonnée** (`latencyCap`) : une heure sans appel
   *     n'a AUCUNE barre, et un pic hors plafond est coupé (dents de scie) avec
   *     sa valeur réelle affichée ;
   *   – vue « points » : `lines` avec **marqueurs** (`points: true`) et **deux
   *     axes** (`axes.right`) — moyenne à gauche, maximum à droite, chaque axe
   *     de la couleur de sa série.
   *
   * ⚠️ Dans les DEUX vues, un seau `null` reste un TROU : aucune barre de 0,
   * aucun trait tiré à travers.
   */
  function paintLatency(block, series, labels) {
    block.labels = labels;
    const entries = series.map((entry) => ({
      name: entry.name,
      tone: entry.tone,
      dashed: Boolean(entry.dashed),
      values: entry.values,
    }));
    if (latencyMode() === "points") {
      paintChart(block, "lines", series, {
        ...chartOptions,
        labels,
        series: entries,
        unit: "ms",
        height: 224,
        points: true,
        axes: { left: "moyenne · ms", right: "maximum · ms" },
      });
    } else {
      paintChart(block, "barsGrouped", series, {
        ...chartOptions,
        labels,
        series: entries,
        unit: "ms",
        height: 224,
        ticks: LATENCY_TICKS,
        yCap: latencyCap(series),
      });
    }
    syncLatencyToggle(block);
  }

  /**
   * Ajuste la HAUTEUR de repère de chaque graphique à la place que la grille
   * lui laisse réellement.
   *
   * La brique dessine dans un repère `1000 × height` puis laisse le navigateur
   * le mettre à l'échelle (`width: 100%` / `height: auto`) : la hauteur rendue
   * vaut donc `largeur × height / 1000`. Pour occuper EXACTEMENT la boîte de
   * l'hôte (elle-même étirée par la rangée), on en déduit `height`.
   *
   * ⚠️ Aucune hauteur en pixels n'est FIGÉE : la valeur calculée est le repère
   * interne de la brique, dérivée de la mise en page — elle suit donc tous les
   * écrans et le `zoom` du panneau.
   *
   * ⚠️ La hauteur RENDUE est la GRANDEUR PILOTÉE, jamais la largeur : les cartes
   * d'une même rangée ont la MÊME hauteur rendue même quand leurs largeurs
   * diffèrent (sous 1600 px la 3ᵉ carte occupe deux colonnes). Un repère est
   * donc calculé PAR CARTE à partir d'une cible COMMUNE au groupe.
   */
  function fitCharts() {
    if (!chartsRow) return;
    const dash = $("dashboard");
    // La grille pondérée (≥ 1920×1080) est la SEULE où la hauteur d'une rangée
    // ne dépend pas de son contenu : c'est là que la place disponible peut être
    // MESURÉE. Ailleurs la rangée est dimensionnée par son contenu : mesurer sa
    // hauteur renverrait le résultat du rendu précédent (référence circulaire),
    // on en déduit donc la cible de la LARGEUR des colonnes.
    const fitted = Boolean(dash) && getComputedStyle(dash).display === "grid";
    // Facteur `zoom` du panneau : `getBoundingClientRect()` rend des px
    // AFFICHÉS (zoomés), `clientWidth` des px LOCAUX. Mélanger les deux
    // ferait grandir la cible de k à chaque passe (mesuré : emballement à
    // 3262 px sous zoom 1,3333). On ramène donc la hauteur mesurée en px
    // LOCAUX, en gardant sa partie fractionnaire (l'arrondi vers le bas de
    // l'étape 3 garantit alors que le `<svg>` ne dépasse jamais sa boîte).
    const zoomFactor = Number(getComputedStyle($("panel-activity")).zoom) || 1;
    for (const group of chartGroups()) {
      // ── 1. Boîte RÉELLE de chaque graphique du groupe ──
      const boxes = [];
      for (const block of group) {
        if (!block || !block.handle || !block.spec || block.host.hidden) continue;
        // Largeur et hauteur mesurées en px LOCAUX **fractionnaires** : la
        // hauteur rendue d'un `<svg>` vaut `largeur × repère / 1000`, donc
        // arrondir la largeur à l'entier (`clientWidth`) suffisait à faire
        // dépasser la boîte de 0,1 à 0,3 px. Avec la largeur exacte et
        // l'arrondi vers le bas du repère, le tracé tient dans sa boîte au
        // pixel près (mesuré : débordement nul dans les deux thèmes).
        const rect = block.host.getBoundingClientRect();
        const width = rect.width / zoomFactor;
        // La LÉGENDE de la brique vit en HTML ABSOLU dans l'hôte, ancrée en bas
        // (voir `.chart-host > .holaf-chart__legend`) : elle ne prend donc pas
        // de place dans le flux, mais elle en occupe une à l'écran. On réserve
        // sa hauteur au bas de la boîte pour que le tracé et elle ne se
        // chevauchent jamais. `offsetHeight` est en px LOCAUX (il ne suit pas
        // le `zoom` du panneau, contrairement à `getBoundingClientRect`) :
        // exactement l'unité de `width` et de `avail`.
        const legendEl = block.host.querySelector(".holaf-chart__legend");
        const legendHeight = legendEl ? legendEl.offsetHeight : 0;
        // Hauteur de tracé RÉELLEMENT libre : la boîte de l'hôte moins la légende.
        const avail = rect.height / zoomFactor - legendHeight;
        // Boîte inexploitable (onglet masqué, carte vide, réduction à zéro).
        if (!(width >= 80)) continue;
        boxes.push({ block, width, avail });
      }
      if (!boxes.length) continue;
      // ── 2. Hauteur RENDUE visée, COMMUNE au groupe ──
      let target = 0;
      if (fitted) {
        // Rangée de hauteur DÉFINIE : on remplit la place laissée par la grille.
        target = Math.min(...boxes.map((box) => box.avail));
      } else {
        // Rangée de hauteur NATURELLE : cible = hauteur naturelle du bloc le
        // plus ÉTROIT (celle qu'aurait chaque carte seule sur sa colonne). Ce
        // calcul ne dépend QUE des largeurs : il est stable d'un rendu à
        // l'autre, donc la 3ᵉ carte (deux colonnes) s'aplatit au lieu d'étirer
        // la rangée et d'écraser les deux autres.
        target = Math.min(
          ...boxes.map((box) => Math.floor((box.block.baseHeight * box.width) / 1000)),
        );
      }
      // ── 3. Repère de chaque graphique pour ATTEINDRE cette cible ──
      for (const { block, width } of boxes) {
        let height = block.baseHeight;
        // Deux décimales, et ARRONDI VERS LE BAS : la hauteur RENDUE vaut
        // `width × height / 1000`, donc arrondir le repère au plus proche
        // faisait dépasser l'hôte de 0,2 à 0,3 px (mesuré) — que seul
        // `overflow: hidden` de `.chart-host` masquait, c.-à-d. du rognage.
        // En arrondissant vers le bas, le `<svg>` ne dépasse JAMAIS sa boîte
        // et rien n'est jamais coupé, à aucun écran.
        if (target >= 60) height = Math.floor((target * 1000 * 100) / width) / 100;
        if (!height || height === block.spec.height) continue;
        block.spec = Object.assign({}, block.spec, { height });
        // Re-rendu dans le MÊME <svg> : aucun clignotement, aucun nouveau nœud.
        paintChart(block, block.type, block.seriesData, block.spec, block.baseHeight);
      }
    }
  }

  /**
   * Groupes de cartes dont les graphiques doivent avoir la MÊME hauteur rendue.
   * Les trois séries temporelles partagent la rangée 1 ; la répartition par clé
   * est seule dans la sienne (elle ne peut donc pas être étirée par une voisine).
   */
  function chartGroups() {
    if (!chartsRow) return [];
    return [
      [chartsRow.calls, chartsRow.tokens, chartsRow.latency],
      [chartsRow.byKey],
    ];
  }

  /**
   * Hauteurs recalculées, jamais figées : tout changement de la place laissée
   * aux graphiques (bandeau de couverture qui apparaît, bascule deux/trois
   * colonnes, changement de thème, `zoom` du panneau) repasse par ici.
   */
  let fitFrame = 0;

  /** Regroupe les demandes de réajustement dans UNE frame (jamais d'empilement). */
  function scheduleFit() {
    if (fitFrame) return;
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0;
      fitCharts();
      fitCallsRows();
    });
  }

  /**
   * Boîtes SURVEILLÉES. `ResizeObserver` est le déclencheur de référence : il
   * réagit à la taille RÉELLE du conteneur, donc aussi bien à l'apparition du
   * bandeau de couverture qu'à un changement de thème ou de police — là où
   * l'évènement `resize` de la fenêtre ne voit rien.
   */
  const boxObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => scheduleFit()) : null;
  const observedBoxes = new Set();

  /** Surveille une boîte (dédoublonné, éléments détachés oubliés au passage). */
  function observeBox(el) {
    if (!boxObserver || !el) return;
    for (const seen of observedBoxes) {
      if (seen.isConnected) continue;
      boxObserver.unobserve(seen);
      observedBoxes.delete(seen);
    }
    if (observedBoxes.has(el)) return;
    observedBoxes.add(el);
    boxObserver.observe(el);
  }

  /**
   * Surveille les boîtes qui décident de la place des graphiques : l'hôte de
   * chaque `<svg>` (sa hauteur est celle qu'on remplit) et la carte des
   * « Derniers appels » (sa zone défilante décide de la coupure des lignes).
   * Idempotent : les cartes de la rangée 1 sont persistantes, seule la carte
   * des appels est reconstruite à chaque rendu.
   */
  function observeCharts() {
    if (!chartsRow) return;
    for (const group of chartGroups()) {
      for (const block of group) if (block && block.host) observeBox(block.host);
    }
    if (dashHosts && dashHosts.recent) observeBox(dashHosts.recent);
  }

  /**
   * Coupure PROPRE du défilement de « Derniers appels ».
   *
   * La zone défilante a rarement une hauteur multiple de celle d'une ligne :
   * la ligne suivante apparaissait donc à moitié sous le dernier filet. On
   * demande aux lignes de se partager EXACTEMENT la zone : `n` lignes entières
   * (`n = plancher(zone / ligne)`) occupent la hauteur disponible, et la
   * suivante commence pile au bord.
   *
   * ⚠️ Le calcul est fait en px LOCAUX (`clientHeight`, insensible au `zoom` du
   * panneau) et n'agit que si la coupure serait sale ; quand toutes les lignes
   * tiennent, la variable est retirée et les lignes reprennent leur hauteur
   * naturelle (elles se la répartissent comme avant).
   */
  function fitCallsRows() {
    const card = dashHosts && dashHosts.recent;
    const wrap = card && card.querySelector(".table-wrap");
    if (!wrap) return;
    // Repartir de la hauteur NATURELLE des lignes avant de mesurer.
    card.style.removeProperty("--calls-row-h");
    const tbody = wrap.querySelector("tbody");
    const row = tbody && tbody.firstElementChild;
    const total = tbody ? tbody.children.length : 0;
    if (!row || total < 2) return;
    const boxHeight = wrap.getBoundingClientRect().height;
    if (!(boxHeight > 0)) return;
    // Facteur `zoom` : les rects sont rendus, `clientHeight` est local.
    const k = wrap.clientHeight / boxHeight;
    const rowHeight = row.getBoundingClientRect().height * k;
    if (!(rowHeight > 0)) return;
    // L'en-tête est collant et occupe le haut de la zone.
    const head = wrap.querySelector("thead");
    const headHeight = head ? head.getBoundingClientRect().height * k : 0;
    const room = wrap.clientHeight - headHeight;
    const visible = Math.floor(room / rowHeight);
    // Tout tient (ou plus rien ne tient) : aucune coupure à corriger.
    if (visible <= 0 || visible >= total) return;
    if (room - visible * rowHeight < 0.5) return; // coupure déjà nette
    card.style.setProperty("--calls-row-h", `${room / visible}px`);
  }

  /**
   * Peint (ou met à jour) la rangée des quatre graphiques à partir de
   * `series` — les séries du backend, aux étiquettes PARTAGÉES.
   *
   * ⚠️ TONS : les séries temporelles n'utilisent que `ok` / `warn` / `danger`,
   * dont les replis HEX de la brique garantissent la visibilité dans les six
   * familles de thème. `accent` suit le THÈME (`#aeb1b5`, gris, en famille
   * « neutre ») : il reste réservé à `hbars`, dont la brique fixe elle-même le
   * ton (surchargeable par `--hc-accent`).
   * @returns `{ trends, byKey }` — la rangée des trois séries temporelles et le
   *          bloc de répartition par clé (à insérer dans la rangée 2), ou
   *          `null` si la brique est absente (aucun cadre vide n'est alors
   *          ajouté au tableau de bord).
   */
  function paintCharts(series) {
    if (!charts || typeof charts.barsStacked !== "function") return null;
    const data = series && typeof series === "object" ? series : {};
    const parts = chartsRow || buildChartsRow();

    // ── 1. Appels : barres empilées OK / interrompu / erreur ──
    const callLabels = seriesLabels(data.calls);
    const callBuckets = seriesBuckets(data.calls);
    const callSeries = [
      { name: "OK", tone: "ok", values: callBuckets.map((bucket) => (bucket ? seriesValue(bucket.ok) : null)) },
      { name: "interrompu", tone: "warn", values: callBuckets.map((bucket) => (bucket ? seriesValue(bucket.aborted) : null)) },
      { name: "erreur", tone: "danger", values: callBuckets.map((bucket) => (bucket ? seriesValue(bucket.error) : null)) },
    ];
    paintChart(parts.calls, "barsStacked", callSeries, {
      ...chartOptions,
      labels: callLabels,
      series: callSeries.map((entry) => ({ name: entry.name, tone: entry.tone, values: entry.values })),
      unit: "appels",
      height: 224,
    });

    // ── 2. Tokens : aires empilées entrée / sortie (un seau `null` = trou) ──
    const tokenLabels = seriesLabels(data.tokens);
    const tokenBuckets = seriesBuckets(data.tokens);
    const tokenSeries = [
      { name: "entrée", tone: "ok", values: tokenBuckets.map((bucket) => (bucket ? seriesValue(bucket.prompt) : null)) },
      { name: "sortie", tone: "warn", values: tokenBuckets.map((bucket) => (bucket ? seriesValue(bucket.completion) : null)) },
    ];
    paintChart(parts.tokens, "stackedArea", tokenSeries, {
      ...chartOptions,
      labels: tokenLabels,
      series: tokenSeries.map((entry) => ({ name: entry.name, tone: entry.tone, values: entry.values })),
      unit: "tokens",
      height: 224,
    });

    // ── 3. Latence : deux VUES commutables (barres par heure / points + 2 axes) ──
    const latencyLabels = seriesLabels(data.latency);
    const latencyBuckets = seriesBuckets(data.latency);
    const latencySeries = [
      { name: "moyenne", tone: "ok", values: latencyBuckets.map((bucket) => (bucket ? seriesValue(bucket.avgMs) : null)) },
      { name: "maximum", tone: "warn", dashed: true, values: latencyBuckets.map((bucket) => (bucket ? seriesValue(bucket.maxMs) : null)) },
    ];
    paintLatency(parts.latency, latencySeries, latencyLabels);

    // ── 4. Répartition par clé : barres horizontales ──
    const keyRows = Array.isArray(data.byKey) ? data.byKey : [];
    const keyLabels = keyRows.map((row) => (row && row.key ? String(row.key) : "inconnu"));
    const keyValues = keyRows.map((row) => (row ? seriesValue(row.calls) : null));
    const keyLegend = [{ name: "appels", tone: "accent", values: keyValues }];
    paintChart(parts.byKey, "hbars", keyLegend, {
      ...chartOptions,
      labels: keyLabels,
      values: keyValues,
      unit: "appels",
      height: Math.max(224, Math.min(320, keyValues.length * 52)),
    });
    return { trends: parts.trends, byKey: parts.byKey.block };
  }

  /**
   * Bandeau de COUVERTURE — garde-fou anti-mensonge. Sur une fenêtre plus
   * longue que l'historique conservé, on dit DEPUIS QUAND les données existent
   * au lieu de laisser croire que la période est pleine.
   */
  function paintCoverage(coverage) {
    const banner = $("dash-coverage");
    if (!banner) return;
    const info = coverage && typeof coverage === "object" ? coverage : null;
    if (!info || info.complete === true) {
      banner.hidden = true;
      banner.textContent = "";
      return;
    }
    banner.hidden = false;
    if (info.reason === "no-data" || !info.from) {
      banner.textContent =
        "Aucun appel journalisé : les graphiques restent vides plutôt que d'afficher des zéros.";
      return;
    }
    banner.textContent = `Données disponibles depuis le ${formatDate(info.from)} — la période demandée (${periodLabel()}) dépasse l'historique conservé.`;
  }

  /**
   * Peint le tableau de bord à partir de la réponse `/api/dashboard` (AGRÉGATS),
   * en réappliquant le dernier état DIRECT connu : le direct ne recule jamais.
   */
  function renderDashboard(data) {
    const host = $("dashboard");
    const empty = $("activity-empty");
    if (!host) return;
    if (!data || typeof data !== "object") {
      if (empty) {
        empty.hidden = false;
        empty.textContent = "Aucune donnée d'activité pour l'instant.";
      }
      host.replaceChildren();
      dashHosts = null;
      lastDashboard = null;
      paintCoverage(null);
      return;
    }
    if (empty) empty.hidden = true;
    lastDashboard = data;
    recentEntries = Array.isArray(data.recent) ? data.recent.slice(0, RECENT_LIMIT) : [];

    // Grille en TROIS rangées (mise en page seulement, aucune donnée nouvelle) :
    //   1. les trois séries temporelles — appels · tokens · latence ;
    //   2. répartition par clé · synthèse de la période (« 24 h ») · tokens ;
    //   3. direct (« En ce moment », 1/3) · « Derniers appels » (2/3).
    const view = liveState ? liveView() : data.live;
    const summaryHost = renderSummaryBlock(data.activity, data.tokens, view);
    const liveHost = renderLiveBlock(view);
    const keyHost = renderKeyBlock(keysWithLive(data.byKey), data.activity);
    const recentHost = renderRecentBlock(recentEntries);
    // La rangée des séries temporelles est un élément PERSISTANT : on la
    // réinsère telle quelle (ses `<svg>` survivent au rafraîchissement, aucun
    // clignotement) ; le bloc « Répartition par clé » l'est aussi et vient
    // s'insérer en tête de la rangée 2.
    const chartRows = paintCharts(data.series);
    const panelsRow = h("div", { class: "dash-row dash-row--panels" });
    panelsRow.append(
      ...[chartRows && chartRows.byKey, keyHost, renderTokensBlock(data.tokens)].filter(Boolean),
    );
    const bottomRow = h("div", { class: "dash-row dash-row--bottom" });
    bottomRow.append(liveHost, recentHost);
    const blocks = [summaryHost, chartRows && chartRows.trends, panelsRow, bottomRow].filter(Boolean);
    host.replaceChildren(...blocks);
    // Bandeau de couverture AVANT toute mesure : il retire de la hauteur à la
    // rangée 1, donc la mesurer après coup rognait le bas des graphes.
    paintCoverage(data.coverage);
    // Les hauteurs se déduisent de la place RÉELLE : mesure seulement une fois
    // les cartes dans le document (la frame suivante regroupe tout).
    observeCharts();
    scheduleFit();
    // Références des blocs DIRECT (seuls repeints par le WebSocket).
    dashHosts = { live: liveHost, key: keyHost, recent: recentHost, summary: summaryHost };
  }

  /**
   * Charge (et peint) les AGRÉGATS de la fenêtre COURANTE.
   *
   * `force` : une action de l'utilisateur (sélecteur de durée, « Rafraîchir »)
   * passe outre la garde anti-réentrance ; une réponse devenue périmée (fenêtre
   * changée entre-temps) est ignorée au lieu d'écraser l'affichage.
   */
  async function loadDashboard(options) {
    const force = Boolean(options && options.force);
    if (dashboardLoading && !force) return;
    const asked = dashboardWindow;
    const token = ++dashboardRequest;
    dashboardLoading = true;
    try {
      const data = await apiRequest(`/api/dashboard?window=${encodeURIComponent(asked)}`);
      if (token !== dashboardRequest) return; // une fenêtre plus récente a pris la main
      renderDashboard(data);
      setActivityStatus(
        `Agrégats ${periodLabel(asked)} à ${new Date().toLocaleTimeString("fr-FR", { hour12: false })}`,
      );
    } catch (err) {
      if (token === dashboardRequest) handleApiError(err, "Impossible de charger l'activité.");
    } finally {
      if (token === dashboardRequest) dashboardLoading = false;
    }
  }

  /** Horodatage des AGRÉGATS (le direct, lui, n'a pas d'horodatage manuel). */
  function setActivityStatus(text) {
    const status = $("activity-status");
    if (status) status.textContent = text;
  }

  /** Démarre la cadence LENTE des agrégats (onglet actif visible uniquement). */
  function startAggregatesRefresh() {
    stopAggregatesRefresh();
    dashboardTimer = setInterval(() => {
      // ⚠️ `loadDashboard()` relit `dashboardWindow` : le poll CONSERVE la
      // fenêtre choisie par l'utilisateur (jamais de retour silencieux au défaut).
      if (activeTab === "activity" && !document.hidden) loadDashboard();
    }, AGGREGATES_REFRESH_MS);
  }

  function stopAggregatesRefresh() {
    if (dashboardTimer !== null) {
      clearInterval(dashboardTimer);
      dashboardTimer = null;
    }
  }

  // ── WebSocket du direct : ouverture, reprise, indicateur ───────────────

  /** URL du direct (ws:// ou wss:// selon la page). */
  function liveSocketUrl() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}/ws/activity`;
  }

  /**
   * Indicateur visuel HONNÊTE : « direct » seulement quand la socket est
   * ouverte. En reconnexion, l'interface dit que les chiffres peuvent être
   * périmés (règle du projet : pas de faux affichage).
   */
  function setLiveStatus(status) {
    const el = $("live-conn");
    const labels = { live: "direct", connecting: "connexion…", reconnecting: "reconnexion…", off: "en pause" };
    const titles = {
      live: "Flux direct connecté : places et appels en cours poussés par le serveur.",
      connecting: "Connexion au flux direct en cours…",
      reconnecting: "Connexion perdue : reprise automatique — les chiffres directs peuvent être périmés.",
      off: "Le flux direct n'est ouvert que sur l'onglet Activité visible.",
    };
    if (!el) return;
    el.dataset.state = status;
    const label = el.querySelector(".live-conn-label");
    if (label) label.textContent = labels[status] || status;
    el.setAttribute("title", titles[status] || "");
  }

  /** Ouvre le direct (uniquement si l'onglet Activité est visible et connecté). */
  function startLive() {
    if (liveSocket || liveRetryTimer !== null) return;
    if (!state.authenticated || activeTab !== "activity" || document.hidden) return;
    if (typeof window.WebSocket !== "function") {
      setLiveStatus("off");
      setActivityStatus("Direct indisponible dans ce navigateur.");
      return;
    }
    setLiveStatus(liveRetry > 0 ? "reconnecting" : "connecting");
    let socket;
    try {
      socket = new window.WebSocket(liveSocketUrl());
    } catch {
      scheduleLiveReconnect();
      return;
    }
    liveSocket = socket;

    socket.addEventListener("open", () => {
      if (liveSocket !== socket) return;
      liveRetry = 0;
      setLiveStatus("live");
      // Reprise : le serveur a déjà poussé le `snapshot` ; on relit les
      // agrégats et « Derniers appels » (aucune ligne perdue pendant la coupure).
      loadDashboard();
      startAggregatesRefresh();
    });

    socket.addEventListener("message", (event) => {
      if (liveSocket !== socket) return;
      let frame = null;
      try {
        frame = JSON.parse(String(event.data));
      } catch {
        return; // frame illisible : ignorée, jamais d'exception qui casse l'UI
      }
      applyLiveFrame(frame);
    });

    socket.addEventListener("close", () => {
      if (liveSocket !== socket) return;
      liveSocket = null;
      stopAggregatesRefresh();
      if (activeTab === "activity" && !document.hidden) {
        setLiveStatus("reconnecting");
        setActivityStatus("Direct interrompu — reprise automatique.");
        scheduleLiveReconnect();
      } else {
        setLiveStatus("off");
      }
    });

    socket.addEventListener("error", () => {
      // `close` suit toujours : la reprise est gérée là-bas (pas de doublon).
      try {
        socket.close();
      } catch {
        /* déjà fermée */
      }
    });
  }

  /** Reprise automatique avec backoff progressif (plafonné, sans martèlement). */
  function scheduleLiveReconnect() {
    if (liveRetryTimer !== null) return;
    const delay = LIVE_BACKOFF_MS[Math.min(liveRetry, LIVE_BACKOFF_MS.length - 1)];
    liveRetry += 1;
    liveRetryTimer = setTimeout(() => {
      liveRetryTimer = null;
      startLive();
    }, delay);
  }

  /** Ferme le direct (départ d'onglet, page masquée, déconnexion). */
  function stopLive() {
    if (liveRetryTimer !== null) {
      clearTimeout(liveRetryTimer);
      liveRetryTimer = null;
    }
    const socket = liveSocket;
    liveSocket = null;
    if (socket) {
      try {
        socket.close(1000, "leave");
      } catch {
        /* déjà fermée */
      }
    }
    stopAggregatesRefresh();
    setLiveStatus("off");
  }

  /** Reprise totale après reconnexion de compte (login) : on repart à zéro. */
  function resetLive() {
    stopLive();
    liveRetry = 0;
    liveState = null;
    lastDashboard = null;
    recentEntries = [];
    dashHosts = null;
  }

  // ════════════════════════════════════════════════════════════════════════
  // Connexion / session (accès de l'humain)
  //
  // L'écran de connexion est la PAGE D'ENTRÉE. Tant qu'aucune session valide
  // n'existe, `#app-shell` reste masqué : aucun contenu applicatif n'est
  // visible (pas d'en-tête, d'onglets, de listes ni de modale).
  // ════════════════════════════════════════════════════════════════════════

  const loginScreen = $("login-screen");
  const appShell = $("app-shell");

  /** Affiche l'écran de connexion SEUL (aucun contenu applicatif derrière). */
  function showLogin() {
    // Plus de session : on coupe le direct et on oublie l'état affiché
    // (aucun chiffre périmé ne doit survivre à une déconnexion).
    resetLive();
    state.authenticated = false;
    state.passwordIsDefault = false;
    state.csrfToken = null;
    state.providers = [];
    state.services = [];
    state.settingsGroups = [];
    state.keys = [];
    if (appShell) appShell.hidden = true;
    if (loginScreen) loginScreen.hidden = false;
    const input = $("login-password");
    // Retour à l'écran de connexion : la saisie repasse TOUJOURS en masqué.
    if (input && input.type === "text") {
      input.type = "password";
      const reveal = $("login-reveal");
      if (reveal) {
        reveal.classList.remove("is-revealed");
        reveal.setAttribute("aria-pressed", "false");
        reveal.setAttribute("aria-label", "Afficher le mot de passe");
      }
    }
    if (input) input.focus();
  }

  /** Révèle l'application (après authentification) et charge l'onglet courant. */
  function showApp() {
    if (loginScreen) loginScreen.hidden = true;
    if (appShell) appShell.hidden = false;
    showDefaultPasswordBanner(state.authenticated && state.passwordIsDefault);
    activate(tabFromHash());
  }

  /** Applique la réponse de `GET /api/session` (ou de `POST /login`). */
  function applySession(data) {
    state.authenticated = Boolean(data && data.authenticated);
    state.passwordIsDefault = Boolean(data && data.passwordIsDefault);
    if (data && typeof data.csrfToken === "string" && data.csrfToken) {
      state.csrfToken = data.csrfToken;
    }
    return state.authenticated;
  }

  /** Interroge l'état de session ; bascule écran de connexion OU application. */
  async function initSession() {
    try {
      const data = await apiRequest("/api/session");
      if (applySession(data)) showApp();
      else showLogin();
    } catch {
      showLogin();
    }
  }

  /** Rafraîchit l'état de session (jeton CSRF, bandeau mot de passe par défaut). */
  async function refreshSession() {
    try {
      return applySession(await apiRequest("/api/session"));
    } catch {
      return false;
    }
  }

  /**
   * État de chargement du bouton de connexion : le libellé change, un fouet
   * tourne et `aria-busy` l'annonce. Jamais un clic muet (le bouton reste
   * désactivé pendant la requête, le double envoi est impossible).
   */
  function setLoginBusy(button, busy) {
    if (!button) return;
    button.disabled = busy;
    button.classList.toggle("is-busy", busy);
    if (busy) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    const label = button.querySelector(".login-submit-label");
    if (label) label.textContent = busy ? "Connexion…" : "Se connecter";
  }

  /**
   * Bouton œil du champ mot de passe : affiche ou masque la SAISIE (la valeur
   * n'est jamais journalisée ni envoyée ailleurs), et remet le focus au champ.
   */
  function wireLoginReveal() {
    const toggle = $("login-reveal");
    const input = $("login-password");
    if (!toggle || !input) return;
    toggle.addEventListener("click", () => {
      const reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      toggle.classList.toggle("is-revealed", reveal);
      toggle.setAttribute("aria-pressed", reveal ? "true" : "false");
      const label = reveal ? "Masquer le mot de passe" : "Afficher le mot de passe";
      toggle.setAttribute("aria-label", label);
      toggle.setAttribute("title", label);
      input.focus();
    });
  }

  /** Soumission du mot de passe : connexion ou message d'erreur clair. */
  async function submitLogin(event) {
    event.preventDefault();
    const input = $("login-password");
    const error = $("login-error");
    const button = $("login-submit");
    const password = input ? input.value : "";
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }
    if (!password) return;
    // GET /api/session (au chargement) a déjà posé le cookie CSRF anonyme.
    if (!state.csrfToken) await refreshSession();
    setLoginBusy(button, true);
    try {
      const data = await apiRequest("/api/session/login", { method: "POST", body: { password } });
      if (input) input.value = "";
      applySession(data);
      showApp();
    } catch (err) {
      if (error) {
        error.textContent = loginErrorMessage(err);
        error.hidden = false;
      }
      if (input) {
        input.value = "";
        input.focus();
      }
    } finally {
      setLoginBusy(button, false);
    }
  }

  /**
   * Message de connexion adapté à la CAUSE RÉELLE.
   * Auparavant, tout ce qui n'était pas un 429 était affiché « Mot de passe
   * incorrect. » — y compris un 503 (dossier de données non inscriptible) ou un
   * 403 (jeton CSRF expiré) : l'utilisateur croyait que son mot de passe était
   * faux alors que ce n'était pas la cause.
   */
  function loginErrorMessage(err) {
    const status = (err && err.status) || 0;
    const code = err && err.data && err.data.code;
    if (code === "LOGIN_RATE_LIMITED" || status === 429) {
      return "Trop de tentatives — patientez une minute, puis réessayez.";
    }
    if (code === "CONFIG_UNREADABLE") {
      return "La configuration de Switchy est illisible ou invalide. Restaurez un fichier config.json valide avant de vous reconnecter.";
    }
    if (code === "STORAGE_NOT_WRITABLE" || status >= 500) {
      return (
        "Le dossier de données de Switchy n'est pas accessible en écriture : la connexion ne peut pas " +
        "aboutir même avec le bon mot de passe. Vérifiez le dossier de données (voir README, « Mot de passe " +
        "administrateur »)."
      );
    }
    if (code === "CSRF_FAILED" || status === 403) {
      return "Session de page expirée — rechargez la page (F5), puis réessayez.";
    }
    if (status === 400) {
      return "Saisissez le mot de passe puis validez.";
    }
    return "Mot de passe incorrect.";
  }

  /** Déconnexion : retour EXACT à l'écran de connexion. */
  async function logout() {
    try {
      await apiRequest("/api/session/logout", { method: "POST" });
    } catch {
      /* Même en cas d'erreur réseau, on revient à l'écran de connexion. */
    }
    showLogin();
    notify("Déconnecté.", "info");
  }

  /** Changement du mot de passe admin (invalide la session → reconnexion). */
  async function changePassword(event) {
    event.preventDefault();
    const current = $("pwd-current");
    const next = $("pwd-next");
    const confirm = $("pwd-confirm");
    const currentValue = current ? current.value : "";
    const nextValue = next ? next.value : "";
    const confirmValue = confirm ? confirm.value : "";
    if (nextValue.trim().length < 4) {
      notify("Le nouveau mot de passe doit faire au moins 4 caractères.", "warning");
      return;
    }
    if (nextValue !== confirmValue) {
      notify("Les deux saisies du nouveau mot de passe diffèrent.", "warning");
      return;
    }
    try {
      await apiRequest("/api/session/password", {
        method: "POST",
        body: { current: currentValue, next: nextValue },
      });
      if (current) current.value = "";
      if (next) next.value = "";
      if (confirm) confirm.value = "";
      notify("Mot de passe changé — reconnectez-vous.", "success");
      showLogin();
    } catch (err) {
      handleApiError(err, "Échec du changement de mot de passe.");
    }
  }

  /**
   * Révocation de TOUTES les sessions (époque de session côté serveur).
   * Inverse du logout simple : un cookie intercepté cesse d'être valable.
   * Le mot de passe n'est pas touché → reconnexion possible immédiatement.
   */
  async function revokeSessions() {
    try {
      await apiRequest("/api/session/revoke", { method: "POST" });
      notify("Sessions révoquées — reconnectez-vous.", "success");
      showLogin();
    } catch (err) {
      handleApiError(err, "Échec de la révocation des sessions.");
    }
  }

  /** Câble les contrôles de session (connexion, déconnexion, mot de passe). */
  function wireSession() {
    const loginForm = $("login-form");
    if (loginForm) loginForm.addEventListener("submit", submitLogin);
    wireLoginReveal();
    const logoutBtn = $("logout-btn");
    if (logoutBtn) logoutBtn.addEventListener("click", () => logout());
    const passwordForm = $("password-form");
    if (passwordForm) passwordForm.addEventListener("submit", changePassword);
    const revokeBtn = $("revoke-sessions-btn");
    if (revokeBtn) revokeBtn.addEventListener("click", () => revokeSessions());
  }

  // ════════════════════════════════════════════════════════════════════════
  // Câblage & démarrage
  // ════════════════════════════════════════════════════════════════════════

  function wireTabs() {
    for (const tab of tabs) {
      tab.addEventListener("click", () => activate(tab.dataset.tab));
      tab.addEventListener("keydown", onTabKeydown);
    }
    // L'ancre est la source de vérité du deep-link : la modifier (bouton
    // précédent/suivant, saisie manuelle) change d'onglet.
    window.addEventListener("hashchange", () => {
      const name = tabFromHash();
      if (name !== activeTab) activate(name);
    });
  }

  /** Motif ARIA « tabs » : ←/→/Home/End déplacent le focus ET activent. */
  function onTabKeydown(event) {
    const current = tabs.indexOf(event.currentTarget);
    if (current < 0) return;
    let next = current;
    if (event.key === "ArrowRight") next = (current + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    activate(target.dataset.tab);
    target.focus();
  }

  function wireToolbars() {
    // Sélecteur de durée de l'onglet Activité : construit UNE fois depuis
    // `DASHBOARD_WINDOWS` (vrais `<button aria-pressed>` dans un `role="group"`).
    renderPeriodSelector();

    const servicesFilter = $("services-filter");
    if (servicesFilter) servicesFilter.addEventListener("input", renderServices);
    const servicesReload = $("services-reload");
    if (servicesReload) servicesReload.addEventListener("click", () => loadServices());
    const servicesNew = $("services-new");
    if (servicesNew) servicesNew.addEventListener("click", () => openServiceForm(null));

    const providersFilter = $("providers-filter");
    if (providersFilter) providersFilter.addEventListener("input", renderProviders);
    const providersReload = $("providers-reload");
    if (providersReload) providersReload.addEventListener("click", () => loadProviders());
    const providersNew = $("providers-new");
    if (providersNew) providersNew.addEventListener("click", () => openProviderForm(null));

    const settingsSave = $("settings-save");
    if (settingsSave) settingsSave.addEventListener("click", () => saveSettings());

    // « Rafraîchir » = relire les AGRÉGATS (fenêtre courante) et rouvrir le
    // direct s'il est tombé.
    const activityReload = $("activity-reload");
    if (activityReload) {
      activityReload.addEventListener("click", () => {
        loadDashboard({ force: true });
        startLive();
      });
    }

    const keyForm = $("key-form");
    if (keyForm) {
      keyForm.addEventListener("submit", (event) => {
        event.preventDefault();
        createKey();
      });
    }

    // Zone « Tester les modèles » : service → étapes, puis test de l'étape.
    const testService = $("test-service");
    if (testService) testService.addEventListener("change", renderTestStepSelect);
    const testRun = $("test-run");
    if (testRun) testRun.addEventListener("click", () => void runZoneTest());
    const testPrompt = $("test-prompt");
    if (testPrompt) {
      testPrompt.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          void runZoneTest();
        }
      });
    }
  }

  /**
   * Onglet porté par l'ancre d'URL (`#services`, `#providers`, `#settings`) ;
   * DÉFAUT « activity ». Décision : Activité est la page d'entrée, sauf
   * préférence explicite exprimée par l'ancre (aucun localStorage d'onglet :
   * il n'y a donc rien qui puisse forcer un autre onglet silencieusement).
   */
  function tabFromHash() {
    const hash = (window.location.hash || "").replace(/^#/, "");
    return hash === "services" || hash === "providers" || hash === "settings" ? hash : "activity";
  }

  // Passage en arrière-plan : on FERME le direct (aucune connexion inutile) ;
  // au retour, on rouvre et on relit les agrégats immédiatement.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      stopLive();
    } else if (state.authenticated && activeTab === "activity") {
      // ⚠️ Sans la garde, le retour d'onglet AVANT connexion (ou après
      // expiration) appelait /api/dashboard → 401 → toast « Session expirée »
      // alors qu'aucune session n'avait jamais existé.
      loadDashboard();
      startLive();
    }
  });

  // Redimensionnement : les graphiques se réajustent à la boîte que la grille
  // leur laisse (aucune hauteur figée). `ResizeObserver` fait déjà l'essentiel
  // (il voit la place RÉELLE des cartes) ; cet écouteur couvre les changements
  // de fenêtre qui ne redimensionnent aucune carte observée.
  window.addEventListener("resize", () => scheduleFit());

  wireSession();
  initTheme();
  wireTabs();
  wireToolbars();
  initSession();
})();
