/**
 * Sélecteur de modèle — vérifications STATIQUES de l'interface (aucun
 * navigateur, aucun réseau) :
 *
 *  - `public/model-picker.js` est servi et porte le motif ARIA « combobox »
 *    complet (rôles, `aria-expanded`, `aria-activedescendant`, `aria-live`) ;
 *  - le composant n'est PAS ajouté à `index.html` (import ESM depuis `app.js` :
 *    l'ordre des <script type="module"> y est verrouillé) ;
 *  - `app.js` a bien remplacé l'ancien `<input list>` + `<datalist>` ;
 *  - le surlignage ne construit jamais de HTML à partir de données distantes
 *    (aucune donnée fournisseur passée à `innerHTML`) ;
 *  - la feuille de style n'utilise que les alias `--switchy-*` (aucune variable
 *    du mockup, aucun contournement des 14 presets de thème).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { makeTestEnv, type TestEnv } from "./helpers.js";

let env: TestEnv;
let picker: string;

beforeEach(async () => {
  env = makeTestEnv();
  picker = (await request(env.app).get("/model-picker.js")).text;
});

afterEach(() => env.cleanup());

describe("module servi", () => {
  it("GET /model-picker.js → 200 javascript", async () => {
    const res = await request(env.app).get("/model-picker.js");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^(text|application)\/javascript\b/);
    expect(res.text).toContain("createModelPicker");
  });

  it("index.html ne référence PAS le module (import ESM depuis app.js)", async () => {
    const html = (await request(env.app).get("/")).text;
    expect(html).not.toContain("model-picker");
    // L'ordre des modules reste celui qui est verrouillé par ui-holaf-vendor.test.ts.
    expect(html).toContain('type="module" src="app.js"');
  });

  it("app.js importe le module et branche la combobox", async () => {
    const js = (await request(env.app).get("/app.js")).text;
    expect(js).toContain('from "./model-picker.js"');
    expect(js).toContain("createModelPicker(");
    expect(js).toContain("planPrefill(");
  });
});

describe("ancien sélecteur supprimé", () => {
  it("plus de `<input list>` + `<datalist>` ni de fonctions mortes", async () => {
    const js = (await request(env.app).get("/app.js")).text;
    expect(js).not.toContain("modelInputWithSuggestions");
    expect(js).not.toContain("modelCombo");
    expect(js).not.toContain("datalist");
    expect(js).not.toContain('"list"');
  });

  it("styles.css ne porte plus les règles du combobox retiré", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    expect(css).not.toContain(".model-combo");
    // `.model-status` reste : la ligne d'état du formulaire l'utilise toujours.
    expect(css).toContain(".model-status");
  });
});

describe("accessibilité du composant", () => {
  it("combobox ARIA complète sur le champ", () => {
    expect(picker).toContain('role: "combobox"');
    expect(picker).toContain('"aria-expanded"');
    expect(picker).toContain('"aria-controls"');
    expect(picker).toContain('"aria-autocomplete": "list"');
    expect(picker).toContain('"aria-labelledby"');
    expect(picker).toContain("aria-activedescendant");
  });

  it("liste : listbox + options + groupes étiquetés", () => {
    expect(picker).toContain('role: "listbox"');
    expect(picker).toContain('role: "option"');
    expect(picker).toContain('"aria-selected"');
    expect(picker).toContain('role: "group"');
    expect(picker).toContain('"aria-labelledby"');
    expect(picker).toContain('"aria-hidden": "true"');
  });

  it("chips en aria-pressed et compteur en aria-live", () => {
    expect(picker).toContain('"aria-pressed"');
    expect(picker).toContain('"aria-live": "polite"');
  });

  it("clavier complet : flèches, Home/End, Entrée, Échap (stopPropagation), Tab", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape", "Tab"]) {
      expect(picker).toContain(key);
    }
    // Échap ne doit JAMAIS fermer la modale qui contient le sélecteur.
    const escapeBlock = /key === "Escape"[\s\S]{0,320}?\n    \}/.exec(picker)?.[0] ?? "";
    expect(escapeBlock).toContain("stopPropagation");
    expect(escapeBlock).toContain("preventDefault");
  });

  it("aucune police d'icônes : uniquement des SVG inline", () => {
    expect(picker).toContain("<svg");
    // Aucun emoji / glyphe « tofu » potentiel dans les icônes.
    expect(picker).not.toMatch(/[⌕✕✓👁🔧🧠↺⠿]/u);
  });
});

describe("sécurité du rendu (XSS)", () => {
  it("le surlignage construit des NŒUDS (mark + textContent), jamais du HTML distante", () => {
    // `fillHighlighted` est la SEULE fonction qui écrit du texte fournisseur.
    const block = /function fillHighlighted[\s\S]*?\n\}/.exec(picker)?.[0] ?? "";
    expect(block).toContain("createTextNode");
    expect(block).toContain('el("mark"');
    expect(block).not.toContain("innerHTML");
    expect(block).not.toContain("insertAdjacentHTML");
    // Toute écriture HTML du module ne reçoit qu'une CONSTANTE (`ICONS.*`) ou
    // la valeur transmise au helper `el()` — jamais une donnée fournisseur.
    const sinks = Array.from(picker.matchAll(/(?:html:|innerHTML\s*=)\s*([^\n;]+)/g)).map((m) => m[1].trim());
    expect(sinks.length).toBeGreaterThan(5);
    for (const sink of sinks) {
      const head = sink.split(/[,}]/)[0].trim();
      const constant = ["options.html", "icon"].includes(head) || head.startsWith("ICONS.");
      expect({ sink, constant }).toEqual({ sink, constant: true });
    }
  });
});

describe("feuille de style du sélecteur", () => {
  it("section dédiée, mode compact et flash de pré-remplissage", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    expect(css).toContain(".model-picker");
    expect(css).toContain("container-type: inline-size");
    expect(css).toContain("@container (max-width: 620px)");
    expect(css).toContain(".is-prefilled");
    expect(css).toContain("var(--switchy-ring)");
    expect(css).toContain(":focus-visible");
  });

  it("aucune variable du mockup (--hm-*) : les 14 presets holaf pilotent le rendu", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    expect(css).not.toContain("--hm-");
  });

  it("la ligne d'étape réserve une ligne pleine largeur au sélecteur", async () => {
    const css = (await request(env.app).get("/styles.css")).text;
    expect(css).toContain('"model model model model model model"');
    expect(css).toContain(".step-editor-row > .model-picker");
  });
});
