/**
 * Briques holaf-lib vendorisées (public/vendor/holaf/) : fichiers servis,
 * CSS extraits servis, manifeste + empreintes pinnées cohérents, garde-fou CI
 * exécutable hors réseau, et branchement de la page.
 * Aucun accès réseau.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { execFile } from "child_process";
import { promisify } from "util";
import { readFile } from "fs/promises";
import { createHash } from "crypto";
import { fileURLToPath } from "url";
import { makeTestEnv, type TestEnv } from "./helpers.js";

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const sha256 = (text: string) => createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");

let env: TestEnv;

beforeEach(() => {
  env = makeTestEnv();
});

afterEach(() => env.cleanup());

describe("vendor holaf — briques servies", () => {
  const jsBricks: Array<[string, string]> = [
    ["holaf-tokens.js", "HolafTokens"],
    ["holaf-icons.js", "HolafIcons"],
    ["holaf-modal.js", "HolafModal"],
    ["holaf-toast.js", "HolafToast"],
    ["holaf-fetch.js", "HolafFetch"],
    ["holaf-charts.js", "HolafCharts"],
  ];

  for (const [file, globalName] of jsBricks) {
    it(`GET /vendor/holaf/${file} → 200 javascript`, async () => {
      const res = await request(env.app).get(`/vendor/holaf/${file}`);
      expect(res.status).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^(text|application)\/javascript\b/);
      expect(res.text).toContain(globalName);
    });
  }

  it("GET /vendor/holaf/holaf-modal.css → 200 text/css (variables --hm-*)", async () => {
    const res = await request(env.app).get("/vendor/holaf/holaf-modal.css");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/css\b/);
    expect(res.text).toContain("--hm-bg");
  });

  it("GET /vendor/holaf/holaf-toast.css → 200 text/css (variables --ht-*)", async () => {
    const res = await request(env.app).get("/vendor/holaf/holaf-toast.css");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/css\b/);
    expect(res.text).toContain("--ht-bg");
  });

  it("GET /vendor/holaf/holaf-charts.css → 200 text/css (styles .holaf-chart*)", async () => {
    const res = await request(env.app).get("/vendor/holaf/holaf-charts.css");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^text\/css\b/);
    expect(res.text).toContain(".holaf-chart {");
    expect(res.text).toContain(".holaf-chart__caption");
  });

  it("holaf-charts.js : 6 constructeurs exportés et version 0.6.0 (surface réellement utilisable)", async () => {
    const { HolafCharts } = (await import(
      "../public/vendor/holaf/holaf-charts.js"
    )) as { HolafCharts: Record<string, unknown> };
    // 0.6.0 : Switchy consomme `barsGrouped` (barres groupées + `yCap`) pour la
    // vue « barres par heure » du graphique de latence, et `points` + `axes`
    // sur `lines` pour la vue « points et deux axes ». Le pin garantit que la
    // copie vendorisée est bien la version annoncée par le manifeste.
    expect(HolafCharts.version).toBe("0.6.0");
    // `pie` (0.2.0) n'est pas utilisée par Switchy, mais elle fait partie de la
    // surface installée : la vérifier attrape une copie tronquée/partielle.
    for (const name of ["barsStacked", "barsGrouped", "stackedArea", "lines", "hbars", "pie"]) {
      expect(typeof HolafCharts[name]).toBe("function");
    }
    // Mode « CSS externe » : getCss() alimente le fichier servi ci-dessus.
    expect(typeof HolafCharts.getCss).toBe("function");
    expect(typeof HolafCharts.configure).toBe("function");
    expect(String((HolafCharts.getCss as () => string)())).toContain(".holaf-chart {");
  });

  it("holaf-charts.js 0.6.0 : infobulle ancrée en px LOCAUX (ratio de taille, jamais px écran)", async () => {
    // Régression visée : la 0.3.0 écrivait dans style.left/style.top les px
    // ÉCRAN de getBoundingClientRect() (lui inclut le `zoom` CSS de
    // #panel-activity) → décalage mesuré de +97 à +204 px et panneau hors carte
    // jusqu'à +160 px. Depuis la 0.4.0 (correctif CONSERVÉ en 0.5.0, prouvé
    // ci-dessous) la conversion se fait par RAPPORT DE TAILLE et borne en px
    // locaux. Ces gardes statiques attrapent un retour en arrière même si la
    // version est montée sans le correctif.
    const src = await readFile(
      new URL("../public/vendor/holaf/holaf-charts.js", import.meta.url),
      "utf8",
    );
    const start = src.indexOf("function placeTooltip(");
    expect(start).toBeGreaterThan(-1);
    const open = src.indexOf("{", start);
    let depth = 0;
    let end = open;
    for (let i = open; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    const place = src.slice(start, end);
    expect(place).not.toBe("");
    // Conversion explicite px écran → px locaux : rw/ow et rh/oh.
    expect(place).toMatch(/const rw = [^;\n]*r\.width/);
    expect(place).toMatch(/const ow = container\.offsetWidth/);
    expect(place).toMatch(/scaleX = [^;\n]*rw \/ ow/);
    expect(place).toMatch(/scaleY = [^;\n]*rh \/ oh/);
    // Le clamp est calculé en px locaux : tailles prises par offset*, pas par
    // getBoundingClientRect() sur le panneau.
    expect(place).toContain("tooltipEl.offsetWidth");
    expect(place).toContain("tooltipEl.offsetHeight");
    expect(place).toContain("W - tw");
    expect(place).toContain("H - th");
    expect(place).not.toMatch(/tooltipEl\.getBoundingClientRect/);
  });

  it("GET /vendor/holaf/holaf-manifest.json → 200 (6 briques aux versions pinnées)", async () => {
    const res = await request(env.app).get("/vendor/holaf/holaf-manifest.json");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.body).toEqual({
      tokens: "0.6.0",
      icons: "0.1.6",
      modal: "0.7.0",
      toast: "0.8.0",
      fetch: "0.2.0",
      charts: "0.6.0",
    });
  });
});

describe("vendor holaf — manifeste & empreintes pinnées", () => {
  it("holaf-checksums.json couvre le manifeste et les SHA-256 des fichiers servis", async () => {
    const res = await request(env.app).get("/vendor/holaf/holaf-checksums.json");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.bricks).sort()).toEqual([
      "charts",
      "fetch",
      "icons",
      "modal",
      "toast",
      "tokens",
    ]);

    const manifestRes = await request(env.app).get("/vendor/holaf/holaf-manifest.json");
    for (const [brick, pin] of Object.entries(res.body.bricks) as Array<
      [string, { file: string; version: string; sha256: string }]
    >) {
      expect(pin.file).toBe(`holaf-${brick}.js`);
      expect(manifestRes.body[brick]).toBe(pin.version);
      // Empreinte vérifiée sur le fichier réellement servi.
      const brickRes = await request(env.app).get(`/vendor/holaf/${pin.file}`);
      expect(brickRes.status).toBe(200);
      expect(sha256(brickRes.text)).toBe(pin.sha256);
    }
  });

  it("scripts/check-holaf-vendor.mjs passe (garde-fou CI, hors réseau)", async () => {
    const { stdout } = await run(process.execPath, ["scripts/check-holaf-vendor.mjs"], {
      cwd: repoRoot,
    });
    expect(stdout).toContain("OK —");
    expect(stdout).toContain("6 briques épinglées");
  }, 20000);

  it("les CSS extraits sont régénérables depuis les briques vendorisées", async () => {
    const checksums = JSON.parse(
      await readFile(new URL("../public/vendor/holaf/holaf-checksums.json", import.meta.url), "utf8"),
    );
    expect(Object.keys(checksums.bricks)).toHaveLength(6);
    for (const file of ["holaf-modal.css", "holaf-toast.css"]) {
      const css = await readFile(new URL(`../public/vendor/holaf/${file}`, import.meta.url), "utf8");
      expect(css.length).toBeGreaterThan(1000);
      expect(css).not.toContain("<style");
    }
    // charts : CSS volontairement minimal (le tracé porte ses couleurs en
    // attributs de présentation) — on vérifie le SCOPAGE, pas un volume.
    const chartsCss = await readFile(
      new URL("../public/vendor/holaf/holaf-charts.css", import.meta.url),
      "utf8",
    );
    expect(chartsCss).toContain(".holaf-chart {");
    expect(chartsCss).not.toContain("<style");
    expect(chartsCss).not.toContain("@layer");
    // 0.2.0 → 0.5.0 : légende et infobulle sont servies par ce CSS extrait
    // (elles vivent en HTML dans le conteneur). Leur absence = extraction
    // oubliée après un upgrade de la brique.
    expect(chartsCss).toContain(".holaf-chart__legend-item");
    expect(chartsCss).toContain(".holaf-chart__tooltip {");
    // 0.5.0 : la colonne de légende latérale RÉSERVE sa gouttière de barre de
    // défilement (sinon le <svg> rétrécit après la mesure de police). Switchy
    // n'utilise pas cette position, mais ce marqueur prouve que le CSS servi a
    // bien été RÉ-EXTRAIT depuis la 0.5.0 et non laissé en 0.4.0.
    expect(chartsCss).toContain("scrollbar-gutter: stable");
    expect(chartsCss).toContain(".holaf-chart-host--legend-side");
    // 0.6.0 : `barsGrouped` ne change PAS le CSS extrait (barres, dents de scie
    // et étiquettes portent leurs couleurs en attributs de présentation) —
    // on vérifie donc que la copie vendorisée PORTE bien le nouveau type.
    const chartsJs = await readFile(
      new URL("../public/vendor/holaf/holaf-charts.js", import.meta.url),
      "utf8",
    );
    expect(chartsJs).toContain("function renderBarsGrouped(");
    expect(chartsJs).toContain("const VERSION = \"0.6.0\"");
  });
});

describe("vendor holaf — branchement de la page", () => {
  it("index.html : tokens + boot synchrone dans le <head>, autres briques en fin de <body>", async () => {
    const res = await request(env.app).get("/");
    expect(res.status).toBe(200);
    const html = res.text;
    const head = html.slice(0, html.indexOf("</head>"));
    const body = html.slice(html.indexOf("</head>"));

    // En-tête : marqueur anti-<style>, brique tokens, boot anti-flash.
    expect(head).toContain('id="holaf-tokens-style"');
    expect(head).toContain('src="vendor/holaf/holaf-tokens.js"');
    expect(head).toContain("switchy.theme");
    expect(head).toContain('href="vendor/holaf/holaf-modal.css"');
    expect(head).toContain('href="vendor/holaf/holaf-toast.css"');
    expect(head).toContain('href="vendor/holaf/holaf-charts.css"');
    expect(head.indexOf('src="vendor/holaf/holaf-tokens.js"')).toBeLessThan(
      head.indexOf("switchy.theme"),
    );

    // Fin de <body> : icons → modal → toast → fetch → charts → app.js (ordre garanti).
    // Modules : les briques « dual » exportent en ESM, hors de portée d'un
    // <script> classique (leur `export` top-level y lèverait une SyntaxError).
    const scriptTag = (file: string) => `type="module" src="vendor/holaf/${file}"`;
    expect(body).toContain(scriptTag("holaf-icons.js"));
    expect(body).toContain(scriptTag("holaf-modal.js"));
    expect(body).toContain(scriptTag("holaf-toast.js"));
    expect(body).toContain(scriptTag("holaf-fetch.js"));
    expect(body).toContain(scriptTag("holaf-charts.js"));
    expect(body).toContain('type="module" src="app.js"');
    expect(body.indexOf(scriptTag("holaf-icons.js"))).toBeLessThan(
      body.indexOf(scriptTag("holaf-modal.js")),
    );
    expect(body.indexOf(scriptTag("holaf-modal.js"))).toBeLessThan(
      body.indexOf(scriptTag("holaf-toast.js")),
    );
    expect(body.indexOf(scriptTag("holaf-toast.js"))).toBeLessThan(
      body.indexOf(scriptTag("holaf-fetch.js")),
    );
    expect(body.indexOf(scriptTag("holaf-fetch.js"))).toBeLessThan(
      body.indexOf(scriptTag("holaf-charts.js")),
    );
    expect(body.indexOf(scriptTag("holaf-charts.js"))).toBeLessThan(
      body.indexOf('type="module" src="app.js"'),
    );
  });

  it("styles.css : alias des jetons holaf avec repli hexadécimal + color-mix", async () => {
    const res = await request(env.app).get("/styles.css");
    expect(res.status).toBe(200);
    expect(res.text).toContain("var(--holaf-surface, #0b0e14)");
    expect(res.text).toContain("var(--holaf-surface-raised,");
    expect(res.text).toContain("var(--holaf-border,");
    expect(res.text).toContain("var(--holaf-text,");
    expect(res.text).toContain("var(--holaf-text-muted,");
    expect(res.text).toContain("var(--holaf-accent, #5aa9ff)");
    expect(res.text).toContain("color-mix(in srgb, var(--switchy-accent) 14%");
    // Aucun triplet RGB calculé côté hôte.
    expect(res.text).not.toContain("-rgb:");
  });

  it("app.js : persistance « switchy.theme », listFamilies, CSS sans injection", async () => {
    const res = await request(env.app).get("/app.js");
    expect(res.status).toBe(200);
    expect(res.text).toContain('"switchy.theme"');
    expect(res.text).toContain("listFamilies");
    expect(res.text).toContain("HolafModal");
    expect(res.text).toContain("HolafToast");
    expect(res.text).toContain("injectStyles: false");
    expect(res.text).toContain("setTheme");
  });
});
