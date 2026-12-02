/* ═══════════════════════════════════════════════════════════════════════════
 * Holaf UI — Brique HolafCharts · version 0.1.0
 * ─────────────────────────────────────────────────────────────────────────────
 * Graphiques SVG NATIFS (createElementNS), zéro dépendance runtime, aucun
 * <canvas>. Quatre constructeurs, chacun rendant un handle commun
 * { el, svg, update(next), destroy() } :
 *
 *   HolafCharts.barsStacked(el, { labels, series })   barres empilées
 *   HolafCharts.stackedArea(el, { labels, series })   aires empilées (1..2 séries)
 *   HolafCharts.lines(el,       { labels, series, axes })  courbes (axes dual explicite)
 *   HolafCharts.hbars(el,       { labels, values })   barres horizontales
 *
 * Le handle :
 *   .el       le conteneur fourni (l'hôte y place ce qu'il veut, la brique n'y
 *             met QUE son <svg>) ;
 *   .svg      l'élément <svg> (jamais recréé par update(), pas de clignotement) ;
 *   .update(next)  re-rend avec les options fusionnées (next prime), MÊME <svg> ;
 *   .destroy()     retire le <svg> du conteneur, libère le <style> partagé ;
 *   .invalid / .invalidCount  valeurs < 0 ramenées à 0 ou valeurs non finies.
 *
 * ─── CONTRAINTES DE CONCEPTION (fermes) ─────────────────────────────────────
 * 1. REPÈRE INTERNE, JAMAIS DE PIXELS. Tout est calculé en UNITÉS VIEWBOX
 *    (1000 de large, `height` de haut) puis mis à l'échelle par le navigateur
 *    via viewBox + preserveAspectRatio="xMidYMid meet" + width:100% /
 *    height:auto. Conséquences VOULUES : aucun getBoundingClientRect, aucun
 *    écouteur `resize`, aucun ResizeObserver, et le tracé reste NET sous un
 *    `zoom` CSS appliqué par l'hôte (le navigateur re-rastérise le SVG).
 *    Corollaire : une dimension de conteneur n'influence jamais la géométrie,
 *    donc un conteneur minuscule (1×1 px, display:none) ne peut produire ni
 *    NaN ni largeur négative.
 *
 * 2. COULEURS PAR VARIABLES CSS, AVEC REPLI HEX OBLIGATOIRE :
 *      var(--hc-<tone>, var(--holaf-<tone>, <hex>))
 *    Les thèmes holaf NE définissent PAS toutes ces clés (les clés standard
 *    sont surface…, border, text…, accent…, danger…, et `warn`/`info` sur
 *    certains presets seulement : `--holaf-ok` n'existe nulle part). Sans le
 *    repli hex, les barres seraient INVISIBLES. Replis : ok #34d399, warn #fbbf24,
 *    danger #f87171, accent #f29a2d. `--hc-*` est le point de surcharge
 *    documenté côté hôte (posé par exemple sur le conteneur ou sur .holaf-chart).
 *
 * 3. DENSITÉ. La brique est prévue pour des séries DENSES (cas réel : 168
 *    points = 7 jours × 24 h). Au-delà d'un seuil la gouttière entre barres
 *    tombe à ZÉRO (la barre ne rétrécit plus, elle ne devient jamais négative
 *    ni nulle) et `labelEvery` est calculé automatiquement pour viser AU PLUS
 *    8 libellés sur l'axe X (168 → tous les 21). Les libellés sont en plus
 *    TRONQUÉS à la largeur de leur emplacement, le texte complet restant
 *    accessible dans un <title>.
 *
 * 4. ACCESSIBILITÉ. <svg role="img"> + aria-label DÉCRIVANT LA TENDANCE
 *    (nombre de points, total, min, max, point remarquable, unité), calculé
 *    depuis les données si l'hôte ne fournit pas `aria`. Tous les éléments
 *    internes (barres, axes, libellés) sont décoratifs : aria-hidden="true" +
 *    focusable="false" — le SVG est une seule image pour les lecteurs d'écran.
 *
 * 5. AUCUNE ANIMATION EN v1 — et c'est une EXIGENCE À CONSERVER : la brique
 *    ne pose ni animation, ni transition, ni keyframe. Toute évolution future
 *    qui introduirait un mouvement DEVRA (a) rester désactivée par défaut et
 *    (b) être neutralisée sous `@media (prefers-reduced-motion: reduce)`.
 *    Un graphique qui « pousse » ne doit jamais être le comportement subi.
 *
 * 6. CSS SCOPÉ, SANS @layer. getCss() renvoie le CSS complet (extractible en
 *    fichier .css comme holaf-modal.css / holaf-toast.css) ; configure({
 *    injectStyles:false }) ou l'option `injectStyles` par appel désactivent le
 *    <style> injecté ; setStyleNonce()/`nonce` gèrent les CSP strictes. Le CSS
 *    ne contient NI `zoom` NI `transform: scale` (ils casseraient la netteté
 *    chez l'hôte) et aucune animation.
 *
 * ─── HORS PÉRIMÈTRE v1 (voir js/README-holaf-charts.md) ─────────────────────
 * survol / infobulles · zoom / pan · légendes cliquables · export image ·
 * animations · recalcul JS au resize · double axe AUTOMATIQUE (celui de
 * `lines` doit être demandé explicitement) · conversion de fuseau horaire (les
 * libellés sont fournis bruts par l'hôte) · séries négatives (toute valeur < 0
 * est ramenée à 0 et signalée par handle.invalid).
 *
 * Fichier DUAL : module ES (export) + global window.HolafCharts — se charge
 * via <script type="module"> ou `import { HolafCharts }`.
 * ═════════════════════════════════════════════════════════════════════════ */

const HolafCharts = (function () {
    "use strict";

    const VERSION = "0.1.0";

    // ─── Constantes ──────────────────────────────────────────────────────────
    const SVG_NS = "http://www.w3.org/2000/svg";
    const CSS_ID = "holaf-chart-style";

    // Largeur du repère interne (unités viewBox) : fixe, donc la géométrie ne
    // dépend JAMAIS de la taille réelle du conteneur.
    const VIEW_W = 1000;
    const DEFAULT_HEIGHT = 220;
    const DEFAULT_TICKS = 4; // nombre d'INTERVALLES de l'axe Y (→ 5 graduations)
    const MAX_X_LABELS = 8; // cible de `labelEvery` auto (densité)
    const FONT = { axis: 10, value: 9, caption: 10 };
    const CHAR_W = 0.62; // largeur moyenne d'un glyphe, en multiple de font-size
    const MIN_BAR_W = 1; // plancher de largeur de barre (unités viewBox)
    const GUTTER_RATIO = 0.28; // part de la bande laissée vide entre deux barres
    const MAX_LABEL_CHARS = 18;

    // Replis HEX — OBLIGATOIRES : `--holaf-ok` n'est défini par aucun thème
    // holaf (cf. contrainte 2 de l'en-tête).
    const TONES = {
        ok: "#34d399",
        warn: "#fbbf24",
        danger: "#f87171",
        accent: "#f29a2d",
    };
    const TONE_KEYS = Object.keys(TONES);

    const INK = {
        grid: "var(--hc-border, var(--holaf-border, rgba(148, 163, 184, 0.28)))",
        axis: "var(--hc-border, var(--holaf-border, #4a4a4d))",
        text: "var(--hc-text, var(--holaf-text, #e6e6e6))",
        muted: "var(--hc-text-muted, var(--holaf-text-muted, #9aa0a6))",
    };

    const KIND = {
        bars: "Barres empilées",
        area: "Aires empilées",
        lines: "Courbes",
        hbars: "Barres horizontales",
    };

    // ─── CSS auto-injecté (une seule fois, partagé) ──────────────────────────
    // Scopé .holaf-chart* ; PAS de @layer (les projets hôtes n'en utilisent
    // pas) ; NI zoom NI transform: scale (netteté de l'hôte) ; AUCUNE
    // animation ni transition (cf. contrainte 5). Les couleurs et les tailles
    // de police sont portées par les ATTRIBUTS des éléments pour que le SVG
    // reste lisible même sans ce CSS ; ce fichier ne pose que la MISE EN PAGE.
    const CSS = `
.holaf-chart {
    display: block;
    width: 100%;
    height: auto;
    max-width: 100%;
    overflow: visible;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
}
.holaf-chart__label,
.holaf-chart__value,
.holaf-chart__caption {
    font-family: inherit;
}
`;

    // ─── Nonce CSP / injection conditionnelle ────────────────────────────────
    let styleNonce = null;
    let injectStylesGlobal = true;
    // Instances VIVANTES ayant demandé l'injection : le <style> partagé n'est
    // retiré qu'à la destruction de la DERNIÈRE (aucune fuite, aucun orphelin).
    let liveInstances = 0;

    function normalizeNonce(value) {
        if (value === null || value === undefined || value === "") return null;
        return String(value);
    }
    function readNonce(el) {
        if (typeof el.nonce === "string") return normalizeNonce(el.nonce);
        return normalizeNonce(el.getAttribute && el.getAttribute("nonce"));
    }
    function setStyleNonce(nonce) {
        styleNonce = normalizeNonce(nonce);
    }
    function ensureCss(nonceOpt) {
        if (typeof document === "undefined") return;
        // Nonce effectif : option d'appel > réglage global.
        const effective = nonceOpt === undefined ? styleNonce : normalizeNonce(nonceOpt);
        let style = document.getElementById(CSS_ID);
        const current = style ? readNonce(style) : null;
        // Cas par défaut (aucun nonce des deux côtés) : le style existant est
        // conservé tel quel.
        if (style && current === effective) return;
        // Le nonce a changé : on RECRÉE l'élément pour qu'il soit appliqué
        // AVANT l'insertion dans le <head>.
        if (style && style.parentNode) style.parentNode.removeChild(style);
        style = document.createElement("style");
        style.id = CSS_ID;
        if (effective) style.setAttribute("nonce", effective);
        style.textContent = CSS;
        document.head.appendChild(style);
    }
    function removeCss() {
        if (typeof document === "undefined") return;
        const style = document.getElementById(CSS_ID);
        if (style && style.parentNode) style.parentNode.removeChild(style);
    }

    // CSS COMPLET — à servir comme fichier .css quand injectStyles:false.
    function getCss() {
        return CSS;
    }

    // Réglages globaux (volatils, en mémoire uniquement).
    function configure(opts) {
        opts = opts || {};
        if (opts.injectStyles !== undefined) injectStylesGlobal = opts.injectStyles !== false;
        if (opts.nonce !== undefined) setStyleNonce(opts.nonce);
    }

    // ─── Utilitaires numériques / texte ──────────────────────────────────────
    function toNum(value, fallback) {
        const n = typeof value === "number" ? value : parseFloat(value);
        return Number.isFinite(n) ? n : fallback;
    }
    function toInt(value, fallback, lo, hi) {
        const n = typeof value === "number" ? value : parseInt(value, 10);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(hi, Math.max(lo, Math.round(n)));
    }
    // Arrondi d'affichage des coordonnées : 2 décimales sur un repère de 1000
    // unités = précision très suffisante, DOM lisible et stable (idempotence).
    function r2(n) {
        if (!Number.isFinite(n)) return 0; // garde-fou : jamais de NaN en attribut
        return Math.round(n * 100) / 100;
    }
    function clampText(text, maxChars) {
        const s = String(text === null || text === undefined ? "" : text);
        if (maxChars <= 0 || s.length <= maxChars) return { text: s, truncated: false };
        return { text: s.slice(0, Math.max(1, maxChars - 1)) + "…", truncated: true };
    }

    // Format par défaut : français compact (1 234 → « 1,2 k »).
    const defaultFormat = (function () {
        let nf = null;
        let broken = false;
        return function (n) {
            if (!Number.isFinite(n)) return "—";
            if (!broken) {
                try {
                    if (!nf) {
                        nf = new Intl.NumberFormat("fr-FR", {
                            notation: "compact",
                            maximumFractionDigits: 1,
                        });
                    }
                    return nf.format(n);
                } catch (e) {
                    broken = true; // environnement sans Intl compact : repli
                }
            }
            return String(Math.round(n));
        };
    })();

    function toneOf(value) {
        return TONES[value] ? value : "accent";
    }
    // Chaîne de couleur : surcharge hôte (--hc-*) > thème holaf (--holaf-*) >
    // REPLI HEX (obligatoire, sinon barres invisibles sous un thème standard).
    function toneColor(value) {
        const tone = toneOf(value);
        return "var(--hc-" + tone + ", var(--holaf-" + tone + ", " + TONES[tone] + "))";
    }

    // ─── Échelle « ronde » ───────────────────────────────────────────────────
    // Pas « nice » classique (1, 2, 2.5, 5, 10 × 10^n) : le maximum de l'axe
    // est toujours ≥ au maximum des données et TOUJOURS un multiple du pas.
    function niceStep(rawStep) {
        if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
        const exp = Math.floor(Math.log10(rawStep));
        const base = Math.pow(10, exp);
        const f = rawStep / base;
        let nf;
        if (f <= 1) nf = 1;
        else if (f <= 2) nf = 2;
        else if (f <= 2.5) nf = 2.5;
        else if (f <= 5) nf = 5;
        else nf = 10;
        return nf * base;
    }
    // Retourne { max, step } : `intervals` intervalles → `intervals + 1`
    // graduations (0 compris).
    function niceScale(maxValue, intervals) {
        const iv = Math.max(1, Math.round(Number(intervals) || DEFAULT_TICKS));
        if (!Number.isFinite(maxValue) || maxValue <= 0) {
            return { max: iv, step: 1, intervals: iv };
        }
        const step = niceStep(maxValue / iv);
        let max = step * iv;
        // Garde-fou virgule flottante : max doit couvrir les données.
        let guard = 0;
        while (max < maxValue && guard++ < 8) max += step;
        return { max, step, intervals: iv };
    }

    // ─── Création d'éléments SVG ─────────────────────────────────────────────
    function mk(tag, attrs, parent) {
        const node = document.createElementNS(SVG_NS, tag);
        if (attrs) {
            for (const key in attrs) {
                const value = attrs[key];
                if (value === null || value === undefined) continue;
                node.setAttribute(key, String(value));
            }
        }
        if (parent) parent.appendChild(node);
        return node;
    }
    // Élément DÉCORATIF : inutile (et nuisible) dans l'arbre d'accessibilité,
    // le <svg role="img"> porte déjà la description complète.
    function decor(node) {
        node.setAttribute("aria-hidden", "true");
        node.setAttribute("focusable", "false");
        return node;
    }
    function text(parent, cls, x, y, content, opts) {
        const o = opts || {};
        const node = mk(
            "text",
            {
                class: cls,
                x: r2(x),
                y: r2(y),
                "text-anchor": o.anchor || "start",
                "dominant-baseline": o.baseline || "auto",
                "font-size": o.fontSize || FONT.axis,
                fill: o.fill || INK.muted,
                "pointer-events": "none",
            },
            parent
        );
        node.textContent = content;
        if (o.title) {
            const t = mk("title", null, node);
            t.textContent = o.title;
        }
        return node;
    }

    // ─── Normalisation des options ───────────────────────────────────────────
    function normalizeSeries(raw) {
        const out = [];
        if (!Array.isArray(raw)) return out;
        for (let i = 0; i < raw.length; i++) {
            const s = raw[i];
            if (!s || typeof s !== "object") continue;
            out.push({
                name: s.name === null || s.name === undefined ? "Série " + (i + 1) : String(s.name),
                tone: toneOf(s.tone),
                dashed: !!s.dashed,
                values: Array.isArray(s.values) ? s.values : [],
            });
        }
        return out;
    }

    // Valeur nettoyée : null = TROU (aucune primitive dessinée — jamais une
    // barre à 0 trompeuse), nombre fini ≥ 0 = valeur affichable.
    // < 0 → 0 + `invalid` ; non fini / non numérique → trou + `invalid`.
    const INVALID = {
        negative: "negative",
        nonFinite: "nonFinite",
    };
    function cleanValue(raw, counter) {
        if (raw === null || raw === undefined || raw === "") return null;
        const n = typeof raw === "number" ? raw : Number(raw);
        if (!Number.isFinite(n)) {
            counter.invalid++;
            counter.reasons.nonFinite = true;
            return null;
        }
        if (n < 0) {
            counter.invalid++;
            counter.reasons.negative = true;
            return 0;
        }
        return n;
    }
    function cleanList(list, counter) {
        const out = [];
        for (let i = 0; i < list.length; i++) out.push(cleanValue(list[i], counter));
        return out;
    }

    function buildSpec(type, raw) {
        const o = raw || {};
        const counter = { invalid: 0, reasons: {} };
        const labels = Array.isArray(o.labels)
            ? o.labels.map((l) => (l === null || l === undefined ? "" : String(l)))
            : [];
        const series = normalizeSeries(o.series);
        series.forEach((s) => {
            s.clean = cleanList(s.values, counter);
        });
        const values = Array.isArray(o.values) ? cleanList(o.values, counter) : [];

        // Nombre de points : les libellés font foi ; à défaut on déduit des
        // données (et on synthétise « 1 », « 2 », … pour l'accessibilité).
        let n = labels.length;
        if (!n) {
            series.forEach((s) => {
                n = Math.max(n, s.clean.length);
            });
            n = Math.max(n, values.length);
        }
        const spec = {
            type,
            labels,
            series,
            values,
            n,
            unit: o.unit === null || o.unit === undefined ? "" : String(o.unit),
            format: typeof o.format === "function" ? o.format : defaultFormat,
            ticks: toInt(o.ticks, DEFAULT_TICKS, 1, 12),
            height: toNum(o.height, DEFAULT_HEIGHT) > 0 ? toNum(o.height, DEFAULT_HEIGHT) : DEFAULT_HEIGHT,
            explicitAria: typeof o.aria === "string" && o.aria ? String(o.aria) : null,
            explicitEvery: toInt(o.labelEvery, 0, 0, 1000000),
            className: o.className ? String(o.className) : "",
            max: toNum(o.max, 0),
            axes: {},
            counter,
        };
        if (spec.height < 60) spec.height = 60;
        if (spec.height > 4000) spec.height = 4000;

        // `labelEvery` auto : on vise AU PLUS MAX_X_LABELS libellés (densité).
        spec.every = spec.explicitEvery > 0
            ? spec.explicitEvery
            : Math.max(1, Math.ceil(Math.max(1, n) / MAX_X_LABELS));

        if (o.axes && typeof o.axes === "object") {
            spec.axes.left = o.axes.left ? String(o.axes.left) : "";
            spec.axes.right = o.axes.right ? String(o.axes.right) : "";
        } else {
            spec.axes.left = "";
            spec.axes.right = "";
        }

        spec.labelAt = function (i) {
            if (i >= 0 && i < labels.length && labels[i] !== "") return labels[i];
            return n > 1 ? String(i + 1) : "";
        };
        return spec;
    }

    // ─── Géométrie cartésienne commune (unités viewBox) ──────────────────────
    function cartesianGeo(spec, pad) {
        const H = spec.height;
        const x0 = pad.left;
        const x1 = VIEW_W - pad.right;
        const y0 = pad.top;
        const y1 = H - pad.bottom;
        // Planchers : un conteneur ABSURDE (height minuscule) ne doit jamais
        // produire de surface négative, donc de coordonnée NaN/∞.
        return {
            H,
            x0,
            x1,
            y0,
            y1,
            plotW: Math.max(1, x1 - x0),
            plotH: Math.max(1, y1 - y0),
            band: Math.max(1, x1 - x0) / Math.max(1, spec.n),
            n: spec.n,
        };
    }

    // Largeur de barre : gouttière PROPORTIONNELLE, puis NULLE dès que la
    // barre deviendrait trop fine (densité 168 points et au-delà). La largeur
    // n'est jamais négative ni nulle : plancher MIN_BAR_W / 2.
    function barWidthFor(band) {
        const width = band * (1 - GUTTER_RATIO);
        if (width >= MIN_BAR_W) return width;
        if (band >= MIN_BAR_W) return band; // gouttière nulle
        return Math.max(band, MIN_BAR_W * 0.5);
    }

    // ─── Axe Y (graduations + libellés) ──────────────────────────────────────
    function renderYAxis(parent, geo, scale, spec, side) {
        const right = side === "right";
        const g = decor(mk("g", { class: "holaf-chart__axis holaf-chart__axis--y" }, parent));
        const xLabel = right ? geo.x1 + 6 : geo.x0 - 6;
        const anchor = right ? "start" : "end";
        for (let i = 0; i <= scale.intervals; i++) {
            const value = scale.step * i;
            const y = geo.y1 - (value / scale.max) * geo.plotH;
            if (!right) {
                decor(
                    mk(
                        "line",
                        {
                            class: "holaf-chart__grid-line",
                            x1: r2(geo.x0),
                            x2: r2(geo.x1),
                            y1: r2(y),
                            y2: r2(y),
                            stroke: INK.grid,
                            "stroke-width": 1,
                        },
                        g
                    )
                );
            }
            text(g, "holaf-chart__label holaf-chart__label--y", xLabel, y, spec.format(value), {
                anchor,
                baseline: "middle",
                fontSize: FONT.axis,
                fill: INK.muted,
            });
        }
        return g;
    }

    // ─── Axe X (libellés tronqués, ≤ 8 par défaut) ───────────────────────────
    function renderXAxis(parent, geo, spec) {
        const g = decor(mk("g", { class: "holaf-chart__axis holaf-chart__axis--x" }, parent));
        const every = spec.every;
        // Largeur disponible par libellé → troncature qui interdit tout
        // chevauchement par construction (pas besoin de mesure de texte).
        const slotW = geo.band * every;
        const maxChars = Math.min(
            MAX_LABEL_CHARS,
            Math.max(3, Math.floor(slotW / (FONT.axis * CHAR_W)))
        );
        for (let i = 0; i < geo.n; i += every) {
            const raw = spec.labelAt(i);
            const cx = geo.x0 + geo.band * (i + 0.5);
            const cut = clampText(raw, maxChars);
            text(
                g,
                "holaf-chart__label holaf-chart__label--x",
                cx,
                geo.y1 + FONT.axis + 6,
                cut.text,
                {
                    anchor: "middle",
                    fontSize: FONT.axis,
                    fill: INK.muted,
                    title: cut.truncated ? raw : null,
                }
            );
        }
        return g;
    }

    // ─── Sur-titre (unité / axes) ────────────────────────────────────────────
    function renderCaption(parent, spec, geo) {
        const g = decor(mk("g", { class: "holaf-chart__captions" }, parent));
        const left = spec.axes.left || spec.unit;
        if (left) {
            text(g, "holaf-chart__caption", geo.x0, geo.y0 - 4, left, {
                anchor: "start",
                fontSize: FONT.caption,
                fill: INK.muted,
            });
        }
        if (spec.axes.right) {
            text(g, "holaf-chart__caption", geo.x1, geo.y0 - 4, spec.axes.right, {
                anchor: "end",
                fontSize: FONT.caption,
                fill: INK.muted,
            });
        }
        return g;
    }

    // ─── Rendu : barres empilées ─────────────────────────────────────────────
    // Ordre d'empilement : series[0] au plus BAS (à la ligne de base), les
    // suivantes empilées dessus.
    function renderBarsStacked(root, spec) {
        const pad = { left: 54, right: 16, top: 16, bottom: 30 };
        const geo = cartesianGeo(spec, pad);
        const totals = new Array(geo.n).fill(null);
        for (let i = 0; i < geo.n; i++) {
            let sum = 0;
            let any = false;
            for (let s = 0; s < spec.series.length; s++) {
                const v = spec.series[s].clean[i];
                if (typeof v !== "number") continue; // trou
                sum += v;
                any = true;
            }
            if (any) totals[i] = sum;
        }
        const maxTotal = totals.reduce((m, v) => (v !== null && v > m ? v : m), 0);
        const scale = niceScale(maxTotal, spec.ticks);

        renderYAxis(root, geo, scale, spec, "left");
        const width = barWidthFor(geo.band);
        const seriesG = decor(mk("g", { class: "holaf-chart__series" }, root));
        for (let i = 0; i < geo.n; i++) {
            let acc = 0;
            for (let s = 0; s < spec.series.length; s++) {
                const serie = spec.series[s];
                const v = serie.clean[i];
                if (typeof v !== "number") continue; // TROU : aucun rectangle
                const bottom = acc;
                acc += v;
                const yTop = geo.y1 - (acc / scale.max) * geo.plotH;
                const yBottom = geo.y1 - (bottom / scale.max) * geo.plotH;
                decor(
                    mk(
                        "rect",
                        {
                            class: "holaf-chart__bar",
                            x: r2(geo.x0 + geo.band * i + (geo.band - width) / 2),
                            y: r2(yTop),
                            width: r2(width),
                            height: r2(Math.max(0, yBottom - yTop)),
                            fill: toneColor(serie.tone),
                            "data-i": i,
                            "data-s": s,
                        },
                        seriesG
                    )
                );
            }
        }
        renderXAxis(root, geo, spec);
        renderCaption(root, spec, geo);
        return { totals, geo, scale };
    }

    // ─── Rendu : aires empilées ──────────────────────────────────────────────
    // Chemin FERMÉ (« Z ») : arête SUPÉRIEURE de gauche à droite, puis arête
    // inférieure (base d'empilement) de droite à gauche. L'arête supérieure a
    // une abscisse STRICTEMENT croissante. Un trou (null) coupe la série en
    // segments indépendants (chaque segment est fermé sur lui-même).
    function buildAreaPath(points) {
        if (points.length < 2) return null;
        const top = points;
        let d = "M " + r2(top[0].x) + " " + r2(top[0].top);
        for (let i = 1; i < top.length; i++) d += " L " + r2(top[i].x) + " " + r2(top[i].top);
        for (let i = top.length - 1; i >= 0; i--) d += " L " + r2(top[i].x) + " " + r2(top[i].base);
        return d + " Z";
    }
    function renderStackedArea(root, spec) {
        const pad = { left: 54, right: 16, top: 16, bottom: 30 };
        const geo = cartesianGeo(spec, pad);
        const totals = new Array(geo.n).fill(null);
        for (let i = 0; i < geo.n; i++) {
            let sum = 0;
            let any = false;
            for (let s = 0; s < spec.series.length; s++) {
                const v = spec.series[s].clean[i];
                if (typeof v !== "number") continue; // trou
                sum += v;
                any = true;
            }
            if (any) totals[i] = sum;
        }
        const maxTotal = totals.reduce((m, v) => (v !== null && v > m ? v : m), 0);
        const scale = niceScale(maxTotal, spec.ticks);

        renderYAxis(root, geo, scale, spec, "left");
        const seriesG = decor(mk("g", { class: "holaf-chart__series" }, root));
        // Empilement : base de la série s = cumul des séries < s au même index.
        for (let s = 0; s < spec.series.length; s++) {
            const serie = spec.series[s];
            const segments = [];
            let current = [];
            for (let i = 0; i < geo.n; i++) {
                const v = serie.clean[i];
                if (typeof v !== "number") {
                    if (current.length) segments.push(current);
                    current = [];
                    continue;
                }
                let base = 0;
                for (let k = 0; k < s; k++) {
                    const b = spec.series[k].clean[i];
                    if (typeof b === "number") base += b;
                }
                current.push({
                    x: geo.x0 + geo.band * (i + 0.5),
                    top: geo.y1 - ((base + v) / scale.max) * geo.plotH,
                    base: geo.y1 - (base / scale.max) * geo.plotH,
                });
            }
            if (current.length) segments.push(current);
            for (let k = 0; k < segments.length; k++) {
                const d = buildAreaPath(segments[k]);
                if (!d) continue;
                decor(
                    mk(
                        "path",
                        {
                            class: "holaf-chart__area",
                            d,
                            fill: toneColor(serie.tone),
                            "fill-opacity": 0.55,
                            "stroke-width": 0,
                            "data-s": s,
                        },
                        seriesG
                    )
                );
            }
        }
        renderXAxis(root, geo, spec);
        renderCaption(root, spec, geo);
        return { totals, geo, scale };
    }

    // ─── Rendu : courbes ─────────────────────────────────────────────────────
    // Un trou (null) coupe la courbe : plusieurs sous-chemins « M … L … ».
    // Nombre de points du chemin = nombre de valeurs FINIES (donc = nombre de
    // libellés quand la série est complète).
    function buildLinePath(points) {
        if (!points.length) return null;
        // Point ISOLÉ (entre deux trous) : une sous-commande de longueur nulle
        // rend un point grâce à stroke-linecap="round" — sans elle, le point
        // serait purement invisible.
        if (points.length === 1) {
            return "M " + r2(points[0].x) + " " + r2(points[0].y) +
                " L " + r2(points[0].x) + " " + r2(points[0].y);
        }
        let d = "M " + r2(points[0].x) + " " + r2(points[0].y);
        for (let i = 1; i < points.length; i++) d += " L " + r2(points[i].x) + " " + r2(points[i].y);
        return d;
    }
    function renderLines(root, spec) {
        const dual = !!spec.axes.right && spec.series.length >= 2;
        const pad = { left: 54, right: dual ? 60 : 16, top: 16, bottom: 30 };
        const geo = cartesianGeo(spec, pad);

        // Échelles : par défaut UNE échelle pour toutes les séries ; l'axe
        // droit de `lines` (explicite) donne à series[1] sa PROPRE échelle.
        const leftSeries = dual ? [spec.series[0]] : spec.series;
        const maxLeft = leftSeries.reduce(
            (m, s) => s.clean.reduce((mm, v) => (v !== null && v > mm ? v : mm), m),
            0
        );
        const scaleLeft = niceScale(maxLeft, spec.ticks);
        scaleLeft.intervals = spec.ticks;
        let scaleRight = null;
        if (dual) {
            const maxRight = spec.series[1].clean.reduce((m, v) => (v !== null && v > m ? v : m), 0);
            scaleRight = niceScale(maxRight, spec.ticks);
        }

        renderYAxis(root, geo, scaleLeft, spec, "left");
        if (scaleRight) renderYAxis(root, geo, scaleRight, spec, "right");

        const seriesG = decor(mk("g", { class: "holaf-chart__series" }, root));
        for (let s = 0; s < spec.series.length; s++) {
            const serie = spec.series[s];
            const scale = dual && s === 1 ? scaleRight : scaleLeft;
            const segments = [];
            let current = [];
            for (let i = 0; i < geo.n; i++) {
                const v = serie.clean[i];
                if (typeof v !== "number") {
                    if (current.length) segments.push(current);
                    current = [];
                    continue;
                }
                current.push({
                    x: geo.x0 + geo.band * (i + 0.5),
                    y: geo.y1 - (v / scale.max) * geo.plotH,
                });
            }
            if (current.length) segments.push(current);
            for (let k = 0; k < segments.length; k++) {
                const d = buildLinePath(segments[k]);
                if (!d) continue;
                decor(
                    mk(
                        "path",
                        {
                            class: "holaf-chart__line",
                            d,
                            fill: "none",
                            stroke: toneColor(serie.tone),
                            "stroke-width": 2,
                            "stroke-linecap": "round",
                            "stroke-linejoin": "round",
                            "stroke-dasharray": serie.dashed ? "6 5" : null,
                            "data-s": s,
                        },
                        seriesG
                    )
                );
            }
        }
        renderXAxis(root, geo, spec);
        renderCaption(root, spec, geo);
        const totals = spec.series.length
            ? spec.series[0].clean.slice(0, geo.n).map((v) => (typeof v === "number" ? v : null))
            : [];
        return { totals, geo, scale: scaleLeft };
    }

    // ─── Rendu : barres horizontales ─────────────────────────────────────────
    function renderHbars(root, spec) {
        const pad = { left: 168, right: 64, top: 12, bottom: 12 };
        const geo = cartesianGeo(spec, pad);
        const rows = geo.n;
        const rowH = geo.plotH / Math.max(1, rows);
        // Hauteur de barre : 72 % de la rangée, gouttière plafonnée en unités.
        const barH = Math.max(0.5, rowH - Math.min(rowH * GUTTER_RATIO, 6));
        const values = [];
        for (let i = 0; i < rows; i++) {
            const v = spec.values[i];
            values.push(v === null || v === undefined ? null : v);
        }
        const maxValue = values.reduce((m, v) => (v !== null && v > m ? v : m), 0);
        // `max` explicite : largeur EXACTEMENT proportionnelle à valeur/max.
        const scaleMax = spec.max > 0 ? spec.max : niceScale(maxValue, spec.ticks).max;

        const g = decor(mk("g", { class: "holaf-chart__series" }, root));
        const maxChars = Math.min(
            MAX_LABEL_CHARS,
            Math.max(3, Math.floor((pad.left - 14) / (FONT.axis * CHAR_W)))
        );
        const labelG = decor(mk("g", { class: "holaf-chart__axis holaf-chart__axis--y" }, root));
        for (let i = 0; i < rows; i++) {
            const cy = geo.y0 + rowH * (i + 0.5);
            const raw = spec.labelAt(i);
            const cut = clampText(raw, maxChars);
            text(labelG, "holaf-chart__label holaf-chart__label--row", geo.x0 - 8, cy, cut.text, {
                anchor: "end",
                baseline: "middle",
                fontSize: FONT.axis,
                fill: INK.muted,
                title: cut.truncated ? raw : null,
            });
            const v = values[i];
            const ratio = v === null ? 0 : Math.min(1, v / scaleMax);
            const w = geo.plotW * ratio;
            decor(
                mk(
                    "rect",
                    {
                        class: "holaf-chart__hrow",
                        x: r2(geo.x0),
                        y: r2(cy - barH / 2),
                        width: r2(Math.max(0, w)),
                        height: r2(barH),
                        fill: v === null ? INK.grid : toneColor("accent"),
                        "data-i": i,
                    },
                    g
                )
            );
            if (v !== null) {
                text(g, "holaf-chart__value", geo.x0 + w + 6, cy, spec.format(v), {
                    anchor: "start",
                    baseline: "middle",
                    fontSize: FONT.value,
                    fill: INK.muted,
                });
            }
        }
        renderCaption(root, spec, geo);
        return { totals: values, geo, scale: { max: scaleMax, step: scaleMax / Math.max(1, spec.ticks) } };
    }

    // ─── aria-label dérivé (tendance) ────────────────────────────────────────
    function describe(spec, totals) {
        const kind = KIND[spec.type] || "Graphique";
        const unitPart = spec.unit ? " (" + spec.unit + ")" : "";
        let count = 0;
        let sum = 0;
        let min = Infinity;
        let max = -Infinity;
        let iMax = -1;
        for (let i = 0; i < totals.length; i++) {
            const v = totals[i];
            if (v === null || v === undefined || !Number.isFinite(v)) continue;
            count++;
            sum += v;
            if (v < min) min = v;
            if (v > max) {
                max = v;
                iMax = i;
            }
        }
        if (!count) return kind + " : aucune donnée" + unitPart + ".";
        const fmt = spec.format;
        let out =
            kind + " — " + spec.n + (spec.n > 1 ? " points" : " point") + unitPart +
            " : total " + fmt(sum) + ", de " + fmt(min) + " à " + fmt(max);
        if (spec.series.length > 1 && spec.type === "lines") {
            out += ", " + spec.series.length + " séries";
        }
        if (iMax >= 0) {
            const label = spec.labelAt(iMax);
            if (label) out += " ; maximum sur « " + label + " »";
        }
        return out + ".";
    }

    // ─── Construction / rendu d'une instance ─────────────────────────────────
    function createChart(container, type, options) {
        if (
            !container ||
            typeof container.appendChild !== "function" ||
            typeof container.removeChild !== "function"
        ) {
            throw new Error(
                "HolafCharts." + type + " : conteneur invalide (élément DOM attendu)."
            );
        }
        let rawOpts = options && typeof options === "object" ? Object.assign({}, options) : {};
        let destroyed = false;
        let ownsStyle = false;

        const svg = mk("svg", {
            class: ("holaf-chart holaf-chart--" + type + " " + (rawOpts.className || "")).trim(),
            viewBox: "0 0 " + VIEW_W + " " + DEFAULT_HEIGHT,
            preserveAspectRatio: "xMidYMid meet",
            width: "100%",
            role: "img",
            focusable: "false",
        });
        container.appendChild(svg);

        const handle = {
            type,
            el: container,
            svg,
            invalid: false,
            invalidCount: 0,
            version: VERSION,
            update: null,
            destroy: null,
        };

        function render() {
            if (destroyed) return handle;
            const spec = buildSpec(type, rawOpts);
            // Nonce / injection : option d'appel > réglage global (+ nonce).
            const wantInject =
                rawOpts.injectStyles !== undefined
                    ? rawOpts.injectStyles !== false
                    : injectStylesGlobal;
            if (wantInject) {
                ensureCss(rawOpts.nonce);
                if (!ownsStyle) {
                    ownsStyle = true;
                    liveInstances++;
                }
            }

            // Re-rendu SANS recréer le <svg> : on vide ses enfants seulement.
            while (svg.firstChild) svg.removeChild(svg.firstChild);
            svg.setAttribute("viewBox", "0 0 " + VIEW_W + " " + r2(spec.height));
            svg.setAttribute("class", ("holaf-chart holaf-chart--" + type));
            const extraClass = spec.className || rawOpts.className;
            if (extraClass) svg.setAttribute("class", svg.getAttribute("class") + " " + extraClass);

            let result;
            if (type === "bars") result = renderBarsStacked(svg, spec);
            else if (type === "area") result = renderStackedArea(svg, spec);
            else if (type === "lines") result = renderLines(svg, spec);
            else result = renderHbars(svg, spec);

            // Accessibilité : UNE image, décrite par sa TENDANCE.
            svg.setAttribute("aria-label", spec.explicitAria || describe(spec, result.totals));
            svg.setAttribute("data-holaf-chart", type);

            handle.invalidCount = spec.counter.invalid;
            handle.invalid = spec.counter.invalid > 0;
            // Libellés X effectivement rendus (tronqués + texte complet) :
            // utile aux tests et à un hôte qui veut composer sa propre légende.
            handle.xLabels = Array.prototype.map.call(
                svg.querySelectorAll(".holaf-chart__label--x"),
                function (node) {
                    const title = node.querySelector("title");
                    return {
                        text: node.textContent,
                        x: Number(node.getAttribute("x")),
                        fontSize: Number(node.getAttribute("font-size")),
                        full: title ? title.textContent : node.textContent,
                    };
                }
            );
            handle.spec = spec;
            handle.geometry = result.geo;
            handle.scale = result.scale;
            handle.labels = spec.labels;
            return handle;
        }

        handle.update = function (next) {
            if (destroyed) return handle;
            if (next && typeof next === "object") {
                rawOpts = Object.assign({}, rawOpts, next);
            }
            return render();
        };

        handle.destroy = function () {
            if (destroyed) return;
            destroyed = true;
            while (svg.firstChild) svg.removeChild(svg.firstChild);
            if (svg.parentNode) svg.parentNode.removeChild(svg);
            if (ownsStyle) {
                ownsStyle = false;
                liveInstances = Math.max(0, liveInstances - 1);
                if (liveInstances === 0) removeCss();
            }
        };

        return render();
    }

    function barsStacked(container, options) {
        return createChart(container, "bars", options);
    }
    function stackedArea(container, options) {
        return createChart(container, "area", options);
    }
    function lines(container, options) {
        return createChart(container, "lines", options);
    }
    function hbars(container, options) {
        return createChart(container, "hbars", options);
    }

    return {
        version: VERSION,
        barsStacked,
        stackedArea,
        lines,
        hbars,
        // CSS complet (mode « fichier .css externe », hôtes à CSP stricte).
        getCss,
        configure,
        setStyleNonce,
        // Exposés pour les hôtes qui veulent composer (légende maison, etc.).
        tones: TONE_KEYS.slice(),
        toneColor,
        VIEW_WIDTH: VIEW_W,
    };
})();

// Exposition globale (scripts classiques de la page).
if (typeof window !== "undefined") {
    window.HolafCharts = HolafCharts;
}

// Export ESM (import { HolafCharts } from "./holaf-charts.js").
export { HolafCharts };
