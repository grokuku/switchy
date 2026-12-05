/**
 * Switchy — SÉLECTEUR DE MODÈLE (module ES autonome).
 *
 * ┌─ Pourquoi un module à part ? ────────────────────────────────────────────┐
 * │ Le formulaire de service laissait choisir un modèle dans un              │
 * │ `<input list>` + `<datalist>` natif : 61 identifiants bruts, aucune      │
 * │ recherche tolérante, aucun filtre par capacité, aucun détail — on        │
 * │ choisissait à l'aveugle, puis on recopiait à la main le contexte et la   │
 * │ sortie max dans les champs du service.                                   │
 * │                                                                          │
 * │ Ce module remplace ce champ par une VRAIE combobox : recherche (id ET    │
 * │ libellé, insensible à la casse et aux séparateurs), filtres de           │
 * │ capacités, tri, groupement par famille, panneau de détail, récents et —  │
 * │ surtout — PRÉ-REMPLISSAGE des champs du service à la sélection.          │
 * │                                                                          │
 * │ Il est chargé comme module ES par `public/app.js`                        │
 * │ (`import { createModelPicker } from "./model-picker.js"`), exactement    │
 * │ comme `service-steps.js` : AUCUNE balise <script> n'est ajoutée à        │
 * │ `index.html` (l'ordre des scripts y est verrouillé par un test).         │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * DEUX PARTIES, volontairement cloisonnées :
 *   1. des fonctions PURES et EXPORTÉES (normalisation, filtrage, tri,
 *      groupement, formatage, calcul du pré-remplissage et SUIVI des champs
 *      écrits automatiquement, valeur enregistrée, récents) — testées par
 *      `tests/model-picker.test.ts`, sans DOM ni navigateur ;
 *   2. `createModelPicker()` : le composant DOM, sans aucun `fetch` propre
 *      (l'appelant injecte `loadModels(providerId, force)`).
 *
 * ⚠️ SÉCURITÉ (XSS) : les identifiants et libellés viennent d'un FOURNISSEUR
 * distant — ils ne sont JAMAIS interprétés comme du HTML. Tout le texte passe
 * par `textContent` (et le surlignage par des nœuds `<mark>` construits à la
 * main). `innerHTML` n'est utilisé que pour des SVG STATIQUES définis ici.
 *
 * ⚠️ ICÔNES : SVG inline uniquement (aucune police d'icônes ni emoji n'est
 * garantie : un glyphe absent s'afficherait en carré « tofu »).
 */

// ───────────────────────────────────────────────────────────────────────────
// 1. Fonctions pures
// ───────────────────────────────────────────────────────────────────────────

/** Séparateurs ignorés par la recherche : espace - _ . [ ] ( ) , / */
const SEPARATOR_G = /[\s\-_.\[\](),/]+/g;
const SEPARATOR = /[\s\-_.\[\](),/]+/;

/**
 * Normalise un texte pour la recherche : minuscules ET suppression des
 * séparateurs. `gpt-6-1`, `gpt_6_1` et `GPT 6.1` se comparent donc pareil.
 */
export function normalizeModelText(value) {
  return String(value == null ? "" : value)
    .toLowerCase()
    .replace(SEPARATOR_G, "");
}

/** Identifiant wire d'un modèle (`""` si l'entrée est inutilisable). */
export function modelId(model) {
  if (!model || typeof model !== "object") return "";
  return typeof model.id === "string" ? model.id : "";
}

/** Libellé lisible d'un modèle — repli sur l'identifiant (jamais vide). */
export function modelLabel(model) {
  if (!model || typeof model !== "object") return "";
  const label = typeof model.label === "string" ? model.label.trim() : "";
  return label !== "" ? label : modelId(model);
}

/**
 * Capacités d'un modèle, TOUJOURS sous la même forme exploitable par les
 * filtres.
 * `tools` vaut `true` quand le fournisseur ne déclare rien : défaut historique
 * de Switchy (un modèle dont on ignore tout reste outillé).
 * ⚠️ Cette vue APLATIE perd l'information « déclaré ou non » : pour distinguer
 * un `false` DÉCLARÉ d'un champ ABSENT, utiliser `declaresCapability()`.
 */
export function modelCapabilities(model) {
  const raw = model && typeof model === "object" && model.capabilities ? model.capabilities : null;
  return {
    vision: !!(raw && raw.vision === true),
    tools: !raw || raw.tools !== false,
    thinking: !!(raw && raw.thinking === true),
  };
}

/** Contexte déclaré (tokens) ou `undefined` — jamais une valeur inventée. */
export function modelContextWindow(model) {
  const value = model && typeof model === "object" ? model.contextWindow : undefined;
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

/** Sortie max déclarée (tokens) ou `undefined`. */
export function modelMaxOutput(model) {
  const value = model && typeof model === "object" ? model.maxOutputTokens : undefined;
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

/** Préfixes de FOURNISSEUR rencontrés dans les identifiants agrégés. */
const VENDOR_TOKENS = new Set([
  "azr",
  "azure",
  "databricks",
  "tnc",
  "tencent",
  "openai",
  "anthropic",
  "google",
  "meta",
  "mistralai",
  "xai",
  "groq",
  "together",
  "fireworks",
  "novita",
  "openrouter",
  "nvidia",
  "amazon",
  "bedrock",
  "vertex",
]);

/** Alias d'identifiant → nom de FAMILLE affiché (tri « Famille »). */
const FAMILY_ALIASES = {
  gpt: "GPT",
  o1: "GPT",
  o3: "GPT",
  o4: "GPT",
  claude: "Claude",
  opus: "Claude",
  sonnet: "Claude",
  haiku: "Claude",
  fable: "Claude",
  gemini: "Gemini",
  gemma: "Gemma",
  deepseek: "DeepSeek",
  glm: "GLM",
  kimi: "Kimi",
  llama: "Llama",
  qwen: "Qwen",
  qwen3: "Qwen",
  minimax: "MiniMax",
  mistral: "Mistral",
  mixtral: "Mistral",
  grok: "Grok",
  command: "Command",
  phi: "Phi",
  nemotron: "Nemotron",
  yi: "Yi",
};

/**
 * Famille d'un modèle (tri et en-têtes de groupe). Le champ `family` du
 * fournisseur PRIME ; sinon on la déduit de l'identifiant : on saute les
 * préfixes de fournisseur (`databricks-`, `azr-`, `tnc-`…) puis on traduit le
 * premier jeton connu. Inconnu → jeton capitalisé (jamais vide).
 */
export function modelFamily(model) {
  if (!model || typeof model !== "object") return "Autres";
  if (typeof model.family === "string" && model.family.trim() !== "") {
    return model.family.trim();
  }
  const id = modelId(model);
  if (id === "") return "Autres";
  const tokens = id
    .toLowerCase()
    .replace(/\[[^\]]*\]/g, "")
    .split(SEPARATOR)
    .filter(Boolean);
  let index = 0;
  while (index < tokens.length && VENDOR_TOKENS.has(tokens[index])) index += 1;
  const token = tokens[index] !== undefined ? tokens[index] : tokens[0];
  if (!token) return "Autres";
  const alias = FAMILY_ALIASES[token];
  if (alias) return alias;
  return token.charAt(0).toUpperCase() + token.slice(1);
}

/** Un modèle correspond-il à la recherche (sur l'ID **et** le LIBELLÉ) ? */
export function matchesModelQuery(model, query) {
  const needle = normalizeModelText(query);
  if (needle === "") return true;
  return normalizeModelText(modelId(model)).includes(needle) || normalizeModelText(modelLabel(model)).includes(needle);
}

/** Un modèle porte-t-il TOUTES les capacités demandées ? */
export function matchesModelCapabilities(model, caps) {
  const wanted = caps instanceof Set ? Array.from(caps) : Array.isArray(caps) ? caps : [];
  if (wanted.length === 0) return true;
  const available = modelCapabilities(model);
  return wanted.every((cap) => available[cap] === true);
}

/** Liste filtrée par recherche + capacités (ordre d'entrée conservé). */
export function filterModels(models, { query = "", caps = [] } = {}) {
  const list = Array.isArray(models) ? models.filter((m) => modelId(m) !== "") : [];
  return list.filter((m) => matchesModelQuery(m, query) && matchesModelCapabilities(m, caps));
}

/** Comparateurs de tri, par clé. */
const SORTERS = {
  // Contexte décroissant (les plus grands modèles d'abord), puis libellé.
  ctx: (a, b) => (modelContextWindow(b) || 0) - (modelContextWindow(a) || 0) || compareLabels(a, b),
  name: (a, b) => compareLabels(a, b),
  family: (a, b) => compareText(modelFamily(a), modelFamily(b)) || compareLabels(a, b),
};

function compareText(a, b) {
  return String(a).localeCompare(String(b), "fr", { sensitivity: "base" });
}

function compareLabels(a, b) {
  return compareText(modelLabel(a), modelLabel(b)) || String(modelId(a)).localeCompare(String(modelId(b)));
}

/** Tri demandé (`ctx` | `name` | `family`) — copie, jamais de mutation. */
export function sortModels(models, sort = "ctx") {
  const list = Array.isArray(models) ? models.slice() : [];
  const cmp = SORTERS[sort] || SORTERS.ctx;
  return list.sort(cmp);
}

/**
 * Groupes affichés dans la liste : `[{ label, items }]`.
 *
 * - `family` : un groupe PAR FAMILLE (en-têtes collants), tri alphabétique ;
 * - autre tri : un seul groupe, sans en-tête parasite.
 * `pinned` (les récents) forme TOUJOURS le premier groupe, dans son ordre.
 */
export function groupModels(models, sort = "ctx", pinned = []) {
  const groups = [];
  const pinnedList = Array.isArray(pinned) ? pinned.filter((m) => modelId(m) !== "") : [];
  if (pinnedList.length > 0) groups.push({ label: "Récents", items: pinnedList });
  const pinnedIds = new Set(pinnedList.map(modelId));
  const rest = sortModels(
    (Array.isArray(models) ? models : []).filter((m) => !pinnedIds.has(modelId(m))),
    sort,
  );
  if (rest.length === 0) return groups;
  if (sort !== "family") {
    groups.push({ label: "", items: rest });
    return groups;
  }
  const families = new Map();
  for (const model of rest) {
    const family = modelFamily(model);
    if (!families.has(family)) families.set(family, []);
    families.get(family).push(model);
  }
  for (const name of Array.from(families.keys()).sort(compareText)) {
    groups.push({ label: name, items: families.get(name) });
  }
  return groups;
}

/**
 * Occurrences de `query` dans `text`, en tolérant les séparateurs : on compare
 * caractère par caractère la chaîne NORMALISÉE en gardant l'index d'origine,
 * pour pouvoir surligner « gpt-6-1 » quand on tape « gpt61 ».
 * Renvoie `[[start, end], …]` (demi-ouvert, croissant, non chevauchant).
 */
export function highlightRanges(text, query) {
  const source = String(text == null ? "" : text);
  const needle = normalizeModelText(query);
  if (needle === "") return [];
  const map = [];
  let flat = "";
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (SEPARATOR.test(char)) continue;
    flat += char.toLowerCase();
    map.push(i);
  }
  const ranges = [];
  let from = 0;
  for (;;) {
    const at = flat.indexOf(needle, from);
    if (at < 0) break;
    ranges.push([map[at], map[at + needle.length - 1] + 1]);
    from = at + needle.length;
    if (ranges.length >= 12) break;
  }
  return ranges;
}

const INT_FORMAT = new Intl.NumberFormat("fr-FR");

function shortNumber(value) {
  if (Number.isInteger(value)) return String(value);
  return value
    .toFixed(2)
    .replace(/0+$/, "")
    .replace(/\.$/, "")
    .replace(".", ",");
}

/** 1000000 → « 1M », 1050000 → « 1,05M », 128000 → « 128k », 4096 → « 4,1k ». */
export function shortTokens(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1000000) return `${shortNumber(value / 1000000)}M`;
  if (value >= 1000) return `${shortNumber(value / 1000)}k`;
  return String(Math.round(value));
}

/** 128000 → « 128 000 tokens » ; valeur absente → « non exposé ». */
export function formatTokens(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "non exposé";
  return `${INT_FORMAT.format(Math.round(value))} tokens`;
}

/**
 * La capacité `cap` est-elle réellement DÉCLARÉE par le fournisseur (booléen
 * explicite) ? Indispensable depuis que les capacités non déclarées sont
 * ABSENTES (et non plus `false`) : un `false` écrit veut dire « le fournisseur
 * dit non », un champ absent veut dire « on ne sait pas ».
 */
export function declaresCapability(model, cap) {
  const raw = model && typeof model === "object" ? model.capabilities : null;
  return !!raw && typeof raw === "object" && typeof raw[cap] === "boolean";
}

/**
 * Champs à pré-remplir à la sélection d'un modèle — RÈGLE DE PRÉSERVATION :
 * un champ que l'utilisateur a TOUCHÉ lui-même n'est jamais écrasé, et seuls
 * les champs RÉELLEMENT exposés par le fournisseur sont proposés (un champ
 * absent de `plan` ne doit pas être écrit).
 *
 * `touched` = `{ context, maxOut, vision }` (booléens).
 * Renvoie `{ contextWindow?, maxOutputTokens?, vision? }`.
 */
export function planPrefill(model, touched = {}) {
  const plan = {};
  if (!model || typeof model !== "object") return plan;
  const context = modelContextWindow(model);
  if (context !== undefined && touched.context !== true) plan.contextWindow = context;
  const maxOut = modelMaxOutput(model);
  if (maxOut !== undefined && touched.maxOut !== true) plan.maxOutputTokens = maxOut;
  const caps = modelCapabilities(model);
  if (declaresCapability(model, "vision") && touched.vision !== true) plan.vision = caps.vision;
  return plan;
}

/** Champs suivis par la règle de préservation du pré-remplissage. */
export const PREFILL_FIELDS = ["context", "maxOut", "vision"];

/** Deux valeurs de champ sont-elles identiques ? (`"8192"` ≡ `8192`, `true` ≡ `"true"`). */
function sameFieldValue(a, b) {
  if (a === undefined || b === undefined) return a === b;
  return String(a).trim() === String(b).trim();
}

/**
 * Suivi de la règle de préservation (CÔTÉ APPELANT : ce module ne touche pas au
 * DOM, il ne connaît que les valeurs qu'on lui déclare).
 *
 * `touched` = `{ context, maxOut, vision }` (lisible par `planPrefill`).
 *
 * RÈGLE : changer le modèle principal ne doit JAMAIS écraser une valeur saisie
 * à la main. On mémorise donc la dernière valeur ÉCRITE par le pré-remplissage
 * (`markAuto`) : au changement de modèle, la protection d'un champ ne tombe
 * que si le champ porte encore EXACTEMENT cette valeur — c'est-à-dire si
 * l'utilisateur ne l'a pas modifiée depuis.
 *
 * À l'ÉDITION d'un service, les valeurs affichées viennent de son
 * enregistrement : elles sont protégées d'emblée (elles décrivaient l'ancien
 * modèle). `seed()` permet de les déclarer « écrites par le système » pour
 * qu'un changement de modèle puisse les rafraîchir tant qu'elles n'ont pas été
 * retouchées.
 *
 * @param {{editing?: boolean}} [options] `editing` : formulaire d'édition
 * @returns {{touched: object, markTouched(f: string): void, markAuto(f: string, v: unknown): void,
 *            seed(values: object): void, releaseForModelChange(current?: object): object}}
 */
export function createPrefillTracker({ editing = false } = {}) {
  const protectedAtStart = editing === true;
  const touched = { context: protectedAtStart, maxOut: protectedAtStart, vision: protectedAtStart };
  const auto = { context: undefined, maxOut: undefined, vision: undefined };

  return {
    touched,
    /** L'utilisateur a saisi lui-même : le champ est protégé. */
    markTouched(field) {
      if (PREFILL_FIELDS.includes(field)) touched[field] = true;
    },
    /** Le pré-remplissage vient d'écrire `value` dans ce champ. */
    markAuto(field, value) {
      if (PREFILL_FIELDS.includes(field)) auto[field] = value;
    },
    /** Déclare des valeurs affichées comme écrites par le système (édition). */
    seed(values) {
      for (const field of PREFILL_FIELDS) {
        if (values && values[field] !== undefined) auto[field] = values[field];
      }
    },
    /**
     * Le modèle PRINCIPAL change : on ne lève la protection que des champs
     * restés sur la valeur automatique. `current` = valeurs affichées
     * maintenant (`{ context, maxOut, vision }`). Renvoie `touched` (muté).
     */
    releaseForModelChange(current = {}) {
      for (const field of PREFILL_FIELDS) {
        if (touched[field] !== true) continue; // déjà libre : rien à lever
        const autoValue = auto[field];
        touched[field] = autoValue === undefined || !sameFieldValue(current && current[field], autoValue);
      }
      return touched;
    },
  };
}

/**
 * Valeur RÉELLEMENT enregistrée dans le service : la saisie libre en cours
 * prime (elle n'était validée que par Entrée — un Tab, un clic ailleurs ou
 * « Enregistrer » la perdaient), puis le modèle sélectionné, puis le texte
 * retenu.
 */
export function pickerValue({ typed = "", selected = null, valueText = "" } = {}) {
  const free = String(typed == null ? "" : typed).trim();
  if (free !== "") return free;
  const selectedId = modelId(selected);
  if (selectedId !== "") return selectedId;
  return String(valueText == null ? "" : valueText).trim();
}

/** `true` si `planPrefill` propose au moins un champ. */
export function hasPrefill(plan) {
  return !!plan && (plan.contextWindow !== undefined || plan.maxOutputTokens !== undefined || plan.vision !== undefined);
}

/** Clé `localStorage` des récents — un fournisseur = une liste. */
export function recentsStorageKey(providerId) {
  const id = String(providerId == null ? "" : providerId).trim();
  return `switchy.recent-models.${id === "" ? "default" : id}`;
}

/** Combien de modèles récents on garde (ordre : le plus récent d'abord). */
export const RECENTS_LIMIT = 5;

/**
 * Lit les identifiants récents d'un fournisseur. `storage` est injecté
 * (`localStorage` en production) pour rester testable ; toute erreur (mode
 * privé, JSON illisible) rend une liste VIDE — jamais une exception.
 */
export function readRecentIds(storage, providerId) {
  if (!storage || typeof storage.getItem !== "function") return [];
  try {
    const raw = storage.getItem(recentsStorageKey(providerId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id) => typeof id === "string" && id !== "").slice(0, RECENTS_LIMIT);
  } catch {
    return [];
  }
}

/**
 * Enregistre `id` en tête des récents (dédoublonné, borné) et renvoie la
 * NOUVELLE liste. Une erreur d'écriture est silencieuse : les récents sont un
 * confort, jamais une condition de fonctionnement.
 */
export function rememberRecentId(storage, providerId, id) {
  const value = typeof id === "string" ? id.trim() : "";
  if (value === "") return readRecentIds(storage, providerId);
  const next = [value, ...readRecentIds(storage, providerId).filter((existing) => existing !== value)].slice(
    0,
    RECENTS_LIMIT,
  );
  if (storage && typeof storage.setItem === "function") {
    try {
      storage.setItem(recentsStorageKey(providerId), JSON.stringify(next));
    } catch {
      /* Quota / mode privé : on garde la liste en mémoire seulement. */
    }
  }
  return next;
}

/** `localStorage` du navigateur, ou `null` (indisponible : jamais d'exception). */
export function browserStorage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Icônes SVG inline (chaînes CONSTANTES — jamais de donnée distante). */
const ICONS = {
  search:
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="7.2" cy="7.2" r="4.2"/><path d="M10.3 10.3 13.8 13.8"/></svg>',
  close:
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  check:
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.8 8.4 6.2 11.8 13.2 4.4"/></svg>',
  eye: '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.6 8S4 4.1 8 4.1 14.4 8 14.4 8 12 11.9 8 11.9 1.6 8 1.6 8Z"/><circle cx="8" cy="8" r="1.9"/></svg>',
  tools:
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 2.2H5.1a1.4 1.4 0 0 0-1.4 1.4v2.1A1.5 1.5 0 0 1 2.2 7.5a1.5 1.5 0 0 1 1.5 1.8v2.1a1.4 1.4 0 0 0 1.4 1.4h1.1"/><path d="M9.8 2.2h1.1a1.4 1.4 0 0 1 1.4 1.4v2.1a1.5 1.5 0 0 0 1.5 1.8 1.5 1.5 0 0 0-1.5 1.8v2.1a1.4 1.4 0 0 1-1.4 1.4H9.8"/></svg>',
  bulb: '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2a4 4 0 0 0-2.3 7.3c.4.3.6.7.6 1.1v.3h3.4v-.3c0-.4.2-.8.6-1.1A4 4 0 0 0 8 2Z"/><path d="M6.6 13.1h2.8"/></svg>',
  up: '<svg viewBox="0 0 16 16" width="8" height="8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3.5"/><path d="M4 7.5 8 3.5l4 4"/></svg>',
  down: '<svg viewBox="0 0 16 16" width="8" height="8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v9.5"/><path d="M4 8.5 8 12.5l4-4"/></svg>',
};

// ───────────────────────────────────────────────────────────────────────────
// 2. Composant DOM
// ───────────────────────────────────────────────────────────────────────────

let pickerSeq = 0;
/** Sélecteur actuellement OUVERT (un seul à la fois : la modale reste lisible). */
let openInstance = null;
/**
 * Le clic « hors du composant » est écouté UNE SEULE FOIS sur `document` (et
 * non par instance) : les lignes d'étapes sont reconstruites à chaque
 * déplacement, un écouteur par instance s'accumulerait sans fin.
 */
let outsideClickBound = false;

/** Hauteur d'un en-tête de groupe collant (défilement au clavier). */
const GROUP_HEAD_HEIGHT = 26;

/**
 * Compose un élément. `html` est RÉSERVÉ aux SVG constants ci-dessus.
 */
function el(tag, options = {}, ...children) {
  const node = document.createElement(tag);
  if (options.class) node.className = options.class;
  if (options.text !== undefined) node.textContent = String(options.text);
  if (options.value !== undefined) node.value = String(options.value);
  if (options.html !== undefined) node.innerHTML = options.html; // constantes only
  if (options.attrs) for (const [key, value] of Object.entries(options.attrs)) node.setAttribute(key, String(value));
  for (const child of children) if (child !== null && child !== undefined) node.append(child);
  return node;
}

/** Écrit `text` dans `parent` en entourant les correspondances de `<mark>`. */
function fillHighlighted(parent, text, query) {
  const source = String(text == null ? "" : text);
  const ranges = highlightRanges(source, query);
  if (ranges.length === 0) {
    parent.textContent = source;
    return;
  }
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start < cursor) continue;
    if (start > cursor) parent.append(document.createTextNode(source.slice(cursor, start)));
    parent.append(el("mark", { text: source.slice(start, end) }));
    cursor = end;
  }
  if (cursor < source.length) parent.append(document.createTextNode(source.slice(cursor)));
}

/** Copie best-effort (presse-papiers moderne, repli `execCommand`). */
async function copyToClipboard(text) {
  const value = String(text == null ? "" : text);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      /* Contexte non sécurisé / permission refusée : repli ci-dessous. */
    }
  }
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * Crée un sélecteur de modèle.
 *
 * @param {object} options
 * @param {string} [options.providerId]     fournisseur initial (la liste en dépend)
 * @param {string} [options.value]          identifiant de modèle initial (édition)
 * @param {string} [options.label]          libellé du champ (aria-label + label)
 * @param {function} [options.providerLabel] `(providerId) => string` — libellé humain
 * @param {function} options.loadModels     `(providerId, force) => Promise<model[]>` (obligatoire)
 * @param {function} [options.onSelect]     `(model)` — sélection dans la liste
 * @param {function} [options.onCommit]     `(id)` — saisie libre validée
 * @param {function} [options.storage]      `() => Storage|null` (défaut : localStorage)
 * @returns {object} API du composant
 */
export function createModelPicker(options = {}) {
  if (typeof options.loadModels !== "function") {
    throw new TypeError("createModelPicker: `loadModels(providerId, force)` est obligatoire");
  }

  pickerSeq += 1;
  const uid = `mp${pickerSeq}`;
  const storageOf = typeof options.storage === "function" ? options.storage : browserStorage;
  const fieldLabel = options.label || "Modèle";

  const state = {
    providerId: options.providerId ? String(options.providerId) : "",
    models: [],
    loading: false,
    error: "",
    query: "",
    caps: new Set(),
    sort: "ctx",
    selected: null,
    valueText: options.value ? String(options.value) : "",
    open: false,
    activeIndex: -1,
    options: [], // [{ el, model, id }]
    /**
     * SAISIE LIBRE affichée : le texte tapé ne correspond à AUCUN modèle de la
     * liste (l'option « Utiliser « … » » est proposée). Seul cet état autorise
     * à prendre le texte comme identifiant — une recherche partielle (« claude »)
     * ne doit jamais devenir un modèle enregistré.
     */
    freeEntry: false,
    highlighted: null,
  };

  // ── Construction de la coquille (une seule fois) ──────────────────────
  const root = el("div", { class: "model-picker", attrs: { "data-open": "false" } });
  const grid = el("div", { class: "mp-grid" });

  const input = el("input", {
    class: "mp-input",
    attrs: {
      type: "text",
      id: `${uid}-input`,
      role: "combobox",
      "aria-expanded": "false",
      "aria-controls": `${uid}-list`,
      "aria-autocomplete": "list",
      "aria-labelledby": `${uid}-label`,
      autocomplete: "off",
      spellcheck: "false",
      placeholder: "Rechercher un modèle…",
    },
  });

  const clearBtn = el("button", {
    class: "mp-clear",
    html: ICONS.close,
    attrs: {
      type: "button",
      "aria-label": "Effacer le modèle sélectionné",
      title: "Effacer le modèle sélectionné",
      hidden: "hidden",
    },
  });

  const inputWrap = el(
    "div",
    { class: "mp-inputwrap" },
    el("span", { class: "mp-icon", html: ICONS.search, attrs: { "aria-hidden": "true" } }),
    input,
    clearBtn,
  );

  const chipButtons = [
    { cap: "", label: "Tous", icon: "" },
    { cap: "vision", label: "Vision", icon: ICONS.eye },
    { cap: "tools", label: "Outils", icon: ICONS.tools },
    { cap: "thinking", label: "Réflexion", icon: ICONS.bulb },
  ].map(({ cap, label, icon }) => {
    const btn = el("button", {
      class: "chip",
      text: icon === "" ? label : undefined,
      attrs: { type: "button", "aria-pressed": cap === "" ? "true" : "false", "data-cap": cap },
    });
    if (icon !== "") {
      btn.append(el("span", { class: "chip-icon", html: icon, attrs: { "aria-hidden": "true" } }));
      btn.append(document.createTextNode(label));
    }
    btn.dataset.cap = cap;
    return btn;
  });

  const sortSelect = el("select", { class: "mp-sort-select", attrs: { id: `${uid}-sort` } });
  for (const [value, label] of [
    ["ctx", "Contexte ↓"],
    ["name", "Nom A→Z"],
    ["family", "Famille"],
  ]) {
    sortSelect.append(el("option", { text: label, value }));
  }
  sortSelect.value = "ctx";

  const countEl = el("span", { class: "mp-count", attrs: { "aria-live": "polite" } });
  const metaBar = el(
    "div",
    { class: "mp-meta" },
    countEl,
    el(
      "span",
      { class: "mp-keys", attrs: { "aria-hidden": "true" } },
      el("span", { class: "kbd", html: ICONS.up }),
      el("span", { class: "kbd", html: ICONS.down }),
      " parcourir · ",
      el("span", { class: "kbd", text: "Entrée" }),
      " choisir · ",
      el("span", { class: "kbd", text: "Échap" }),
      " fermer",
    ),
  );

  const listBox = el("div", {
    class: "mp-list",
    attrs: { id: `${uid}-list`, role: "listbox", "aria-label": `${fieldLabel} — modèles du fournisseur` },
  });
  const fade = el("div", { class: "mp-fade", attrs: { "aria-hidden": "true" } });

  const panel = el(
    "div",
    { class: "mp-panel", attrs: { hidden: "hidden" } },
    el(
      "div",
      { class: "mp-bar" },
      el("div", { class: "mp-chips", attrs: { role: "group", "aria-label": "Filtres de capacités" } }, ...chipButtons),
      el("label", { class: "mp-sort", attrs: { for: `${uid}-sort` } }, "tri ", sortSelect),
    ),
    metaBar,
    el("div", { class: "mp-listwrap" }, listBox, fade),
  );

  const field = el(
    "div",
    { class: "mp-field" },
    el("label", { class: "mp-label", text: fieldLabel, attrs: { id: `${uid}-label`, for: `${uid}-input` } }),
    inputWrap,
    panel,
  );

  // Panneau de détail : structure PERSISTANTE (le bouton « Copier » n'est jamais
  // détruit par un re-rendu — un clic en deux temps ne perd pas sa cible).
  const detailName = el("h3", { class: "mp-dname" });
  const detailProvider = el("p", { class: "mp-dprov" });
  const detailCode = el("code");
  const copyBtn = el("button", { class: "mp-copy-btn", text: "Copier", attrs: { type: "button" } });
  const detailCtx = el("dd");
  const detailOut = el("dd");
  const detailFamily = el("dd");
  const detailBadges = el("div", { class: "mp-dbadges" });
  const detailNote = el("p", { class: "mp-dnote" });
  const detailBody = el(
    "div",
    { class: "mp-detail-body" },
    detailName,
    detailProvider,
    el("div", { class: "mp-copy" }, detailCode, copyBtn),
    el(
      "dl",
      { class: "mp-kv" },
      el("dt", { text: "Contexte" }),
      detailCtx,
      el("dt", { text: "Sortie max" }),
      detailOut,
      el("dt", { text: "Famille" }),
      detailFamily,
    ),
    detailBadges,
    detailNote,
  );
  const detailEmpty = el("div", {
    class: "mp-detail-empty",
    text: "Survolez un modèle (ou parcourez au clavier) pour voir son identifiant complet et ses capacités.",
  });
  const detailSource = el("span", { text: "survol / clavier" });
  const detailPanel = el(
    "aside",
    { class: "mp-detail", attrs: { "aria-label": "Détail du modèle" } },
    el("div", { class: "mp-detail-h" }, el("span", { text: "Détail du modèle" }), detailSource),
    detailBody,
    detailEmpty,
  );

  grid.append(field, detailPanel);
  root.append(grid);

  // ── État rendu ────────────────────────────────────────────────────────
  /**
   * `input.focus()` déclenche `focus` SYNCHRONEMENT : sans ce drapeau, un focus
   * PROGRAMMATIQUE (après sélection, Échap, effacement) rouvrirait le panneau
   * que l'on vient de fermer.
   */
  let suppressFocusOpen = false;
  function focusInput() {
    suppressFocusOpen = true;
    input.focus();
    suppressFocusOpen = false;
  }

  function providerName() {
    const id = state.providerId;
    if (!id) return "ce fournisseur";
    if (typeof options.providerLabel === "function") {
      try {
        const label = options.providerLabel(id);
        if (label) return String(label);
      } catch {
        /* libellé indisponible : repli sur l'identifiant */
      }
    }
    return id;
  }

  function updatePlaceholder() {
    const total = state.models.length;
    if (state.loading && total === 0) {
      input.placeholder = "Interrogation du fournisseur…";
    } else if (state.error) {
      input.placeholder = "Liste indisponible — saisissez l'identifiant";
    } else if (total > 0) {
      input.placeholder = `Rechercher parmi ${total} modèle${total > 1 ? "s" : ""}…`;
    } else {
      input.placeholder = "Rechercher un modèle…";
    }
  }

  /** Affiche la valeur « fermée » : libellé si le modèle est connu, sinon l'id. */
  function renderClosedValue() {
    const selected = state.selected;
    if (selected) {
      input.value = modelLabel(selected);
      input.classList.add("is-selected");
    } else {
      input.value = state.valueText;
      input.classList.remove("is-selected");
    }
    clearBtn.hidden = state.valueText === "";
  }

  /** Modèles récents RÉSOLUS (un id disparu du fournisseur n'est pas affiché). */
  function recentModels() {
    const ids = readRecentIds(storageOf(), state.providerId);
    const byId = new Map(state.models.map((m) => [modelId(m), m]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  function optionTags(model) {
    const tags = [];
    const context = modelContextWindow(model);
    if (context !== undefined) {
      tags.push(
        el("span", {
          class: "tag",
          text: shortTokens(context),
          attrs: { title: `contexte : ${formatTokens(context)}` },
        }),
      );
    }
    const maxOut = modelMaxOutput(model);
    if (maxOut !== undefined) {
      tags.push(
        el("span", {
          class: "tag tag--out",
          text: shortTokens(maxOut),
          attrs: { title: `sortie max : ${formatTokens(maxOut)}` },
        }),
      );
    }
    const caps = modelCapabilities(model);
    // Un badge par capacité RÉELLEMENT DÉCLARÉE (un champ absent = « inconnu »,
    // pas « non ») : les icônes ne mentent donc jamais sur le fournisseur.
    if (declaresCapability(model, "vision") && caps.vision) tags.push(el("span", { class: "tag tag--ic", html: ICONS.eye, attrs: { title: "vision : oui", "aria-hidden": "true" } }));
    if (declaresCapability(model, "tools") && caps.tools) tags.push(el("span", { class: "tag tag--ic", html: ICONS.tools, attrs: { title: "outils : oui", "aria-hidden": "true" } }));
    if (declaresCapability(model, "thinking") && caps.thinking) tags.push(el("span", { class: "tag tag--ic", html: ICONS.bulb, attrs: { title: "réflexion : oui", "aria-hidden": "true" } }));
    return el("span", { class: "mp-tags" }, ...tags);
  }

  function buildOption(entry, index) {
    const { model, free } = entry;
    const id = free ? "" : modelId(model);
    const option = el("div", {
      class: `mp-opt${free ? " mp-opt--free" : ""}`,
      attrs: {
        role: "option",
        id: `${uid}-opt-${index}`,
        "aria-selected": "false",
        "data-index": String(index),
      },
    });
    if (id !== "") option.dataset.id = id;
    option.append(el("span", { class: "mp-check", html: ICONS.check, attrs: { "aria-hidden": "true" } }));

    const main = el("span", { class: "mp-main" });
    const name = el("span", { class: "mp-name" });
    const sub = el("span", { class: "mp-id" });
    if (free) {
      fillHighlighted(name, `Utiliser « ${state.query.trim()} »`, state.query);
      sub.textContent = "saisie libre — ce modèle n'est pas dans la liste";
      option.setAttribute("aria-label", `Utiliser le texte saisi : ${state.query.trim()}`);
    } else {
      fillHighlighted(name, modelLabel(model), state.query);
      fillHighlighted(sub, id, state.query);
      option.setAttribute("aria-label", `${modelLabel(model)} — ${id}`);
    }
    main.append(name, sub);
    option.append(main, free ? el("span", { class: "mp-tags" }) : optionTags(model));
    return { el: option, model, free };
  }

  function emptyState() {
    const wrapper = el("div", { class: "mp-empty" });
    const shown = state.query.trim();
    if (state.error) {
      wrapper.append(el("strong", { text: "Liste indisponible" }), document.createTextNode(` — ${state.error}`));
      wrapper.append(document.createElement("br"));
      wrapper.append(el("span", { text: "Vous pouvez saisir l'identifiant du modèle à la main, puis Entrée." }));
      return wrapper;
    }
    if (state.loading) {
      wrapper.append(el("span", { text: "Interrogation du fournisseur…" }));
      return wrapper;
    }
    wrapper.append(
      document.createTextNode("Aucun modèle ne correspond à « "),
      el("strong", { text: shown === "" ? "ce filtre" : shown }),
      document.createTextNode(" »."),
    );
    wrapper.append(document.createElement("br"));
    const reset = el("button", { class: "btn mp-reset", text: "Effacer la recherche", attrs: { type: "button" } });
    reset.addEventListener("click", () => {
      state.query = "";
      state.caps.clear();
      input.value = "";
      render();
      setActive(0, true);
      focusInput();
    });
    wrapper.append(reset);
    return wrapper;
  }

  function render() {
    const filtered = filterModels(state.models, { query: state.query, caps: state.caps });
    // « Saisie libre » : aucun modèle ne correspond au texte tapé (ni pendant un
    // chargement, ni sur une recherche partielle).
    state.freeEntry = !state.loading && state.query.trim() !== "" && filtered.length === 0;
    const pinned = state.query.trim() === "" && state.caps.size === 0 ? recentModels() : [];
    const groups = groupModels(filtered, state.sort, pinned);

    listBox.replaceChildren();
    state.options = [];
    state.activeIndex = -1;

    if (filtered.length === 0) {
      listBox.append(emptyState());
      // Saisie libre : la liste vide ne doit pas interdire un identifiant absent.
      if (state.freeEntry && !state.error) {
        const entry = { model: { id: state.query.trim(), label: state.query.trim() }, free: true };
        const built = buildOption(entry, 0);
        listBox.append(built.el);
        state.options.push(built);
      }
    } else {
      let index = 0;
      groups.forEach((group, groupIndex) => {
        if (group.items.length === 0) return;
        if (group.label !== "") {
          const headId = `${uid}-group-${groupIndex}`;
          const head = el("div", { class: "mp-group-h", attrs: { id: headId, "aria-hidden": "true" } });
          head.append(el("span", { text: group.label }), el("span", { class: "mp-group-n", text: String(group.items.length) }));
          const section = el("div", { class: "mp-group", attrs: { role: "group", "aria-labelledby": headId } }, head);
          for (const model of group.items) {
            const built = buildOption({ model, free: false }, index);
            section.append(built.el);
            state.options.push(built);
            index += 1;
          }
          listBox.append(section);
        } else {
          for (const model of group.items) {
            const built = buildOption({ model, free: false }, index);
            listBox.append(built.el);
            state.options.push(built);
            index += 1;
          }
        }
      });
    }

    syncSelectionFlags();

    const filteredActive = state.query.trim() !== "" || state.caps.size > 0;
    const total = state.models.length;
    if (state.error) countEl.textContent = "0 modèle";
    else if (filteredActive) {
      countEl.textContent = `${filtered.length} résultat${filtered.length > 1 ? "s" : ""} sur ${total}`;
    } else {
      countEl.textContent = `${total} modèle${total > 1 ? "s" : ""}`;
    }

    for (const chip of chipButtons) {
      const cap = chip.dataset.cap || "";
      const pressed = cap === "" ? state.caps.size === 0 : state.caps.has(cap);
      chip.setAttribute("aria-pressed", pressed ? "true" : "false");
    }

    updatePlaceholder();
    updateFade();
    showDetail(state.highlighted);
  }

  /** Marque les options sélectionnées (`aria-selected` + classe). */
  function syncSelectionFlags() {
    const selectedId = state.valueText;
    for (const option of state.options) {
      const isSelected = !option.free && selectedId !== "" && modelId(option.model) === selectedId;
      option.el.classList.toggle("is-selected", isSelected);
      option.el.setAttribute("aria-selected", isSelected ? "true" : "false");
    }
  }

  function updateFade() {
    fade.hidden = listBox.scrollHeight - listBox.clientHeight <= 2 || listBox.scrollTop + listBox.clientHeight >= listBox.scrollHeight - 2;
  }

  function setActive(index, shouldScroll) {
    if (state.options.length === 0) {
      state.activeIndex = -1;
      input.removeAttribute("aria-activedescendant");
      showDetail(null);
      return;
    }
    if (state.activeIndex >= 0 && state.options[state.activeIndex]) {
      state.options[state.activeIndex].el.classList.remove("is-active");
    }
    const clamped = Math.max(0, Math.min(index, state.options.length - 1));
    state.activeIndex = clamped;
    const option = state.options[clamped];
    option.el.classList.add("is-active");
    input.setAttribute("aria-activedescendant", option.el.id);
    showDetail(option.free ? null : option.model);
    if (shouldScroll) {
      const rect = option.el.getBoundingClientRect();
      const listRect = listBox.getBoundingClientRect();
      if (rect.top < listRect.top + GROUP_HEAD_HEIGHT) listBox.scrollTop -= listRect.top + GROUP_HEAD_HEIGHT - rect.top;
      else if (rect.bottom > listRect.bottom) listBox.scrollTop += rect.bottom - listRect.bottom;
    }
  }

  // ── Panneau de détail ─────────────────────────────────────────────────
  function fillBadges(model) {
    detailBadges.replaceChildren();
    if (!model) return;
    const caps = modelCapabilities(model);
    const badge = (icon, label, cap, on) => {
      const known = declaresCapability(model, cap);
      const node = el("span", { class: `mp-badge ${known && on ? "mp-badge--on" : "mp-badge--off"}` });
      node.innerHTML = icon; // SVG constant
      node.append(document.createTextNode(`${label} : ${known ? (on ? "oui" : "non") : "non exposé"}`));
      return node;
    };
    detailBadges.append(badge(ICONS.eye, "vision", "vision", caps.vision));
    detailBadges.append(badge(ICONS.tools, "outils", "tools", caps.tools));
    detailBadges.append(badge(ICONS.bulb, "réflexion", "thinking", caps.thinking));
  }

  function showDetail(model) {
    state.highlighted = model || null;
    const has = !!model;
    detailBody.hidden = !has;
    detailEmpty.hidden = has;
    if (!has) {
      detailSource.textContent = "survol / clavier";
      return;
    }
    const isSelected = state.valueText !== "" && modelId(model) === state.valueText;
    detailSource.textContent = isSelected ? "sélectionné" : "survol / clavier";
    detailName.textContent = modelLabel(model);
    detailProvider.textContent = `${providerName()} · famille ${modelFamily(model)}`;
    detailCode.textContent = modelId(model);
    detailCode.setAttribute("title", modelId(model));
    copyBtn.dataset.id = modelId(model);
    detailCtx.textContent = formatTokens(modelContextWindow(model));
    detailOut.textContent = formatTokens(modelMaxOutput(model));
    detailFamily.textContent = modelFamily(model);
    fillBadges(model);
    detailNote.textContent = model.capabilities
      ? `Valeurs déclarées par ${providerName()} — elles pré-remplissent le service à la sélection.`
      : `Ce fournisseur n'expose pas les capacités de ses modèles — contexte et sortie max restent à saisir.`;
  }

  // ── Ouverture / fermeture ─────────────────────────────────────────────
  function openPanel() {
    if (state.open) return;
    if (openInstance && openInstance !== api) openInstance.close(false);
    openInstance = api;
    state.open = true;
    state.query = "";
    input.value = "";
    input.classList.remove("is-selected");
    panel.hidden = false;
    root.setAttribute("data-open", "true");
    input.setAttribute("aria-expanded", "true");
    void reloadIfNeeded();
    render();
    const selectedIndex = state.valueText === "" ? -1 : state.options.findIndex((option) => !option.free && modelId(option.model) === state.valueText);
    setActive(selectedIndex >= 0 ? selectedIndex : 0, true);
  }

  function closePanel(refocus) {
    if (!state.open) return;
    // Saisie libre en cours : elle est VALIDÉE ici. Le texte tapé n'était validé
    // que par Entrée — un Tab, un clic ailleurs ou « Enregistrer » le perdaient
    // et l'ANCIEN modèle était enregistré. ⚠️ Uniquement en SAISIE LIBRE : un
    // texte de RECHERCHE (« claude ») ne devient jamais un identifiant.
    const typed = state.freeEntry ? state.query.trim() : "";
    state.open = false;
    state.query = "";
    state.freeEntry = false;
    panel.hidden = true;
    root.setAttribute("data-open", "false");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    if (state.options[state.activeIndex]) state.options[state.activeIndex].el.classList.remove("is-active");
    state.activeIndex = -1;
    if (typed !== "") commitFreeText(typed);
    renderClosedValue();
    showDetail(state.selected);
    if (openInstance === api) openInstance = null;
    if (refocus) focusInput();
  }

  /**
   * Retient un identifiant saisi à la main (modèle absent de la liste).
   * Renvoie `true` si la valeur a changé (donc si l'appelant doit être notifié).
   */
  function commitFreeText(rawValue) {
    const value = String(rawValue == null ? "" : rawValue).trim();
    if (value === "" || value === state.valueText) return false;
    state.valueText = value;
    state.selected = state.models.find((m) => modelId(m) === value) || null;
    rememberRecentId(storageOf(), state.providerId, value);
    if (typeof options.onCommit === "function") options.onCommit(value);
    else if (state.selected && typeof options.onSelect === "function") options.onSelect(state.selected);
    return true;
  }

  /** Sélectionne un modèle de la liste (ou valide un texte libre). */
  function selectModel(entry) {
    if (entry.free) {
      selectFreeText(entry.model.id);
      return;
    }
    // La recherche en cours ne doit pas être reprise comme saisie libre par
    // `closePanel` : c'est le modèle CLIQUÉ qui gagne.
    state.query = "";
    state.selected = entry.model;
    state.valueText = modelId(entry.model);
    rememberRecentId(storageOf(), state.providerId, state.valueText);
    closePanel(false);
    renderClosedValue();
    showDetail(state.selected);
    if (typeof options.onSelect === "function") options.onSelect(entry.model);
    focusInput();
  }

  /** Valide un identifiant saisi à la main (modèle absent de la liste). */
  function selectFreeText(rawValue) {
    state.query = ""; // déjà retenu par `commitFreeText` ci-dessous
    commitFreeText(rawValue);
    closePanel(false);
    renderClosedValue();
    showDetail(state.selected);
    focusInput();
  }

  function clearSelection() {
    state.selected = null;
    state.valueText = "";
    renderClosedValue();
    showDetail(null);
    if (!state.open) openPanel();
    else {
      state.query = "";
      input.value = "";
      render();
      setActive(0, true);
    }
    if (typeof options.onCommit === "function") options.onCommit("");
    focusInput();
  }

  // ── Chargement ────────────────────────────────────────────────────────
  let loadToken = 0;
  async function reload(force) {
    const token = (loadToken += 1);
    if (!state.providerId) {
      state.models = [];
      state.loading = false;
      state.error = "";
      if (state.open) render();
      else updatePlaceholder();
      return;
    }
    state.loading = true;
    state.error = "";
    if (state.open) render();
    else updatePlaceholder();
    try {
      const models = await options.loadModels(state.providerId, force === true);
      if (token !== loadToken) return; // réponse d'un fournisseur déjà quitté
      state.models = (Array.isArray(models) ? models : []).filter((m) => modelId(m) !== "");
      state.selected = state.models.find((m) => modelId(m) === state.valueText) || null;
    } catch (err) {
      if (token !== loadToken) return;
      state.models = [];
      state.selected = null;
      state.highlighted = null;
      state.error = (err && err.message) || "Fournisseur injoignable.";
    } finally {
      if (token === loadToken) {
        state.loading = false;
        if (state.open) render();
        else {
          updatePlaceholder();
          renderClosedValue();
        }
      }
    }
  }

  function reloadIfNeeded() {
    if (state.models.length > 0 || state.loading) return Promise.resolve();
    return reload(false);
  }

  // ── Écouteurs ─────────────────────────────────────────────────────────
  input.addEventListener("focus", () => {
    if (suppressFocusOpen) return;
    if (!state.open) openPanel();
  });
  input.addEventListener("click", () => {
    if (!state.open) openPanel();
  });

  input.addEventListener("input", () => {
    if (!state.open) openPanel();
    state.query = input.value;
    input.classList.remove("is-selected");
    render();
    setActive(0, true);
  });

  input.addEventListener("keydown", (event) => {
    const key = event.key;
    if (key === "ArrowDown") {
      event.preventDefault();
      if (!state.open) {
        openPanel();
        return;
      }
      setActive(state.activeIndex + 1, true);
    } else if (key === "ArrowUp") {
      event.preventDefault();
      if (!state.open) {
        openPanel();
        return;
      }
      setActive(state.activeIndex - 1, true);
    } else if (key === "Home" && state.open) {
      event.preventDefault();
      setActive(0, true);
    } else if (key === "End" && state.open) {
      event.preventDefault();
      setActive(state.options.length - 1, true);
    } else if (key === "Enter") {
      event.preventDefault();
      if (!state.open) return;
      const option = state.activeIndex >= 0 ? state.options[state.activeIndex] : undefined;
      // Aucune option (liste vide : chargement / erreur) → `closePanel` VALIDE la
      // saisie libre, et le focus reste dans le champ.
      if (option) selectModel(option);
      else closePanel(true);
    } else if (key === "Escape") {
      if (state.open) {
        // ⚠️ La modale écoute Échap sur `document` : sans stopPropagation, la
        // fermeture du panneau fermerait AUSSI la modale (et perdrait la saisie).
        event.preventDefault();
        event.stopPropagation();
        closePanel(true);
      }
    } else if (key === "Tab") {
      // ⚠️ Tab VALIDE la saisie libre (via `closePanel`) avant de quitter le
      // champ : sans cela le texte tapé était perdu et l'ancien modèle gardé.
      closePanel(false);
    }
  });

  /**
   * Échap est écouté sur le COMPOSANT ENTIER, pas seulement sur l'input : après
   * un clic sur le `<select>` de tri ou sur « Copier », le focus a quitté le
   * champ et l'événement remonterait jusqu'à `document` — la MODALE se fermerait.
   * (`stopPropagation` dans le gestionnaire de l'input empêche le doublon.)
   */
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !state.open) return;
    event.preventDefault();
    event.stopPropagation();
    closePanel(true);
  });

  // Clic hors du composant : on referme sans voler le focus. Le panneau de
  // détail fait PARTIE du composant (bouton « Copier »).
  if (!outsideClickBound && typeof document !== "undefined") {
    outsideClickBound = true;
    document.addEventListener("mousedown", (event) => {
      if (!openInstance) return;
      if (openInstance.contains(event.target)) return;
      openInstance.close(false);
    });
  }

  listBox.addEventListener("mousemove", (event) => {
    const option = event.target.closest ? event.target.closest(".mp-opt") : null;
    if (!option) return;
    const index = Number(option.dataset.index);
    if (Number.isInteger(index) && index !== state.activeIndex) setActive(index, false);
  });

  listBox.addEventListener("click", (event) => {
    const option = event.target.closest ? event.target.closest(".mp-opt") : null;
    if (!option) return;
    const index = Number(option.dataset.index);
    const entry = state.options[index];
    if (entry) selectModel(entry);
  });

  listBox.addEventListener("scroll", updateFade);

  clearBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    clearSelection();
  });

  for (const chip of chipButtons) {
    chip.addEventListener("click", () => {
      const cap = chip.dataset.cap || "";
      if (cap === "") state.caps.clear();
      else if (state.caps.has(cap)) state.caps.delete(cap);
      else state.caps.add(cap);
      if (!state.open) openPanel();
      render();
      setActive(0, true);
      focusInput();
    });
  }

  sortSelect.addEventListener("change", () => {
    state.sort = sortSelect.value;
    render();
    setActive(0, true);
  });

  copyBtn.addEventListener("click", async () => {
    const id = copyBtn.dataset.id || "";
    const ok = await copyToClipboard(id);
    copyBtn.textContent = ok ? "Copié" : "Copie refusée";
    copyBtn.classList.toggle("is-done", ok);
    setTimeout(() => {
      copyBtn.textContent = "Copier";
      copyBtn.classList.remove("is-done");
    }, 1400);
  });

  // ── API publique ──────────────────────────────────────────────────────
  const api = {
    root,
    /** `true` si `node` appartient au composant (fermeture au clic extérieur). */
    contains(node) {
      return !!node && root.contains(node);
    },
    /**
     * Identifiant (ou texte libre) réellement enregistré dans le service.
     * ⚠️ Une SAISIE LIBRE non encore validée (panneau ouvert, aucune
     * correspondance) est lue ici : un « Enregistrer » direct ne doit pas garder
     * l'ancien modèle. Un simple texte de RECHERCHE, lui, n'est jamais pris.
     */
    getValue() {
      return pickerValue({
        typed: state.open && state.freeEntry ? state.query : "",
        selected: state.selected,
        valueText: state.valueText,
      });
    },
    /** Modèle sélectionné (objet complet), ou `null` si saisie libre / vide. */
    getSelected() {
      return state.selected;
    },
    setValue(value) {
      state.valueText = value == null ? "" : String(value);
      state.selected = state.models.find((m) => modelId(m) === state.valueText) || null;
      if (state.open) render();
      else renderClosedValue();
      showDetail(state.selected);
    },
    setProvider(providerId) {
      const next = providerId == null ? "" : String(providerId);
      if (next === state.providerId) return;
      state.providerId = next;
      state.models = [];
      state.error = "";
      state.loading = false;
      state.selected = null;
      // ⚠️ La valeur TEXTE appartenait à l'ANCIEN fournisseur : la conserver
      // ferait enregistrer un service (fournisseur B, modèle de A).
      state.valueText = "";
      state.query = "";
      // Le détail affiché appartenait à l'ancien fournisseur : jamais de
      // métadonnées périmées à l'écran.
      state.highlighted = null;
      input.value = "";
      input.classList.remove("is-selected");
      if (state.open) {
        render();
        setActive(0, true);
      } else {
        renderClosedValue();
        showDetail(null);
      }
      void reload(false);
    },
    reload(force) {
      return reload(force === true);
    },
    open() {
      openPanel();
    },
    close() {
      closePanel(false);
    },
    destroy() {
      if (openInstance === api) openInstance = null;
      root.remove();
    },
  };

  renderClosedValue();
  updatePlaceholder();
  void reload(false);

  return api;
}
