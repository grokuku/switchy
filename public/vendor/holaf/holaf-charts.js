/* ═══════════════════════════════════════════════════════════════════════════
 * Holaf UI — Brique HolafCharts · version 0.6.0
 * ─────────────────────────────────────────────────────────────────────────────
 * Graphiques SVG NATIFS (createElementNS), zéro dépendance runtime, aucun
 * <canvas>. Six constructeurs, chacun rendant un handle commun
 * { el, svg, update(next), destroy() } :
 *
 *   HolafCharts.barsStacked(el, { labels, series })   barres empilées
 *   HolafCharts.barsGrouped(el, { labels, series, yCap })  barres GROUPÉES (0.6.0)
 *   HolafCharts.stackedArea(el, { labels, series })   aires empilées (1..2 séries)
 *   HolafCharts.lines(el,       { labels, series, axes })  courbes (axes dual explicite)
 *   HolafCharts.hbars(el,       { labels, values })   barres horizontales
 *   HolafCharts.pie(el,         { labels, values })   camembert / anneau (`donut`)
 *
 *   Les six acceptent `fontSizePx` (taille de texte en PIXELS RÉELS,
 *   cf. contrainte 7) : sans cette option, les tailles historiques en unités
 *   viewBox sont conservées à l'identique.
 *
 *   Les six acceptent `legend` et `colors` (0.2.0, cf. contraintes 8 et 9),
 *   ainsi que `tooltip` (0.3.0, cf. contrainte 11) : INFOBULLE AU SURVOL,
 *   opt-in, atteignable au CLAVIER. `legend.position` accepte "top" |
 *   "bottom" | "left" | "right" (0.5.0, contrainte 12 : les deux dernières
 *   transforment le conteneur en FLEX HORIZONTAL).
 *   `lines` accepte `area`, `points` et `smooth` (0.5.0, contrainte 13).
 *
 * Le handle :
 *   .el       le conteneur fourni (l'hôte y place ce qu'il veut ; la brique y
 *             met son <svg> et, si `legend` est demandé, la légende HTML) ;
 *   .svg      l'élément <svg> (jamais recréé par update(), pas de clignotement) ;
 *   .update(next)  re-rend avec les options fusionnées (next prime), MÊME <svg> ;
 *   .destroy()     retire le <svg> du conteneur, libère le <style> partagé ;
 *   .invalid / .invalidCount  valeurs < 0 ramenées à 0 ou valeurs non finies ;
 *   .tooltip / .tooltipText   panneau HTML de l'infobulle (null si l'option
 *             n'est pas demandée) et texte courant annoncé par aria-live.
 *
 * ─── CONTRAINTES DE CONCEPTION (fermes) ─────────────────────────────────────
 * 1. REPÈRE INTERNE, JAMAIS DE PIXELS. La GÉOMÉTRIE est calculée en UNITÉS
 *    VIEWBOX (1000 de large, `height` de haut) puis mise à l'échelle par le
 *    navigateur via viewBox + preserveAspectRatio="xMidYMid meet" +
 *    width:100% / height:auto. Conséquences VOULUES : aucune dimension de
 *    conteneur n'influence la géométrie, aucun écouteur `resize`, et le tracé
 *    reste NET sous un `zoom` CSS appliqué par l'hôte (le navigateur
 *    re-rastérise le SVG). Corollaire : un conteneur minuscule (1×1 px,
 *    display:none) ne peut produire ni NaN ni largeur négative.
 *    SEULE EXCEPTION (0.1.1) : les TAILLES DE POLICE, cf. contrainte 7.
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
 * 7. TEXTE LISIBLE EN PIXELS RÉELS (0.1.1, option `fontSizePx`). Un texte de
 *    10 unités dans un repère de 1000 rendu sur 640 px mesure 6,4 px réels :
 *    illisible. Quand l'hôte fournit `fontSizePx`, la brique convertit
 *    unités = px × 1000 / largeurRendue, et seule cette conversion connaît la
 *    largeur réelle : elle est mesurée par un ResizeObserver posé sur le
 *    CONTENEUR (jamais sur le <svg>, sinon le re-rendu relance l'observation
 *    → boucle), avec un re-rendu dans le MÊME <svg> (comme update()).
 *    Sans ResizeObserver (environnement de test) ou sans largeur mesurable,
 *    le repli est la largeur IMPLICITE de 1000 unités (unités = px).
 *    Sans `fontSizePx`, AUCUNE mesure n'est faite : comportement 0.1.0.
 *    Les gouttières (`pad`) suivent la taille de police en UNITÉS (plafonnées)
 *    pour que les libellés ne sortent pas du repère — la géométrie reste
 *    exprimée en unités viewBox.
 *
 * 8. COULEUR PAR ENTRÉE (`colors`, 0.2.0). `hbars` et `pie` acceptent un
 *    tableau de COULEURS : soit un NOM DE TON (`ok` / `warn` / `danger` /
 *    `accent`) — il passe alors par la chaîne var(--hc-…, …) avec repli hex de
 *    la contrainte 2 —, soit une COULEUR CSS BRUTE (hex, rgb(), oklch()…)
 *    passée TELLE QUELLE dans `fill`. Règle de longueur : tableau absent ou
 *    vide ⇒ ton `accent` partout (comportement 0.1.1 STRICTEMENT inchangé) ;
 *    UNE seule entrée ⇒ appliquée à toutes les barres / parts ; sinon entrée
 *    d'indice i, et les entrées MANQUANTES retombent sur `accent` (un tableau
 *    plus long que les données voit ses entrées en trop IGNORÉES).
 *
 * 9. LÉGENDE (`legend`, 0.2.0). `false` (défaut) ⇒ rien n'est rendu (aucun
 *    changement de DOM pour les hôtes existants) ; `true` ⇒ légende en bas ;
 *    `{ position: "top" | "bottom" }` ⇒ en haut ou en bas. La légende est du
 *    HTML DANS LE CONTENEUR (.holaf-chart__legend > __legend-item >
 *    __legend-swatch + __legend-label), JAMAIS dans le <svg> : dans le repère,
 *    elle hériterait du viewBox et se mettrait à l'échelle comme le texte —
 *    exactement le défaut corrigé par `fontSizePx` (contrainte 7). Elle est
 *    NON CLIQUABLE (aucun écouteur, aucun curseur main), mise à jour en place
 *    par update() — le <svg> n'est jamais recréé —, retirée par destroy(), et
 *    son CSS est exposé par getCss().
 *
 * 10. CAMEMBERT / ANNEAU (`pie`, 0.2.0). Arcs SVG (`path` + commande `A`),
 *    angles STRICTEMENT proportionnels à value/total, pourcentages affichés
 *    seulement au-dessus du seuil MIN_PERCENT_SHARE (5 % — en dessous, le
 *    libellé ne tiendrait pas dans l'arc), et total au centre en mode `donut`
 *    (via `format`). Le disque reste CARRÉ : rayon = min(VIEW_W, hauteur)/2 −
 *    marge, centré dans le repère (donc jamais déformé par la largeur de
 *    l'hôte, quelle qu'elle soit).
 *
 * 11. INFOBULLE AU SURVOL (`tooltip`, 0.3.0) — OPT-IN, HTML, CLAVIER.
 *    `false` / absente ⇒ AUCUN nœud, AUCUN écouteur : comportement 0.2.0
 *    STRICTEMENT inchangé. `true` ⇒ infobulle par défaut ; objet ⇒
 *    { format(value, seriesName, label), mode: "index" | "nearest" }.
 *    Elle vit en HTML ABSOLU DANS LE CONTENEUR, jamais dans le <svg> : dans le
 *    repère elle serait mise à l'échelle du viewBox (le défaut exact corrigé
 *    par `fontSizePx`, contrainte 7). Le conteneur reçoit une CLASSE dédiée
 *    (`.holaf-chart-host--tooltip`, `position: relative`) et SEULEMENT si son
 *    `position` calculé est « static » : le positionnement de l'hôte n'est
 *    jamais écrasé. La donnée d'un point est relue dans le DOM via les
 *    `data-i` déjà posés (primitives + couche de survol transparente) ; aucune
 *    géométrie n'est recalculée depuis les coordonnées du curseur.
 *    ACCESSIBILITÉ : `tabindex="0"` sur le conteneur quand l'option est
 *    active, flèches gauche/droite (plus Home/End) pour parcourir les points,
 *    région `aria-live="polite"` qui annonce libellé + séries + valeurs,
 *    ÉCHAP ferme l'infobulle. `destroy()` retire le panneau, la région
 *    d'annonce, TOUS les écouteurs, le `tabindex` et la classe de
 *    positionnement (un `pointermove` après destruction ne fait plus rien).
 *    Aucune animation, apparition INSTANTANÉE (contrainte 5).
 *
 * 11 bis. POSITIONNEMENT INDÉPENDANT DU ZOOM DE L'HÔTE (0.4.0, CORRECTIF).
 *    `style.left` / `style.top` sont des pixels LOCAUX, alors que
 *    `getBoundingClientRect()` renvoie des pixels ÉCRAN (un `zoom` CSS ou un
 *    `transform: scale()` de l'hôte y est déjà appliqué). Écrire le rect tel
 *    quel re-multipliait donc la position par le zoom : infobulle décalée de
 *    |offset| × (zoom − 1), jusqu'à +204 px hors de la carte. La conversion
 *    passe par le RAPPORT DE TAILLE — jamais par la propriété `zoom` (qui vaut
 *    « normal » hors zoom et ignore `transform`) :
 *        scaleX = rect.width / container.offsetWidth   (idem en Y)
 *        localX = (clientX − rect.left) / scaleX
 *    Le clamp se fait en px LOCAUX (`offsetWidth`/`offsetHeight` du conteneur
 *    et du panneau : jamais leur `getBoundingClientRect()`). À zoom = 1 le
 *    résultat est RIGOUREUSEMENT celui de la 0.3.0.
 *
 * 12. LÉGENDE LATÉRALE (`legend.position: "left" | "right"`, 0.5.0).
 *    `top` / `bottom` sont INCHANGÉS (conteneur en bloc, <svg> sur 100 % de la
 *    largeur). `left` / `right` posent sur le conteneur la classe
 *    `.holaf-chart-host--legend-side` (flex horizontal : graphique + colonne)
 *    et sur la légende `.holaf-chart__legend--side`. La colonne a une largeur
 *    BORNÉE (`max-width: 40 %`, contenu tronqué en ellipse) et le <svg> un
 *    PLANCHER (`min-width: 55 %`) : le graphique ne peut pas être écrasé, et
 *    la somme (55 + 40 + gouttière) reste sous 100 %, donc JAMAIS de
 *    défilement horizontal du conteneur. La colonne est le SEUL élément qui
 *    défile (`overflow-y: auto`) quand elle est plus haute que le cadre —
 *    jamais le conteneur.
 *    PIÈGE (mesure de police) : le conteneur devenant PLUS LARGE que le <svg>,
 *    la largeur de conversion de `fontSizePx` (contrainte 7) doit être celle du
 *    <svg> — la brique mesure donc le <svg> d'abord, et ne retombe sur le
 *    conteneur que si le <svg> n'a pas de largeur mesurable (jsdom, display:none).
 *    Comme la colonne naît AVEC le rendu, le <svg> peut rétrécir APRÈS la
 *    mesure : un RATTRAPAGE remesure la largeur du <svg> et, si elle a changé,
 *    refait UN rendu (au plus MAX_LAYOUT_PASSES fois) — la légende ne dépend
 *    pas de la largeur du tracé, donc la passe suivante est stable.
 *
 * 13. COURBES ENRICHIES (`lines`, 0.5.0) : `area`, `points`, `smooth`.
 *    `area` : `true` ⇒ remplissage sous la courbe à l'opacité par défaut 0,15 ;
 *    un NOMBRE ⇒ cette opacité, BORNÉE 0…1 (0 ⇒ aucun remplissage). L'aire est
 *    fermée sur la LIGNE DE BASE du tracé (elle reste donc SOUS la courbe et
 *    dans le cadre) et toutes les aires sont dessinées AVANT toutes les
 *    courbes : une aire ne masque jamais une autre série.
 *    `points` : `true` ⇒ un marqueur (rayon 3 unités) par point ; un NOMBRE ⇒ ce
 *    rayon, BORNÉ 0…10 (0 ⇒ aucun marqueur). ESPACEMENT AUTOMATIQUE au-delà de
 *    POINT_SPACING_THRESHOLD (60) points FINIS par série : un point sur
 *    ceil(n / 60) — 168 points donnent 56 marqueurs au lieu de 168 (une bouillie).
 *    `smooth` : `true` ⇒ lissage MODÉRÉ (tension 0,4) ; un NOMBRE ⇒ tension
 *    BORNÉE 0…1 (0 ⇒ segments droits). ABSENT ⇒ segments droits, chemin
 *    RIGOUREUSEMENT identique à la 0.4.0 (uniquement des commandes `L`).
 *    Le lissage ne peut PAS sortir du cadre : les points de contrôle des
 *    cubiques sont CLAMPÉS dans [x0, x1] × [y0, y1], et une cubique reste dans
 *    l'enveloppe convexe de ses points de contrôle. Les MARQUEURS restent sur
 *    les points RÉELS (jamais sur la courbe lissée). Sur un trou (`null`) : ni
 *    aire ni marqueur — le trou reste un trou.
 *
 * 14. BARRES GROUPÉES (`barsGrouped`, 0.6.0) — plusieurs séries CÔTE À CÔTE
 *    dans la bande de chaque catégorie (séries[0] à gauche, puis à droite).
 *    `null` = TROU : AUCUNE barre n'est dessinée pour cette série à cette
 *    catégorie — jamais une barre de 0 (respect strict de « null ≠ 0 »).
 *    PLAFOND D'ÉCHELLE (`yCap`, nombre fini > 0) : l'axe s'arrête exactement à
 *    cette valeur (graduations régulières = yCap / `ticks`) et toute valeur qui
 *    la dépasse est TRONQUÉE : la barre devient un POLYGONE À SOMMET EN DENTS
 *    DE SCIE, sa valeur RÉELLE est écrite au-dessus (`format(v) + " ↑"`), et
 *    la légende reçoit une entrée qui DIT que l'échelle est plafonnée — un pic
 *    hors échelle reste donc lisible ET honnête (valeur réelle affichée,
 *    jamais confondue avec le plafond). Sans `yCap`, l'échelle est la même
 *    échelle « ronde » que les autres types et rien n'est tronqué.
 *    Deux étiquettes de valeurs tronquées ne se chevauchent jamais : la
 *    seconde (et les suivantes) est omise si sa place est déjà prise — la
 *    donnée reste dans l'infobulle, la légende et l'aria-label.
 *    `barsGrouped` accepte `legend`, `tooltip`, `fontSizePx`, `colors`,
 *    `unit`, `format`, `ticks`, `height`, `axes`, `aria`, `labelEvery`.
 *
 * ─── HORS PÉRIMÈTRE (voir js/README-holaf-charts.md) ────────────────────────
 * zoom / pan · légendes cliquables · export image · animations · double axe
 * AUTOMATIQUE (celui de `lines` doit être demandé explicitement) · conversion
 * de fuseau horaire (les libellés sont fournis bruts par l'hôte) · séries
 * négatives (toute valeur < 0 est ramenée à 0 et signalée par handle.invalid) ·
 * TEXTE EN PIXELS RÉELS pour la GÉOMÉTRIE (seules les POLICES sont converties) ·
 * taille de texte par rôle (axe / valeur / sur-titre : `fontSizePx` s'applique
 * aux trois) · recalcul de la géométrie au resize (seules les polices sont
 * recalculées) · interpolation des TROUS (un `null` coupe la courbe : il n'est
 * ni comblé ni lissé au travers).
 *
 * Fichier DUAL : module ES (export) + global window.HolafCharts — se charge
 * via <script type="module"> ou `import { HolafCharts }`.
 * ═════════════════════════════════════════════════════════════════════════ */

const HolafCharts = (function () {
    "use strict";

    const VERSION = "0.6.0";

    // ─── Constantes ──────────────────────────────────────────────────────────
    const SVG_NS = "http://www.w3.org/2000/svg";
    const CSS_ID = "holaf-chart-style";

    // Largeur du repère interne (unités viewBox) : fixe, donc la géométrie ne
    // dépend JAMAIS de la taille réelle du conteneur.
    const VIEW_W = 1000;
    const DEFAULT_HEIGHT = 220;
    const DEFAULT_TICKS = 4; // nombre d'INTERVALLES de l'axe Y (→ 5 graduations)
    const MAX_X_LABELS = 8; // cible de `labelEvery` auto (densité)
    // Tailles HISTORIQUES en unités viewBox (comportement 0.1.0, conservé tel
    // quel quand `fontSizePx` n'est pas fourni).
    const FONT = { axis: 10, value: 9, caption: 10 };
    // Taille de texte en PIXELS RÉELS : valeur documentée par défaut de
    // l'option `fontSizePx` (opt-in). Bornes de sécurité : un texte de 4 px
    // reste illisible, un texte de 60 px tient à peine dans le repère.
    const DEFAULT_FONT_PX = 11;
    const MIN_FONT_PX = 8;
    const MAX_FONT_PX = 48;
    // Tolérance de largeur (px) en deçà de laquelle un ResizeObserver ne
    // déclenche PAS de re-rendu (anti-boucle + anti-clignotement sous zoom).
    const WIDTH_EPSILON = 0.5;
    const CHAR_W = 0.62; // largeur moyenne d'un glyphe, en multiple de font-size
    const MIN_BAR_W = 1; // plancher de largeur de barre (unités viewBox)
    const GUTTER_RATIO = 0.28; // part de la bande laissée vide entre deux barres
    const MAX_LABEL_CHARS = 18;

    // ─── Camembert / anneau (0.2.0) ────────────────────────────────────────────
    const DEFAULT_PIE_HEIGHT = 320; // hauteur de repère par défaut d'un `pie`
    const PIE_MARGIN = 10; // marge autour du disque (unités viewBox)
    // Seuil d'AFFICHAGE des pourcentages : en dessous de 5 % de la surface, le
    // libellé (« 3 % ») déborde de son arc ⇒ il est MASQUÉ (la part reste
    // visible et présente dans la légende et dans `data-share`).
    const MIN_PERCENT_SHARE = 0.05;
    // Épaisseur relative de l'anneau : `donut: true` ⇒ 42 % du rayon ; un
    // nombre est borné à 5…95 % (0 ou 100 % dégénéreraient le tracé).
    const DONUT_THICKNESS = 0.42;
    const DONUT_MIN_THICKNESS = 0.05;
    const DONUT_MAX_THICKNESS = 0.95;
    // Encre des pourcentages : texte BLANC + HALO sombre (`paint-order: stroke`),
    // seule combinaison lisible sur N'IMPORTE quel ton — un thème clair fonce ses
    // tons (ok #15803d) et un thème sombre les éclaircit (#34d399) : une encre
    // fixe serait illisible dans l'un des deux. Surchargeable côté hôte, replis
    // hex/rgba obligatoires (contrainte 2).
    const PIE_LABEL_INK = "var(--hc-pie-text, #ffffff)";
    const PIE_LABEL_HALO = "var(--hc-pie-halo, rgba(12, 14, 17, 0.72))";
    // Part de la largeur du TROU central qu'un total peut occuper, et largeur
    // moyenne d'un glyphe (même constante que les libellés d'axes, CHAR_W).
    const PIE_TOTAL_FILL = 0.86;

    // ─── Lignes enrichies (0.5.0) ─────────────────────────────────────────────
    // `area` : opacité du remplissage sous la courbe. `true` ⇒ 0,15 ; un nombre
    // est BORNÉ à 0…1 (0 ⇒ aucun chemin d'aire).
    const DEFAULT_AREA_OPACITY = 0.15;
    const MAX_AREA_OPACITY = 1;
    // `points` : rayon d'un marqueur en unités viewBox. `true` ⇒ 3 ; un nombre
    // est BORNÉ à 0…10 (0 ⇒ aucun marqueur).
    const DEFAULT_POINT_RADIUS = 3;
    const MAX_POINT_RADIUS = 10;
    // SEUIL D'ESPACEMENT des marqueurs : au-delà de 60 points FINIS dans une
    // série, un marqueur tous les ceil(n / 60) (168 points ⇒ 56 marqueurs).
    const POINT_SPACING_THRESHOLD = 60;
    // `smooth` : tension du lissage, BORNÉE 0…1. `true` ⇒ 0,4 (modéré) ;
    // 0 ⇒ segments droits (comportement historique, chemin identique).
    const DEFAULT_SMOOTH_TENSION = 0.4;
    const MAX_SMOOTH_TENSION = 1;

    // ─── Barres groupées (0.6.0) ───────────────────────────────────────────
    // Profondeur de la DENT DE SCIE d'une barre tronquée, en multiple de la
    // taille de police (une dent plus petite qu'un trait ne se verrait pas) et
    // bornée par la largeur de la barre : elle ne dépasse jamais la barre.
    const CLIP_TOOTH_RATIO = 0.7;
    // Hauteur réservée AU-DESSUS du sommet en dents de scie pour écrire la
    // valeur réelle, en multiple de la taille de police.
    const CLIP_LABEL_RATIO = 1.5;

    // ─── Légende latérale (0.5.0) ─────────────────────────────────────────────
    // Classe de MISE EN PAGE posée sur le CONTENEUR (jamais la propriété en
    // ligne) et seulement pour position "left" / "right" : le conteneur devient
    // un FLEX HORIZONTAL (graphique + colonne de légende). Retirée par
    // destroy() et dès que la légende repasse en haut / en bas ou disparaît.
    const HOST_LEGEND_SIDE_CLASS = "holaf-chart-host--legend-side";
    const LEGEND_SIDE_CLASS = "holaf-chart__legend--side";
    // Nombre maximal de RATTRAPAGES de mise en page par rendu (cf. contrainte 12).
    const MAX_LAYOUT_PASSES = 2;

    // ─── Infobulle (0.3.0) ────────────────────────────────────────────────────
    // Écart en PIXELS RÉELS entre le curseur et le panneau : il ne doit jamais
    // masquer le point survolé. Marge minimale aux bords de la carte quand le
    // panneau doit basculer (gauche / haut) puis être ramené dans les bornes.
    const TOOLTIP_GAP = 12;
    const TOOLTIP_EDGE = 4;
    // Classe de POSITIONNEMENT posée sur le CONTENEUR (jamais la propriété en
    // ligne) : elle n'est ajoutée que si le `position` calculé de l'hôte est
    // « static », pour ne jamais écraser un contexte déjà posé (absolute,
    // sticky…). Retirée par destroy().
    const HOST_TOOLTIP_CLASS = "holaf-chart-host--tooltip";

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
        // Libellés d'axes / de catégories / valeurs de bout de barre : la clé
        // `text-muted` seule donnait un gris TROP SOMBRE sur les cartes (on la
        // distingue à peine). On préfère le TEXTE du thème (`--holaf-text`,
        // éclairci par la rampe holaf : ≥ 4,5:1 sur les 4 paliers de surface),
        // en gardant `--hc-text` comme point de surcharge côté hôte et un
        // repli HEX OBLIGATOIRE (cf. contrainte 2) choisi pour rester ≥ 3:1
        // AUSSI BIEN sur une carte sombre (#161616 → 5,68:1) que sur une carte
        // blanche (3,19:1) : un hex « très clair » serait illisible en clair.
        label: "var(--hc-text, var(--holaf-text, #8a9199))",
    };

    const KIND = {
        bars: "Barres empilées",
        grouped: "Barres groupées",
        area: "Aires empilées",
        lines: "Courbes",
        hbars: "Barres horizontales",
        pie: "Camembert",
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
.holaf-chart__caption,
.holaf-chart__pie-percent,
.holaf-chart__total,
.holaf-chart__empty-label {
    font-family: inherit;
}
/* LÉGENDE (0.2.0) : HTML DANS LE CONTENEUR, jamais dans le <svg> (dans le
   repère elle serait mise à l'échelle du viewBox, comme le texte). Elle est
   NON CLIQUABLE : aucun curseur main, aucun écouteur. */
.holaf-chart__legend {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 14px;
    margin: 6px 0 0;
    padding: 0;
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1.4;
    color: var(--hc-text, var(--holaf-text, #8a9199));
    cursor: default;
}
.holaf-chart__legend--top {
    margin: 0 0 6px;
}
.holaf-chart__legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    white-space: nowrap;
    cursor: default;
}
.holaf-chart__legend-swatch {
    flex: 0 0 auto;
    width: 10px;
    height: 10px;
    border-radius: 2px;
    background: currentColor;
}
.holaf-chart__legend-label {
    font-size: inherit;
}
/* LÉGENDE LATÉRALE (0.5.0) : conteneur FLEX HORIZONTAL — graphique + colonne
   de légende. Posée UNIQUEMENT pour legend.position "left" | "right" : pour
   "top" / "bottom", RIEN ne change (le conteneur reste en bloc et le <svg>
   occupe 100 % de la largeur). Somme bornée : 55 % (plancher du graphique) +
   40 % (plafond de la colonne) + la gouttière < 100 % ⇒ JAMAIS de défilement
   horizontal du conteneur. La colonne est le SEUL élément qui défile. */
.holaf-chart-host--legend-side {
    display: flex;
    flex-direction: row;
    align-items: flex-start;
}
.holaf-chart-host--legend-side > .holaf-chart {
    flex: 1 1 auto;
    min-width: 55%;
}
.holaf-chart-host--legend-side > .holaf-chart__legend {
    flex: 0 0 auto;
    align-self: stretch;
    box-sizing: border-box;
    min-width: 0;
    max-width: 40%;
    max-height: 100%;
    margin: 0 0 0 10px;
    overflow-x: hidden;
    overflow-y: auto;
    /* La gouttière de barre de défilement est RÉSERVÉE : sans elle, l'apparition
       de la barre élargit la colonne de ~15 px, donc rétrécit le <svg> APRÈS la
       mesure de police (largeur instable = police fausse de ~3 %). */
    scrollbar-gutter: stable;
}
.holaf-chart__legend--side {
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: flex-start;
    justify-content: flex-start;
    gap: 4px;
}
.holaf-chart__legend--side .holaf-chart__legend-item {
    max-width: 100%;
}
.holaf-chart__legend--side .holaf-chart__legend-label {
    overflow: hidden;
    text-overflow: ellipsis;
}
/* INFOBULLE (0.3.0) : panneau HTML ABSOLU DANS LE CONTENEUR, jamais dans le
   <svg> (dans le repère il serait mis à l'échelle du viewBox, comme le texte).
   Aucun mouvement : apparition INSTANTANÉE (contrainte 5) — ni keyframes ni
   durée, toute la mécanique de survol est un simple basculement d'état. */
.holaf-chart-host--tooltip {
    position: relative;
}
.holaf-chart-host--tooltip:focus-visible {
    outline: 2px solid var(--hc-focus-ring, var(--holaf-accent, #f29a2d));
    outline-offset: 2px;
}
.holaf-chart__tooltip {
    position: absolute;
    z-index: 3;
    box-sizing: border-box;
    max-width: 280px;
    padding: 6px 8px;
    border-radius: 6px;
    border: 1px solid var(--hc-tooltip-border, var(--holaf-border, #494a4d));
    background: var(--hc-tooltip-bg, var(--holaf-surface-raised, #313233));
    color: var(--hc-tooltip-text, var(--holaf-text, #eff2f6));
    box-shadow: var(--hc-tooltip-shadow, 0 4px 14px rgba(0, 0, 0, 0.36));
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1.35;
    text-align: left;
    white-space: nowrap;
    pointer-events: none;
}
.holaf-chart__tooltip[hidden] {
    display: none;
}
.holaf-chart__tooltip-label {
    font-weight: 600;
    color: var(--hc-tooltip-label, var(--holaf-text, #eff2f6));
}
.holaf-chart__tooltip-row {
    display: flex;
    align-items: baseline;
    gap: 6px;
}
.holaf-chart__tooltip-swatch {
    flex: 0 0 auto;
    align-self: center;
    width: 8px;
    height: 8px;
    border-radius: 2px;
    background: currentColor;
}
.holaf-chart__tooltip-name {
    color: var(--hc-tooltip-name, var(--holaf-text-muted, #babec4));
}
.holaf-chart__tooltip-value {
    font-variant-numeric: tabular-nums;
}
/* Région d'annonce du parcours clavier : VISUELLEMENT MASQUÉE mais dans
   l'arbre d'accessibilité (display:none la rendrait muette). */
.holaf-chart__live {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
}
/* Cible de survol TRANSPARENTE (une par index, seulement si tooltip). */
.holaf-chart__hit {
    fill: transparent;
    stroke: none;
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

    // ─── Couleurs par entrée (`colors`, 0.2.0) ────────────────────────────────
    // Une entrée est SOIT un nom de ton (`ok` / `warn` / `danger` / `accent`)
    // ⇒ chaîne var(--hc-…, …) avec repli hex (contrainte 2), SOIT une couleur
    // CSS brute ⇒ passée TELLE QUELLE dans `fill` / `background` (l'hôte sait
    // ce qu'il fait : hex, rgb(), oklch(), currentColor…).
    function entryColor(value) {
        if (typeof value === "string") {
            const key = value.trim();
            if (TONES[key]) return toneColor(key);
            if (key) return key;
        }
        return toneColor("accent");
    }
    // Couleur de l'entrée `i` : tableau ABSENT/vide ⇒ ton accent (rendu 0.1.1
    // strictement inchangé) ; UNE seule entrée ⇒ appliquée à toutes ; sinon
    // entrée d'indice i et repli sur `accent` quand le tableau est plus court.
    function colorAt(list, i) {
        if (!Array.isArray(list) || !list.length) return toneColor("accent");
        if (list.length === 1) return entryColor(list[0]);
        return i >= 0 && i < list.length ? entryColor(list[i]) : toneColor("accent");
    }
    // Légende : false/absent ⇒ null (aucun DOM) ; true ⇒ en bas ; objet ⇒
    // `position` ("top" | "bottom" | "left" | "right", tout le reste vaut
    // "bottom"). "left" / "right" passent le conteneur en flex horizontal
    // (0.5.0, contrainte 12).
    function parseLegend(raw) {
        if (raw === true) return { position: "bottom" };
        if (raw && typeof raw === "object") {
            const p = raw.position;
            const position = p === "top" || p === "left" || p === "right" ? p : "bottom";
            return { position };
        }
        return null;
    }
    // Étiquette de pourcentage : entier au-dessus de 10 %, un dixième en
    // dessous (virgule décimale française).
    function pctLabel(share) {
        const pct = share * 100;
        const rounded = pct >= 10 ? Math.round(pct) : Math.round(pct * 10) / 10;
        return String(rounded).replace(".", ",") + " %";
    }

    // Légende d'un graphique à séries : une entrée par série (nom + couleur du
    // ton), exactement ce qu'un hôte recomposait à la main avant 0.2.0.
    function seriesLegend(spec) {
        const items = [];
        for (let s = 0; s < spec.series.length; s++) {
            items.push({ label: spec.series[s].name, color: toneColor(spec.series[s].tone) });
        }
        return items;
    }

    // ─── Infobulle (`tooltip`, 0.3.0) ─────────────────────────────────────────
    // `false` / absente ⇒ null : AUCUN nœud et AUCUN écouteur (comportement
    // 0.2.0 strictement inchangé). `true` ⇒ réglages par défaut. Objet ⇒
    // `format(value, seriesName, label)` et `mode` :
    //   "index"   (défaut) : le libellé + une ligne par série de cet index ;
    //   "nearest"          : une seule ligne, la série la plus proche du
    //                        curseur (approximation verticale, cf.
    //                        pointerApproxValue côté instance).
    function parseTooltip(raw) {
        if (raw === true) return { format: null, mode: "index" };
        if (raw && typeof raw === "object") {
            return {
                format: typeof raw.format === "function" ? raw.format : null,
                mode: raw.mode === "nearest" ? "nearest" : "index",
            };
        }
        return null;
    }
    // Valeur d'une ligne : `format` de l'infobulle > `format` du graphique,
    // puis UNITÉ (jamais dupliquée : si l'hôte la met déjà dans sa chaîne, il
    // la laisse hors de `format` ou n'utilise pas `unit`).
    function tooltipValue(spec, tt, value, name, label) {
        const fmt = (tt && tt.format) || spec.format;
        let out;
        try {
            out = String(fmt(value, name, label));
        } catch (e) {
            out = String(defaultFormat(value));
        }
        return spec.unit ? out + " " + spec.unit : out;
    }
    // Contenu d'infobulle pour un index donné, construit UNIQUEMENT depuis le
    // spec (données déjà nettoyées par buildSpec) : aucune géométrie, aucune
    // valeur inventée. `null` ⇒ rien à montrer (trou, série vide, index hors
    // bornes, somme nulle d'un camembert) : l'infobulle est MASQUÉE.
    function tooltipContent(spec, index, approxValue) {
        if (!(index >= 0) || index >= spec.n) return null;
        const tt = spec.tooltip;
        const label = spec.labelAt(index);
        const rows = [];
        if (spec.type === "pie") {
            const v = spec.values[index];
            if (typeof v !== "number" || !(v > 0)) return null;
            let total = 0;
            for (let i = 0; i < spec.values.length; i++) {
                const x = spec.values[i];
                if (typeof x === "number" && x > 0) total += x;
            }
            if (!(total > 0)) return null;
            rows.push({
                name: "",
                value: tooltipValue(spec, tt, v, label, label) + " · " + pctLabel(v / total),
                color: colorAt(spec.colors, index),
            });
        } else if (spec.type === "hbars") {
            const v = spec.values[index];
            if (typeof v !== "number") return null;
            rows.push({
                name: "",
                value: tooltipValue(spec, tt, v, label, label),
                color: colorAt(spec.colors, index),
            });
        } else {
            // Une ligne par série FINIE à cet index : un trou n'affiche ni 0 ni
            // « — », la ligne est ABSENTE (aucune fausse valeur).
            let best = null;
            for (let s = 0; s < spec.series.length; s++) {
                const v = spec.series[s].clean[index];
                if (typeof v !== "number") continue;
                const name = spec.series[s].name;
                const row = {
                    name,
                    value: tooltipValue(spec, tt, v, name, label),
                    color: toneColor(spec.series[s].tone),
                };
                rows.push(row);
                if (tt.mode === "nearest" && typeof approxValue === "number") {
                    const d = Math.abs(v - approxValue);
                    if (best === null || d < best.d) best = { d, row };
                }
            }
            if (tt.mode === "nearest" && best) {
                rows.length = 0;
                rows.push(best.row);
            }
        }
        if (!rows.length) return null;
        return { label, rows, index };
    }
    // Texte à plat (région aria-live, journalisation, tests) : même contenu que
    // le panneau, sans balisage.
    function tooltipText(content) {
        if (!content) return "";
        const parts = [];
        if (content.label) parts.push(content.label);
        for (let i = 0; i < content.rows.length; i++) {
            const row = content.rows[i];
            parts.push(row.name ? row.name + " : " + row.value : row.value);
        }
        return parts.join(" — ");
    }

    // ─── Couche de survol (0.3.0) ─────────────────────────────────────────────
    // Cibles TRANSPARENTES, une par index, posées SEULEMENT quand `tooltip`
    // est actif : à 168 points, viser une barre large de 1,4 unité serait
    // illusoire — la cible est la BANDE ENTIÈRE (toute la hauteur du tracé pour
    // les types cartésiens, toute la largeur pour `hbars`). Elles portent
    // `data-i` comme les primitives : la résolution de la donnée RELIT LE DOM,
    // elle ne recalcule jamais une géométrie depuis le curseur.
    function renderHitLayer(root, spec, geo) {
        if (!spec.tooltip || !geo) return null;
        const rows = Math.max(1, spec.n);
        const horizontal = spec.type === "hbars";
        const band = horizontal ? Math.max(1, geo.plotH) / rows : geo.band;
        const g = decor(mk("g", { class: "holaf-chart__hits" }, root));
        for (let i = 0; i < rows; i++) {
            const attrs = {
                class: "holaf-chart__hit",
                fill: "transparent",
                stroke: "none",
                "pointer-events": "all",
                "data-i": i,
            };
            if (horizontal) {
                attrs.x = r2(geo.x0);
                attrs.y = r2(geo.y0 + band * i);
                attrs.width = r2(geo.plotW);
                attrs.height = r2(band);
            } else {
                attrs.x = r2(geo.x0 + geo.band * i);
                attrs.y = r2(geo.y0);
                attrs.width = r2(geo.band);
                attrs.height = r2(geo.plotH);
            }
            decor(mk("rect", attrs, g));
        }
        return g;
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
                fill: o.fill || INK.label,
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

    function buildSpec(type, raw, renderedWidth) {
        const o = raw || {};
        const counter = { invalid: 0, reasons: {} };

        // ── Taille de texte : PIXELS RÉELS → unités viewBox (`fontSizePx`).
        // Sans l'option : `fontPx` reste null et les unités historiques FONT
        // sont conservées à l'identique (aucune mesure, comportement 0.1.0).
        const rawPx = toNum(o.fontSizePx, NaN);
        const hasPx = Number.isFinite(rawPx) && rawPx > 0;
        const fontPx = hasPx ? Math.min(MAX_FONT_PX, Math.max(MIN_FONT_PX, rawPx)) : null;
        // Largeur servant à la conversion : la largeur RENDUE si elle est
        // connue, sinon le repli implicite du repère (1000 unités ⇒ unités = px).
        const width = Number.isFinite(renderedWidth) && renderedWidth > 0 ? renderedWidth : VIEW_W;
        const fontUnits = hasPx ? r2((fontPx * VIEW_W) / width) : 0;
        const font = hasPx ? { axis: fontUnits, value: fontUnits, caption: fontUnits } : FONT;
        const labels = Array.isArray(o.labels)
            ? o.labels.map((l) => (l === null || l === undefined ? "" : String(l)))
            : [];

        const series = normalizeSeries(o.series);
        series.forEach((s) => {
            s.clean = cleanList(s.values, counter);
        });
        const values = Array.isArray(o.values) ? cleanList(o.values, counter) : [];

        // `donut` (0.2.0) : absent / false / 0 ⇒ camembert plein ; `true` ⇒
        // anneau d'épaisseur par défaut ; un nombre ⇒ épaisseur RELATIVE au
        // rayon (bornée 0,05…0,95 : 0 ou 1 dégénéreraient le tracé).
        let donut = 0;
        if (o.donut === true) {
            donut = DONUT_THICKNESS;
        } else if (typeof o.donut === "number" && Number.isFinite(o.donut) && o.donut > 0) {
            donut = Math.min(DONUT_MAX_THICKNESS, Math.max(DONUT_MIN_THICKNESS, o.donut));
        }

        // ── Courbes enrichies (0.5.0, contrainte 13) : opacité d'aire, rayon de
        // marqueur et tension de lissage. 0 ⇒ option DÉSACTIVÉE (aucun nœud).
        let areaOpacity = 0;
        if (o.area === true) areaOpacity = DEFAULT_AREA_OPACITY;
        else if (typeof o.area === "number" && Number.isFinite(o.area) && o.area > 0) {
            areaOpacity = Math.min(MAX_AREA_OPACITY, o.area);
        }
        let pointRadius = 0;
        if (o.points === true) pointRadius = DEFAULT_POINT_RADIUS;
        else if (typeof o.points === "number" && Number.isFinite(o.points) && o.points > 0) {
            pointRadius = Math.min(MAX_POINT_RADIUS, o.points);
        }
        // Tension : 0 (défaut) = segments DROITS, chemin identique à la 0.4.0.
        let smooth = 0;
        if (o.smooth === true) smooth = DEFAULT_SMOOTH_TENSION;
        else if (typeof o.smooth === "number" && Number.isFinite(o.smooth) && o.smooth > 0) {
            smooth = Math.min(MAX_SMOOTH_TENSION, o.smooth);
        }
        // Plafond d'échelle (`yCap`, 0.6.0 — `barsGrouped`) : nombre fini > 0 ⇒
        // l'axe s'arrête à cette valeur et les barres au-delà sont TRONQUÉES
        // (dents de scie + valeur réelle + entrée de légende). 0 / absent /
        // invalide ⇒ aucune troncature (échelle « ronde » habituelle).
        let yCap = 0;
        if (typeof o.yCap === "number" && Number.isFinite(o.yCap) && o.yCap > 0) yCap = o.yCap;
        // Hauteur par défaut : un camembert carré n'a pas besoin de 220 unités
        // de haut sur 1000 de large (le disque serait minuscule).
        const defaultHeight = type === "pie" ? DEFAULT_PIE_HEIGHT : DEFAULT_HEIGHT;
        const rawHeight = toNum(o.height, defaultHeight);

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
            height: rawHeight > 0 ? rawHeight : defaultHeight,
            explicitAria: typeof o.aria === "string" && o.aria ? String(o.aria) : null,
            explicitEvery: toInt(o.labelEvery, 0, 0, 1000000),
            className: o.className ? String(o.className) : "",
            max: toNum(o.max, 0),
            // Couleurs par entrée (`colors`) : copie défensive du tableau.
            colors: Array.isArray(o.colors) ? o.colors.slice() : null,
            // Légende : null (aucune) ou { position: "top" | "bottom" }.
            legend: parseLegend(o.legend),
            // Infobulle : null (aucune, défaut) ou { format, mode }.
            tooltip: parseTooltip(o.tooltip),
            donut,
            // Courbes enrichies (`lines`, 0.5.0) : 0 ⇒ désactivé.
            areaOpacity,
            pointRadius,
            smooth,
            // Plafond d'échelle (`barsGrouped`, 0.6.0) : 0 ⇒ aucun plafond.
            yCap,
            // Seuil d'espacement des marqueurs (exposé pour les tests et les
            // hôtes qui veulent prévenir leur utilisateur).
            pointSpacingThreshold: POINT_SPACING_THRESHOLD,
            showPercent: o.showPercent !== false,
            // Taille de texte : px demandés (null = mode historique), largeur
            // réelle de la conversion et unités de police qui en découlent.
            fontPx,
            renderedWidth: width,
            font,
            axes: {},
            counter,
        };
        if (spec.height < 60) spec.height = 60;
        if (spec.height > 4000) spec.height = 4000;

        // `labelEvery` auto : on vise AU PLUS MAX_X_LABELS libellés (densité).
        // En mode pixels, un texte plus grand occupe plus de place : on élargit
        // le pas pour que les libellés ne se chevauchent pas (approximation en
        // unités viewBox : largeur du libellé le plus long ÷ largeur de bande).
        if (spec.explicitEvery > 0) {
            spec.every = spec.explicitEvery;
        } else {
            spec.every = Math.max(1, Math.ceil(Math.max(1, n) / MAX_X_LABELS));
            if (spec.fontPx !== null && n > 1) {
                const plotW = Math.max(1, VIEW_W - 70); // gouttières usuelles
                const band = plotW / n;
                // Libellé effectif : les longs sont TRONQUÉS, on plafonne.
                let longest = 1;
                for (let i = 0; i < labels.length; i++) {
                    if (labels[i].length > longest) longest = labels[i].length;
                }
                const chars = Math.min(longest, 6);
                const need = spec.font.axis * (CHAR_W * chars + 0.8); // + marge
                spec.every = Math.max(spec.every, Math.ceil(need / band));
            }
        }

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

    // ─── Gouttières et polices (unités viewBox) ──────────────────────────────
    // Facteur appliqué aux GOUTTIÈRES en mode pixels : un texte plus grand a
    // besoin de plus de place EN UNITÉS (le repère est fixe). Plafonné pour
    // qu'un texte énorme ne mange pas tout le tracé.
    function padScale(spec) {
        if (spec.fontPx === null) return 1;
        const k = spec.font.axis / FONT.axis;
        return Math.min(2.6, Math.max(1, k));
    }
    // `leftCap` : plafond spécifique à la gouttière gauche (barres horizontales,
    // dont les libellés de rang sont longs : on ne leur sacrifie pas le tracé).
    function padFor(pad, spec, leftCap) {
        const k = padScale(spec);
        if (k === 1) return pad;
        const kl = leftCap === undefined ? k : Math.min(k, leftCap);
        return {
            left: r2(pad.left * kl),
            right: r2(pad.right * k),
            top: r2(pad.top * k),
            bottom: r2(pad.bottom * k),
        };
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
    // `fill` (0.6.0) : couleur des LIBELLÉS de cet axe — l'axe droit d'un graphe
    // à deux axes porte la couleur de SA série (la gauche celle de la sienne),
    // pour que l'on sache d'un coup d'œil quelle échelle va avec quelle courbe.
    // Absent ⇒ encre habituelle (comportement inchangé).
    function renderYAxis(parent, geo, scale, spec, side, fill) {
        const right = side === "right";
        const ink = fill || INK.label;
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
                fontSize: spec.font.axis,
                fill: ink,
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
            Math.max(3, Math.floor(slotW / (spec.font.axis * CHAR_W)))
        );
        for (let i = 0; i < geo.n; i += every) {
            const raw = spec.labelAt(i);
            const cx = geo.x0 + geo.band * (i + 0.5);
            const cut = clampText(raw, maxChars);
            text(
                g,
                "holaf-chart__label holaf-chart__label--x",
                cx,
                geo.y1 + spec.font.axis + 6,
                cut.text,
                {
                    anchor: "middle",
                    fontSize: spec.font.axis,
                    fill: INK.label,
                    title: cut.truncated ? raw : null,
                }
            );
        }
        return g;
    }

    // ─── Sur-titre (unité / axes) ────────────────────────────────────────────
    // `inks` (0.6.0) : `{ left, right }` — couleur des deux sur-titres, alignée
    // sur celle des libellés de l'axe correspondant (graphe à deux axes).
    function renderCaption(parent, spec, geo, inks) {
        const g = decor(mk("g", { class: "holaf-chart__captions" }, parent));
        const leftInk = (inks && inks.left) || INK.label;
        const rightInk = (inks && inks.right) || INK.label;
        const left = spec.axes.left || spec.unit;
        if (left) {
            text(g, "holaf-chart__caption", geo.x0, geo.y0 - 4, left, {
                anchor: "start",
                fontSize: spec.font.caption,
                fill: leftInk,
            });
        }
        if (spec.axes.right) {
            text(g, "holaf-chart__caption", geo.x1, geo.y0 - 4, spec.axes.right, {
                anchor: "end",
                fontSize: spec.font.caption,
                fill: rightInk,
            });
        }
        return g;
    }

    // ─── Rendu : barres empilées ─────────────────────────────────────────────
    // Ordre d'empilement : series[0] au plus BAS (à la ligne de base), les
    // suivantes empilées dessus.
    function renderBarsStacked(root, spec) {
        const pad = padFor({ left: 54, right: 16, top: 16, bottom: 30 }, spec);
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
        return { totals, geo, scale, legend: seriesLegend(spec) };
    }

    // ─── Rendu : barres groupées (0.6.0, contrainte 14) ───────────────────────
    // Une barre PAR SÉRIE ET PAR CATÉGORIE, côte à côte dans la bande de la
    // catégorie (series[0] à gauche, series[1] à sa droite…).
    //   – `null` = TROU : aucune barre pour cette série à cette catégorie
    //     (jamais une barre de 0 : `null` ≠ `0`) ;
    //   – `yCap` : échelle linéaire PLAFONNÉE ; une valeur qui la dépasse est
    //     dessinée en barre TRONQUÉE (sommet en dents de scie) avec sa valeur
    //     RÉELLE écrite au-dessus (`format(v) + " ↑"`).
    function renderBarsGrouped(root, spec) {
        const pad = padFor({ left: 54, right: 16, top: 16, bottom: 30 }, spec);
        const geo = cartesianGeo(spec, pad);
        const seriesCount = Math.max(1, spec.series.length);

        // Maximum FINI de TOUTES les séries (un trou n'est jamais compté).
        let maxValue = 0;
        for (let s = 0; s < spec.series.length; s++) {
            const clean = spec.series[s].clean;
            for (let i = 0; i < geo.n; i++) {
                const v = clean[i];
                if (typeof v === "number" && v > maxValue) maxValue = v;
            }
        }
        // `yCap` : échelle EXACTEMENT plafonnée (graduations régulières =
        // yCap / `ticks`) ; sinon échelle « ronde » habituelle.
        const capped = spec.yCap > 0;
        const scale = capped
            ? { max: spec.yCap, step: spec.yCap / spec.ticks, intervals: spec.ticks }
            : niceScale(maxValue, spec.ticks);

        renderYAxis(root, geo, scale, spec, "left");

        // Largeur du GROUPE (une catégorie) : même gouttière que les barres
        // empilées ; chaque série reçoit un créneau égal du groupe, avec une
        // petite gouttière interne (12 % du créneau, plafonnée à 2 unités).
        const groupW = barWidthFor(geo.band);
        const slotW = groupW / seriesCount;
        const barW = Math.max(0.5, slotW - Math.min(slotW * 0.12, 2));
        const slotX = (i, s) =>
            geo.x0 + geo.band * (i + 0.5) - groupW / 2 + slotW * s + (slotW - barW) / 2;

        // Sommet en dents de scie : profondeur bornée par la barre, et place
        // réservée AU-DESSUS pour écrire la valeur réelle (sans sortir du cadre).
        const tooth = Math.max(2, Math.min(barW * 0.8, spec.font.value * CLIP_TOOTH_RATIO));
        const cutGap = Math.min(geo.plotH * 0.4, Math.max(2, spec.font.value * CLIP_LABEL_RATIO));
        const cutTop = geo.y0 + cutGap;

        const seriesG = decor(mk("g", { class: "holaf-chart__series" }, root));
        const clipped = [];
        for (let s = 0; s < spec.series.length; s++) {
            const serie = spec.series[s];
            const fill = toneColor(serie.tone);
            for (let i = 0; i < geo.n; i++) {
                const v = serie.clean[i];
                if (typeof v !== "number") continue; // TROU : aucune barre
                const x = slotX(i, s);
                if (!(capped && v > scale.max)) {
                    const yTop = geo.y1 - (v / scale.max) * geo.plotH;
                    decor(
                        mk(
                            "rect",
                            {
                                class: "holaf-chart__bar",
                                x: r2(x),
                                y: r2(yTop),
                                width: r2(barW),
                                height: r2(Math.max(0, geo.y1 - yTop)),
                                fill,
                                "data-i": i,
                                "data-s": s,
                            },
                            seriesG
                        )
                    );
                    continue;
                }
                // Barre TRONQUÉE : corps plein jusqu'au sommet en dents de scie.
                const pts = [
                    [x, geo.y1],
                    [x, cutTop + tooth * 0.6],
                    [x + barW * 0.25, cutTop + tooth],
                    [x + barW * 0.5, cutTop],
                    [x + barW * 0.75, cutTop + tooth],
                    [x + barW, cutTop + tooth * 0.6],
                    [x + barW, geo.y1],
                ]
                    .map((p) => r2(p[0]) + "," + r2(p[1]))
                    .join(" ");
                decor(
                    mk(
                        "polygon",
                        {
                            class: "holaf-chart__bar holaf-chart__bar--clipped",
                            points: pts,
                            fill,
                            "data-i": i,
                            "data-s": s,
                            "data-clipped": "true",
                        },
                        seriesG
                    )
                );
                clipped.push({ s, v, cx: x + barW / 2 });
            }
        }

        // Valeur RÉELLE de chaque barre tronquée, juste au-dessus de sa dent.
        // Deux étiquettes ne se chevauchent JAMAIS : la suivante est omise si
        // sa place est déjà prise (la donnée reste dans l'infobulle, la légende
        // et l'aria-label) — et l'étiquette est ramenée dans le cadre.
        const noteG = decor(mk("g", { class: "holaf-chart__clipped-labels" }, root));
        let lastRight = -Infinity;
        for (let k = 0; k < clipped.length; k++) {
            const c = clipped[k];
            const label = spec.format(c.v) + " ↑";
            const half = (label.length * CHAR_W * spec.font.value) / 2;
            const cx = Math.min(Math.max(c.cx, geo.x0 + half), geo.x1 - half);
            if (cx - half < lastRight) continue; // chevauchement : étiquette omise
            lastRight = cx + half;
            text(noteG, "holaf-chart__value holaf-chart__value--clipped", cx, cutTop - spec.font.value * 0.35, label, {
                anchor: "middle",
                fontSize: spec.font.value,
                fill: toneColor(spec.series[c.s].tone),
            });
        }

        renderXAxis(root, geo, spec);
        renderCaption(root, spec, geo);

        // Légende : une entrée par série, PLUS une entrée qui DIT que l'axe est
        // plafonné dès que `yCap` est en vigueur (jamais un plafond silencieux).
        const legend = seriesLegend(spec);
        if (capped) {
            legend.push({
                label:
                    "échelle plafonnée à " +
                    spec.format(spec.yCap) +
                    (spec.unit ? " " + spec.unit : "") +
                    " — au-delà, la barre est coupée (valeur réelle affichée)",
                color: INK.label,
            });
        }

        const totals = spec.series.length
            ? spec.series[0].clean.slice(0, geo.n).map((v) => (typeof v === "number" ? v : null))
            : [];
        return { totals, geo, scale, legend };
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
        const pad = padFor({ left: 54, right: 16, top: 16, bottom: 30 }, spec);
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
        return { totals, geo, scale, legend: seriesLegend(spec) };
    }

    // ─── Rendu : courbes ─────────────────────────────────────────────────────
    // Un trou (null) coupe la courbe : plusieurs sous-chemins « M … L … ».
    // Nombre de points du chemin = nombre de valeurs FINIES (donc = nombre de
    // libellés quand la série est complète).
    //
    // `smooth` = TENSION 0…1 (0.5.0) :
    //   0 (défaut / option absente) ⇒ segments DROITS, commandes `L` SEULES —
    //      chemin RIGOUREUSEMENT identique à la 0.4.0 ;
    //   > 0 ⇒ cubiques `C` de Catmull-Rom : points de contrôle
    //      p1 + t·(p2 − p0)/6 et p2 − t·(p3 − p1)/6 (voisins absent = extrémité
    //      dupliquée). À t → 0 les contrôles rejoignent les extrémités, donc la
    //      courbe se confond à nouveau avec les segments droits ; à t = 1 c'est
    //      la spline de Catmull-Rom complète.
    //   BORNES : les contrôles sont CLAMPÉS dans [x1, x2] × [y0, y1] du cadre.
    //   Une cubique restant dans l'enveloppe convexe de ses quatre points de
    //   contrôle, la courbe NE PEUT PAS sortir du cadre du tracé.
    function buildLinePath(points, smooth, frame) {
        if (!points.length) return null;
        // Point ISOLÉ (entre deux trous) : une sous-commande de longueur nulle
        // rend un point grâce à stroke-linecap="round" — sans elle, le point
        // serait purement invisible.
        if (points.length === 1) {
            return "M " + r2(points[0].x) + " " + r2(points[0].y) +
                " L " + r2(points[0].x) + " " + r2(points[0].y);
        }
        const tension =
            Number.isFinite(smooth) && smooth > 0 ? Math.min(MAX_SMOOTH_TENSION, smooth) : 0;
        let d = "M " + r2(points[0].x) + " " + r2(points[0].y);
        if (!tension) {
            for (let i = 1; i < points.length; i++) {
                d += " L " + r2(points[i].x) + " " + r2(points[i].y);
            }
            return d;
        }
        const yMin = frame ? frame.y0 : -Infinity;
        const yMax = frame ? frame.y1 : Infinity;
        const clampY = (y) => Math.min(Math.max(y, yMin), yMax);
        // Abscisses : la bande est constante, un contrôle ne peut pas franchir
        // la borne de son segment ; le clamp est une garantie par construction.
        const clampX = (x, lo, hi) => Math.min(Math.max(x, Math.min(lo, hi)), Math.max(lo, hi));
        for (let i = 0; i < points.length - 1; i++) {
            const p0 = points[i - 1] || points[i];
            const p1 = points[i];
            const p2 = points[i + 1];
            const p3 = points[i + 2] || p2;
            const c1x = clampX(p1.x + (tension * (p2.x - p0.x)) / 6, p1.x, p2.x);
            const c1y = clampY(p1.y + (tension * (p2.y - p0.y)) / 6);
            const c2x = clampX(p2.x - (tension * (p3.x - p1.x)) / 6, p1.x, p2.x);
            const c2y = clampY(p2.y - (tension * (p3.y - p1.y)) / 6);
            d +=
                " C " + r2(c1x) + " " + r2(c1y) +
                " " + r2(c2x) + " " + r2(c2y) +
                " " + r2(p2.x) + " " + r2(p2.y);
        }
        return d;
    }
    // Aire sous la courbe (0.5.0) : MÊME chemin que la courbe (lissée ou non),
    // refermé sur la LIGNE DE BASE du tracé — l'aire reste donc SOUS la courbe
    // et dans le cadre (la base est le bord bas du tracé, jamais en dessous).
    // Un segment d'UN SEUL point n'a pas d'aire (rien à remplir).
    function buildAreaFillPath(points, smooth, frame, baseY) {
        if (points.length < 2) return null;
        const line = buildLinePath(points, smooth, frame);
        if (!line) return null;
        const y = r2(baseY);
        return (
            line +
            " L " + r2(points[points.length - 1].x) + " " + y +
            " L " + r2(points[0].x) + " " + y +
            " Z"
        );
    }
    function renderLines(root, spec) {
        const dual = !!spec.axes.right && spec.series.length >= 2;
        const pad = padFor({ left: 54, right: dual ? 60 : 16, top: 16, bottom: 30 }, spec);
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

        // Libellés d'axe COLORÉS par série quand l'axe est double (0.6.0) :
        // l'échelle de gauche appartient à series[0], celle de droite à
        // series[1] — chacune prend la couleur de sa courbe. Sans axe droit,
        // les libellés gardent l'encre habituelle (comportement inchangé).
        const axisLeftInk = dual ? toneColor(spec.series[0].tone) : INK.label;
        const axisRightInk = dual ? toneColor(spec.series[1].tone) : INK.label;

        renderYAxis(root, geo, scaleLeft, spec, "left", axisLeftInk);
        if (scaleRight) renderYAxis(root, geo, scaleRight, spec, "right", axisRightInk);

        // Segments par série, calculés UNE fois : les aires, les courbes et les
        // marqueurs partagent exactement la même géométrie.
        const shapes = [];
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
                    i,
                });
            }
            if (current.length) segments.push(current);
            shapes.push({ s, serie, segments });
        }

        // 1. AIRES — TOUTES les aires AVANT TOUTES les courbes : une aire ne
        // masque donc jamais une autre série. `fill-opacity` demandé, aucun
        // trait, jamais de débordement (fermeture sur la base du tracé).
        if (spec.areaOpacity > 0) {
            const areaG = decor(mk("g", { class: "holaf-chart__areas" }, root));
            for (let k = 0; k < shapes.length; k++) {
                const sh = shapes[k];
                for (let j = 0; j < sh.segments.length; j++) {
                    const d = buildAreaFillPath(sh.segments[j], spec.smooth, geo, geo.y1);
                    if (!d) continue;
                    decor(
                        mk(
                            "path",
                            {
                                class: "holaf-chart__line-area",
                                d,
                                fill: toneColor(sh.serie.tone),
                                "fill-opacity": r2(spec.areaOpacity),
                                stroke: "none",
                                "data-s": sh.s,
                            },
                            areaG
                        )
                    );
                }
            }
        }

        // 2. COURBES (segments droits ou lissés selon `smooth`).
        const seriesG = decor(mk("g", { class: "holaf-chart__series" }, root));
        for (let k = 0; k < shapes.length; k++) {
            const sh = shapes[k];
            for (let j = 0; j < sh.segments.length; j++) {
                const d = buildLinePath(sh.segments[j], spec.smooth, geo);
                if (!d) continue;
                decor(
                    mk(
                        "path",
                        {
                            class: "holaf-chart__line",
                            d,
                            fill: "none",
                            stroke: toneColor(sh.serie.tone),
                            "stroke-width": 2,
                            "stroke-linecap": "round",
                            "stroke-linejoin": "round",
                            "stroke-dasharray": sh.serie.dashed ? "6 5" : null,
                            "data-s": sh.s,
                        },
                        seriesG
                    )
                );
            }
        }

        // 3. MARQUEURS — sur les points RÉELS (jamais sur la courbe lissée),
        // jamais sur un trou. ESPACEMENT automatique au-delà du seuil : un
        // point sur ceil(n / POINT_SPACING_THRESHOLD) points FINIS de la série.
        if (spec.pointRadius > 0) {
            const pointG = decor(mk("g", { class: "holaf-chart__points" }, root));
            const radius = r2(spec.pointRadius);
            for (let k = 0; k < shapes.length; k++) {
                const sh = shapes[k];
                let total = 0;
                for (let j = 0; j < sh.segments.length; j++) total += sh.segments[j].length;
                const step = Math.max(
                    1,
                    Math.ceil(total / Math.max(1, spec.pointSpacingThreshold))
                );
                for (let j = 0; j < sh.segments.length; j++) {
                    const seg = sh.segments[j];
                    for (let m = 0; m < seg.length; m++) {
                        const pt = seg[m];
                        if (pt.i % step !== 0) continue;
                        decor(
                            mk(
                                "circle",
                                {
                                    class: "holaf-chart__point",
                                    cx: r2(pt.x),
                                    cy: r2(pt.y),
                                    r: radius,
                                    fill: toneColor(sh.serie.tone),
                                    stroke: "none",
                                    "data-i": pt.i,
                                    "data-s": sh.s,
                                },
                                pointG
                            )
                        );
                    }
                }
            }
        }
        renderXAxis(root, geo, spec);
        renderCaption(root, spec, geo, { left: axisLeftInk, right: axisRightInk });
        const totals = spec.series.length
            ? spec.series[0].clean.slice(0, geo.n).map((v) => (typeof v === "number" ? v : null))
            : [];
        return { totals, geo, scale: scaleLeft, legend: seriesLegend(spec) };
    }

    // ─── Rendu : barres horizontales ─────────────────────────────────────────
    function renderHbars(root, spec) {
        const pad = padFor({ left: 168, right: 64, top: 12, bottom: 12 }, spec, 1.5);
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
        // Légende éventuelle : une entrée par RANGÉE (libellé + couleur de la
        // barre), pour que l'hôte n'ait pas à recomposer les couleurs.
        const legend = [];
        const maxChars = Math.min(
            MAX_LABEL_CHARS,
            Math.max(3, Math.floor((pad.left - 14) / (spec.font.axis * CHAR_W)))
        );
        const labelG = decor(mk("g", { class: "holaf-chart__axis holaf-chart__axis--y" }, root));
        for (let i = 0; i < rows; i++) {
            const cy = geo.y0 + rowH * (i + 0.5);
            const raw = spec.labelAt(i);
            const cut = clampText(raw, maxChars);
            text(labelG, "holaf-chart__label holaf-chart__label--row", geo.x0 - 8, cy, cut.text, {
                anchor: "end",
                baseline: "middle",
                fontSize: spec.font.axis,
                fill: INK.label,
                title: cut.truncated ? raw : null,
            });
            const v = values[i];
            const ratio = v === null ? 0 : Math.min(1, v / scaleMax);
            const w = geo.plotW * ratio;
            // Couleur : `colors[i]` (ton ⇒ var(--hc-…), CSS brut ⇒ tel quel) ;
            // sans `colors`, ton accent — comportement 0.1.1 inchangé.
            const fill = v === null ? INK.grid : colorAt(spec.colors, i);
            if (spec.legend) legend.push({ label: raw || String(i + 1), color: fill });
            decor(
                mk(
                    "rect",
                    {
                        class: "holaf-chart__hrow",
                        x: r2(geo.x0),
                        y: r2(cy - barH / 2),
                        width: r2(Math.max(0, w)),
                        height: r2(barH),
                        fill,
                        "data-i": i,
                    },
                    g
                )
            );
            if (v !== null) {
                text(g, "holaf-chart__value", geo.x0 + w + 6, cy, spec.format(v), {
                    anchor: "start",
                    baseline: "middle",
                    fontSize: spec.font.value,
                    fill: INK.label,
                });
            }
        }
        renderCaption(root, spec, geo);
        return {
            totals: values,
            geo,
            scale: { max: scaleMax, step: scaleMax / Math.max(1, spec.ticks) },
            legend,
        };
    }

    // ─── Rendu : camembert / anneau (0.2.0) ───────────────────────────────────
    // Géométrie en UNITÉS VIEWBOX : disque CARRÉ par construction (rayon =
    // min(largeur, hauteur)/2 − marge, centre du repère). Le viewBox et
    // preserveAspectRatio="xMidYMid meet" garantissent qu'il reste circulaire
    // quelle que soit la largeur réelle du conteneur.
    function pieGeo(spec) {
        const H = spec.height;
        const r = Math.max(1, Math.min(VIEW_W, H) / 2 - PIE_MARGIN);
        return {
            cx: VIEW_W / 2,
            cy: H / 2,
            r,
            // Rayon intérieur : 0 pour un camembert, > 0 pour un anneau
            // (`donut` porte l'ÉPAISSEUR relative de l'anneau, pas le rayon).
            inner: spec.donut > 0 ? r2(r * (1 - spec.donut)) : 0,
            H,
        };
    }
    // Angle 0 = midi, sens HORAIRE (comme une horloge) : c'est ce que l'œil
    // attend d'un camembert.
    function polar(cx, cy, r, angle) {
        return { x: cx + r * Math.sin(angle), y: cy - r * Math.cos(angle) };
    }
    // Chemin d'une part : secteur (L … A … Z) ou secteur évidé pour un anneau
    // (arc extérieur horaire, rayon, arc intérieur anti-horaire).
    function slicePath(cx, cy, r, inner, from, to) {
        const large = to - from > Math.PI ? 1 : 0;
        const p0 = polar(cx, cy, r, from);
        const p1 = polar(cx, cy, r, to);
        if (inner > 0) {
            const i0 = polar(cx, cy, inner, from);
            const i1 = polar(cx, cy, inner, to);
            return (
                "M " + r2(p0.x) + " " + r2(p0.y) +
                " A " + r2(r) + " " + r2(r) + " 0 " + large + " 1 " + r2(p1.x) + " " + r2(p1.y) +
                " L " + r2(i1.x) + " " + r2(i1.y) +
                " A " + r2(inner) + " " + r2(inner) + " 0 " + large + " 0 " + r2(i0.x) + " " + r2(i0.y) +
                " Z"
            );
        }
        return (
            "M " + r2(cx) + " " + r2(cy) +
            " L " + r2(p0.x) + " " + r2(p0.y) +
            " A " + r2(r) + " " + r2(r) + " 0 " + large + " 1 " + r2(p1.x) + " " + r2(p1.y) +
            " Z"
        );
    }
    // Cercle PLEIN (part unique = 100 %) : un arc de 2π serait DÉGÉNÉRÉ (même
    // point de départ et d'arrivée) — on compose deux demi-arcs. En anneau, le
    // trou est ajouté en sens INVERSE (règle de remplissage non nulle).
    function fullCirclePath(cx, cy, r, inner) {
        const top = { x: cx, y: cy - r };
        const bottom = { x: cx, y: cy + r };
        let d =
            "M " + r2(top.x) + " " + r2(top.y) +
            " A " + r2(r) + " " + r2(r) + " 0 1 1 " + r2(bottom.x) + " " + r2(bottom.y) +
            " A " + r2(r) + " " + r2(r) + " 0 1 1 " + r2(top.x) + " " + r2(top.y) +
            " Z";
        if (inner > 0) {
            d +=
                " M " + r2(cx) + " " + r2(cy - inner) +
                " A " + r2(inner) + " " + r2(inner) + " 0 1 0 " + r2(cx) + " " + r2(cy + inner) +
                " A " + r2(inner) + " " + r2(inner) + " 0 1 0 " + r2(cx) + " " + r2(cy - inner) +
                " Z";
        }
        return d;
    }

    function renderPie(root, spec) {
        const geo = pieGeo(spec);
        const values = spec.values;
        // Parts : valeurs FINIES et STRICTEMENT positives (0, trou, null et NaN
        // ne produisent aucune part — une part d'angle nul serait dégénérée).
        const slices = [];
        let total = 0;
        for (let i = 0; i < values.length; i++) {
            const v = values[i];
            if (typeof v !== "number" || !(v > 0)) continue;
            slices.push({ i, v });
            total += v;
        }
        const legend = [];
        if (!(total > 0)) {
            // État VIDE (somme nulle, aucune part positive) : aucun arc, aucune
            // division par zéro — un simple libellé centré, décoratif comme le
            // reste (le <svg> porte la description « aucune donnée »).
            const emptyG = decor(mk("g", { class: "holaf-chart__empty" }, root));
            text(emptyG, "holaf-chart__empty-label", geo.cx, geo.cy, "aucune donnée", {
                anchor: "middle",
                baseline: "middle",
                fontSize: spec.font.value,
                fill: INK.label,
            });
        }
        if (total > 0) {
            const g = decor(mk("g", { class: "holaf-chart__slices" }, root));
            const single = slices.length === 1;
            let angle = 0;
            for (let k = 0; k < slices.length; k++) {
                const s = slices[k];
                const share = s.v / total;
                const sweep = share * Math.PI * 2;
                const from = angle;
                const to = angle + sweep;
                angle = to;
                const color = colorAt(spec.colors, s.i);
                const d =
                    single || sweep >= Math.PI * 2 - 1e-9
                        ? fullCirclePath(geo.cx, geo.cy, geo.r, geo.inner)
                        : slicePath(geo.cx, geo.cy, geo.r, geo.inner, from, to);
                decor(
                    mk(
                        "path",
                        {
                            class: "holaf-chart__slice",
                            d,
                            fill: color,
                            stroke: "none",
                            "data-i": s.i,
                            "data-share": r2(share * 100),
                        },
                        g
                    )
                );
                // Pourcentage : masqué sous MIN_PERCENT_SHARE (illisible dans un
                // arc trop court) — la part reste visible et légendée.
                if (spec.showPercent && share >= MIN_PERCENT_SHARE) {
                    const mid = from + sweep / 2;
                    const labelR = geo.inner > 0 ? (geo.r + geo.inner) / 2 : geo.r * 0.62;
                    const p = polar(geo.cx, geo.cy, labelR, mid);
                    const pct = text(g, "holaf-chart__pie-percent", p.x, p.y, pctLabel(share), {
                        anchor: "middle",
                        baseline: "middle",
                        fontSize: spec.font.value,
                        fill: PIE_LABEL_INK,
                    });
                    // Halo : contour sombre peint SOUS le remplissage (lisible
                    // sur un ton clair comme sur un ton foncé).
                    pct.setAttribute("stroke", PIE_LABEL_HALO);
                    pct.setAttribute("stroke-width", r2(spec.font.value * 0.26));
                    pct.setAttribute("stroke-linejoin", "round");
                    pct.setAttribute("paint-order", "stroke");
                }
                legend.push({ label: spec.labelAt(s.i) || String(s.i + 1), color });
            }
            // Anneau : TOTAL au centre, formaté par l'hôte (`format`). La taille
            // est PLAFONNÉE pour que la chaîne tienne dans le trou (aucune mesure
            // de texte : approximation CHAR_W comme pour les libellés d'axes).
            if (geo.inner > 0) {
                const label = String(spec.format(total));
                const room = 2 * geo.inner * PIE_TOTAL_FILL;
                const maxUnits = room / (CHAR_W * Math.max(1, label.length));
                const size = Math.max(1, Math.min(spec.font.value * 1.6, maxUnits));
                text(g, "holaf-chart__total", geo.cx, geo.cy, label, {
                    anchor: "middle",
                    baseline: "middle",
                    fontSize: r2(size),
                    fill: INK.text,
                });
            }
        }
        return { totals: values, geo, scale: { max: total, inner: geo.inner }, legend };
    }

    // ─── aria-label dérivé (tendance) ────────────────────────────────────────
    function describe(spec, totals) {
        if (spec.type === "pie") return describePie(spec);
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
        if (spec.series.length > 1 && (spec.type === "lines" || spec.type === "grouped")) {
            out += ", " + spec.series.length + " séries";
        }
        if (spec.type === "grouped" && spec.yCap > 0) {
            out += ", échelle plafonnée à " + fmt(spec.yCap);
        }
        if (iMax >= 0) {
            const label = spec.labelAt(iMax);
            if (label) out += " ; maximum sur « " + label + " »";
        }
        return out + ".";
    }

    // aria-label d'un camembert / anneau : total + part DOMINANTE (exigence de
    // description dérivée, sans infobulle ni interaction).
    function describePie(spec) {
        const kind = spec.donut > 0 ? "Anneau" : "Camembert";
        const unitPart = spec.unit ? " (" + spec.unit + ")" : "";
        let total = 0;
        let count = 0;
        let max = -1;
        let iMax = -1;
        for (let i = 0; i < spec.values.length; i++) {
            const v = spec.values[i];
            if (typeof v !== "number" || !(v > 0)) continue;
            count++;
            total += v;
            if (v > max) {
                max = v;
                iMax = i;
            }
        }
        if (!count || !(total > 0)) return kind + " : aucune donnée" + unitPart + ".";
        const fmt = spec.format;
        let out =
            kind + " — " + count + (count > 1 ? " parts" : " part") + unitPart +
            " : total " + fmt(total);
        if (iMax >= 0) {
            const label = spec.labelAt(iMax);
            const pct = Math.round((max / total) * 100);
            out +=
                ", part dominante " + (label ? "« " + label + " » " : "") +
                "(" + pct + " %)";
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
        // Mode pixels : largeur RÉELLE (px) utilisée par le dernier rendu, et
        // observateur de taille posé sur le CONTENEUR (jamais sur le <svg>).
        let lastWidth = 0;
        let observer = null;
        // Légende : élément HTML créé à la demande, jamais recréé tant qu'elle
        // reste demandée (seul son contenu est réconcilié à chaque rendu).
        let legendEl = null;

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
            // Nombre de rendus effectués (diagnostic : prouve l'absence de
            // boucle de re-rendu) et observateur de taille (null hors mode px).
            renderCount: 0,
            observer: null,
            legend: null,
            // Infobulle (0.3.0) : panneau HTML (null si `tooltip` absent) et
            // texte courant annoncé dans la région aria-live.
            tooltip: null,
            tooltipText: null,
            update: null,
            destroy: null,
        };

        // Largeur RENDUE de la zone de contenu du conteneur, en px réels.
        function measureWidth() {
            let w = 0;
            if (typeof container.getBoundingClientRect === "function") {
                const rect = container.getBoundingClientRect();
                if (rect && Number.isFinite(rect.width)) w = rect.width;
            }
            if (!(w > 0) && Number.isFinite(container.clientWidth)) w = container.clientWidth;
            if (!(w > 0)) return 0;
            // Le <svg> occupe la BOÎTE DE CONTENU : on retire gouttières et
            // bordures du conteneur (approximation suffisante à ~1 % près).
            // Les bordures ne comptent que si elles sont VISIBLES : jsdom
            // annonce borderStyle:none avec une largeur de 16px (piège).
            if (typeof getComputedStyle === "function") {
                const cs = getComputedStyle(container);
                if (cs) {
                    w -= (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
                    const hasBorder =
                        cs.borderLeftStyle !== "none" && cs.borderLeftStyle !== "hidden";
                    if (hasBorder) {
                        w -=
                            (parseFloat(cs.borderLeftWidth) || 0) +
                            (parseFloat(cs.borderRightWidth) || 0);
                    }
                }
            }
            return w > 0 ? w : 0;
        }
        // Largeur RENDUE du <svg> (px réels). C'est ELLE qui sert à convertir
        // `fontSizePx` en unités viewBox : en légende latérale le conteneur est
        // PLUS LARGE que le <svg> (la colonne de légende occupe la différence),
        // et convertir sur la largeur du conteneur donnerait un texte trop
        // petit. 0 ⇒ non mesurable (jsdom, display:none).
        function measureSvgWidth() {
            if (!svg || typeof svg.getBoundingClientRect !== "function") return 0;
            const rect = svg.getBoundingClientRect();
            if (rect && Number.isFinite(rect.width) && rect.width > 0) return rect.width;
            return 0;
        }
        // Largeur de RÉFÉRENCE pour les polices : le <svg> d'abord, le
        // conteneur en repli (comportement d'avant 0.5.0, donc inchangé quand
        // le <svg> remplit le conteneur).
        function measureRenderWidth() {
            const w = measureSvgWidth();
            return w > 0 ? w : measureWidth();
        }
        // Le ResizeObserver n'existe QUE si `fontSizePx` est demandé ET si
        // l'environnement le fournit : sans lui (test, vieux runtime) la brique
        // reste utilisable, avec la largeur implicite de 1000 unités.
        function syncObserver(spec) {
            const want = !destroyed && spec.fontPx !== null && typeof ResizeObserver === "function";
            if (want && !observer) {
                observer = new ResizeObserver(function onResize() {
                    if (destroyed || !observer) return;
                    const spec2 = handle.spec;
                    if (!spec2 || spec2.fontPx === null) return;
                    const w = measureRenderWidth();
                    if (!(w > 0)) return;
                    // Même largeur ⇒ AUCUN re-rendu : un re-rendu ne peut donc
                    // pas relancer l'observation (pas de boucle).
                    if (Math.abs(w - lastWidth) < WIDTH_EPSILON) return;
                    render();
                });
                // Conteneur, PAS le <svg> : le re-rendu ne change pas la taille
                // du conteneur, donc il ne redéclenche rien.
                observer.observe(container);
            } else if (!want && observer) {
                observer.disconnect();
                observer = null;
            }
            handle.observer = observer;
            return observer;
        }

        // ─── Légende (0.2.0) ────────────────────────────────────────────────
        // HTML DANS LE CONTENEUR — jamais dans le <svg> : dans le repère elle
        // hériterait du viewBox et se mettrait à l'échelle du svg rendu (le
        // défaut exact que `fontSizePx` a corrigé pour le texte). Non
        // cliquable : aucun écouteur, aucun rôle interactif. Mise à jour en
        // place (mêmes nœuds parents, `<svg>` JAMAIS recréé).
        function detachLegend() {
            if (legendEl && legendEl.parentNode) legendEl.parentNode.removeChild(legendEl);
            legendEl = null;
            handle.legend = null;
            setLegendSideLayout(false);
        }
        // Mise en page latérale (0.5.0) : classe posée sur le CONTENEUR, jamais
        // de propriété en ligne (l'hôte garde la main sur son display).
        function setLegendSideLayout(on) {
            const cl = container.classList;
            if (!cl || typeof cl.add !== "function") return;
            if (on) cl.add(HOST_LEGEND_SIDE_CLASS);
            else cl.remove(HOST_LEGEND_SIDE_CLASS);
        }
        function syncLegend(spec, items) {
            const list = Array.isArray(items) ? items : [];
            // Aucune entrée (données vides) ⇒ pas de bloc de légende vide.
            if (!spec.legend || !list.length) {
                detachLegend();
                return;
            }
            if (!legendEl) legendEl = document.createElement("div");
            const position = spec.legend.position;
            const side = position === "left" || position === "right";
            legendEl.className =
                "holaf-chart__legend holaf-chart__legend--" +
                position +
                (side ? " " + LEGEND_SIDE_CLASS : "");
            legendEl.setAttribute("data-holaf-chart-legend", type);
            legendEl.setAttribute("data-position", position);
            // En mode pixels, la légende suit la taille demandée (px RÉELS) :
            // elle vit hors du <svg>, donc son font-size est déjà en px.
            if (spec.fontPx !== null) legendEl.style.fontSize = spec.fontPx + "px";
            else legendEl.style.fontSize = "";
            // `top` et `left` placent la légende AVANT le <svg> ; `bottom` et
            // `right` APRÈS. Les positions latérales posent en plus la mise en
            // page flex horizontale sur le conteneur (top/bottom : RIEN).
            if (position === "top" || position === "left") {
                if (container.firstChild !== legendEl) {
                    container.insertBefore(legendEl, position === "left" ? svg : container.firstChild);
                }
            } else if (container.lastChild !== legendEl) {
                container.appendChild(legendEl);
            }
            setLegendSideLayout(side);
            while (legendEl.firstChild) legendEl.removeChild(legendEl.firstChild);
            for (let i = 0; i < list.length; i++) {
                const item = document.createElement("span");
                item.className = "holaf-chart__legend-item";
                const swatch = document.createElement("span");
                swatch.className = "holaf-chart__legend-swatch";
                // Même chaîne de couleur que le tracé : var(--hc-…) pour un ton,
                // couleur CSS brute pour une couleur fournie telle quelle.
                swatch.style.background = list[i].color;
                swatch.setAttribute("aria-hidden", "true");
                const label = document.createElement("span");
                label.className = "holaf-chart__legend-label";
                label.textContent = list[i].label;
                item.appendChild(swatch);
                item.appendChild(label);
                legendEl.appendChild(item);
            }
            handle.legend = legendEl;
        }

        // ─── Infobulle (0.3.0) ──────────────────────────────────────────────
        // HTML ABSOLU DANS LE CONTENEUR, jamais dans le <svg> : dans le repère,
        // le panneau hériterait du viewBox et se mettrait à l'échelle (le
        // défaut exact corrigé par `fontSizePx`). Rien n'est créé tant que
        // `tooltip` n'est pas demandé : aucun nœud, aucun écouteur.
        let tooltipEl = null; // panneau (hors <svg>)
        let liveEl = null; // région aria-live (annonce clavier)
        let activeIndex = null; // index affiché (null = fermée)
        let keyIndex = 0; // index courant du parcours clavier
        let hostPositioned = false; // classe de positionnement posée ?
        let tabindexWas = null; // état ANTÉRIEUR du tabindex du conteneur
        let bound = null; // écouteurs posés (pour un retrait exact)
        let lastPoint = null; // dernier point curseur (px client)

        function tooltipWanted() {
            return !destroyed && handle.spec && handle.spec.tooltip !== null;
        }

        // Contexte de positionnement : on ne force JAMAIS `position` sur un
        // hôte qui en a déjà un — la classe dédiée n'est posée que si le
        // `position` calculé est « static » (ou inconnu, cas jsdom).
        function ensureHostPosition() {
            if (hostPositioned) return;
            let pos = "";
            if (typeof getComputedStyle === "function") {
                const cs = getComputedStyle(container);
                if (cs) pos = cs.position || "";
            }
            if (pos && pos !== "static") return;
            if (container.classList) container.classList.add(HOST_TOOLTIP_CLASS);
            hostPositioned = true;
        }
        function releaseHostPosition() {
            if (!hostPositioned) return;
            if (container.classList) container.classList.remove(HOST_TOOLTIP_CLASS);
            hostPositioned = false;
        }

        function ensureTooltipNodes() {
            if (!tooltipEl) {
                tooltipEl = document.createElement("div");
                tooltipEl.className = "holaf-chart__tooltip";
                tooltipEl.setAttribute("role", "tooltip");
                // Le contenu est annoncé par la région aria-live : le panneau
                // lui-même ne doit pas être lu deux fois.
                tooltipEl.setAttribute("aria-hidden", "true");
                tooltipEl.hidden = true;
            }
            if (tooltipEl.parentNode !== container) container.appendChild(tooltipEl);
            if (!liveEl) {
                liveEl = document.createElement("div");
                liveEl.className = "holaf-chart__live";
                liveEl.setAttribute("aria-live", "polite");
                liveEl.setAttribute("aria-atomic", "true");
            }
            if (liveEl.parentNode !== container) container.appendChild(liveEl);
            // Le conteneur devient la CIBLE du parcours clavier. On n'écrase
            // pas un tabindex déjà fourni par l'hôte.
            if (tabindexWas === null) {
                tabindexWas = {
                    had: container.hasAttribute("tabindex"),
                    value: container.getAttribute("tabindex"),
                };
                if (!tabindexWas.had) container.setAttribute("tabindex", "0");
            }
            ensureHostPosition();
            bindTooltipEvents();
            handle.tooltip = tooltipEl;
            applyTooltipFont();
        }

        // Taille de texte en PIXELS RÉELS : `fontSizePx` s'applique TEL QUEL (le
        // panneau vit hors du viewBox — aucune conversion d'unité n'est faite).
        function applyTooltipFont() {
            if (!tooltipEl) return;
            const spec = handle.spec;
            tooltipEl.style.fontSize = spec && spec.fontPx !== null ? spec.fontPx + "px" : "";
        }

        function removeTooltipNodes() {
            hideTooltip();
            if (tooltipEl && tooltipEl.parentNode) tooltipEl.parentNode.removeChild(tooltipEl);
            if (liveEl && liveEl.parentNode) liveEl.parentNode.removeChild(liveEl);
            tooltipEl = null;
            liveEl = null;
            handle.tooltip = null;
            handle.tooltipText = null;
            // Le conteneur retrouve son état ANTÉRIEUR (tabindex, classe).
            if (tabindexWas) {
                if (!tabindexWas.had) container.removeAttribute("tabindex");
                else if (tabindexWas.value !== null) container.setAttribute("tabindex", tabindexWas.value);
                tabindexWas = null;
            }
            releaseHostPosition();
            unbindTooltipEvents();
            lastPoint = null;
        }

        // Écouteurs : posés UNE fois chacun, retirés à l'identique.
        function bindTooltipEvents() {
            if (bound) return;
            bound = {
                pointermove: onPointerMove,
                pointerleave: onPointerLeave,
                keydown: onKeyDown,
                focus: onFocus,
                blur: onBlur,
            };
            container.addEventListener("pointermove", bound.pointermove);
            container.addEventListener("pointerleave", bound.pointerleave);
            container.addEventListener("keydown", bound.keydown);
            container.addEventListener("focus", bound.focus);
            container.addEventListener("blur", bound.blur);
        }
        function unbindTooltipEvents() {
            if (!bound) return;
            container.removeEventListener("pointermove", bound.pointermove);
            container.removeEventListener("pointerleave", bound.pointerleave);
            container.removeEventListener("keydown", bound.keydown);
            container.removeEventListener("focus", bound.focus);
            container.removeEventListener("blur", bound.blur);
            bound = null;
        }

        // Index de DONNÉE porté par la primitive survolée (`data-i`, posé par
        // les renderers ET par la couche de survol) : on RELIT le DOM, on ne
        // recalcule aucune géométrie depuis les coordonnées du curseur.
        function dataIndexOf(node) {
            let cur = node;
            while (cur && cur !== container) {
                if (typeof cur.getAttribute === "function") {
                    const raw = cur.getAttribute("data-i");
                    if (raw !== null && raw !== "") {
                        const n = parseInt(raw, 10);
                        if (Number.isFinite(n)) return n;
                    }
                }
                cur = cur.parentNode;
            }
            return null;
        }

        // Valeur estimée sous le curseur : UNIQUEMENT pour `mode: "nearest"`,
        // et à partir de l'échelle déjà calculée par le rendu (aucune donnée
        // inventée, aucune géométrie recalculée).
        function pointerApproxValue(ev) {
            const spec = handle.spec;
            const geo = handle.geometry;
            const scale = handle.scale;
            if (!spec || !spec.tooltip || spec.tooltip.mode !== "nearest") return null;
            if (!geo || !scale || !(scale.max > 0)) return null;
            if (!(geo.plotH > 0) || typeof geo.y1 !== "number") return null;
            if (typeof svg.getBoundingClientRect !== "function") return null;
            const rect = svg.getBoundingClientRect();
            if (!(rect.height > 0) || !(ev && Number.isFinite(ev.clientY))) return null;
            const units = ((ev.clientY - rect.top) * geo.H) / rect.height;
            return ((geo.y1 - units) / geo.plotH) * scale.max;
        }

        function renderTooltipContent(content) {
            while (tooltipEl.firstChild) tooltipEl.removeChild(tooltipEl.firstChild);
            if (content.label) {
                const head = document.createElement("div");
                head.className = "holaf-chart__tooltip-label";
                head.textContent = content.label;
                tooltipEl.appendChild(head);
            }
            for (let i = 0; i < content.rows.length; i++) {
                const row = content.rows[i];
                const line = document.createElement("div");
                line.className = "holaf-chart__tooltip-row";
                if (row.color) {
                    const swatch = document.createElement("span");
                    swatch.className = "holaf-chart__tooltip-swatch";
                    swatch.style.background = row.color;
                    swatch.setAttribute("aria-hidden", "true");
                    line.appendChild(swatch);
                }
                if (row.name) {
                    const name = document.createElement("span");
                    name.className = "holaf-chart__tooltip-name";
                    name.textContent = row.name;
                    line.appendChild(name);
                }
                const value = document.createElement("span");
                value.className = "holaf-chart__tooltip-value";
                value.textContent = row.value;
                line.appendChild(value);
                tooltipEl.appendChild(line);
            }
            // Taille de texte en PIXELS RÉELS : `fontSizePx` s'applique TEL QUEL
            // (le panneau vit hors du viewBox : aucune conversion d'unité).
            applyTooltipFont();
            handle.tooltipText = tooltipText(content);
            if (liveEl) liveEl.textContent = handle.tooltipText;
        }

        // Positionnement : à DROITE / EN BAS du curseur par défaut, bascule à
        // GAUCHE / EN HAUT quand le panneau sortirait de la carte, puis CLAMP
        // dans les bornes — y compris dans un conteneur minuscule. Il ne
        // masque jamais le point survolé (écart TOOLTIP_GAP) et n'intercepte
        // pas la souris (`pointer-events: none` dans le CSS).
        //
        // UNITÉS (0.4.0) : `style.left` / `style.top` sont des pixels LOCAUX,
        // alors que `getBoundingClientRect()` renvoie des pixels ÉCRAN (un
        // `zoom` CSS ou un `transform: scale()` de l'hôte y est déjà appliqué).
        // Écrire le rect tel quel re-multipliait donc la position par le zoom
        // (infobulle décalée de |offset| × (zoom − 1)). On convertit par le
        // RAPPORT DE TAILLE — jamais en lisant `zoom` (qui vaut « normal » hors
        // zoom et ne voit pas `transform`) :
        //     scaleX = rect.width / container.offsetWidth   (idem en Y)
        //     localX = (clientX − rect.left) / scaleX
        // Le clamp se fait ensuite en px LOCAUX (offsetWidth/offsetHeight du
        // conteneur, offsetWidth/offsetHeight du panneau) : à zoom = 1 le
        // résultat est rigoureusement identique à la 0.3.0.
        function placeTooltip(clientX, clientY) {
            if (!tooltipEl) return;
            let W = 0;
            let H = 0;
            let x = TOOLTIP_EDGE;
            let y = TOOLTIP_EDGE;
            let scaleX = 1;
            let scaleY = 1;
            if (typeof container.getBoundingClientRect === "function") {
                const r = container.getBoundingClientRect() || {};
                const rw = Number.isFinite(r.width) ? r.width : 0;
                const rh = Number.isFinite(r.height) ? r.height : 0;
                const ow = container.offsetWidth || 0;
                const oh = container.offsetHeight || 0;
                // Repli à 1 quand l'un des deux est inconnu (jsdom, conteneur
                // non mesuré) : comportement 0.3.0 inchangé.
                scaleX = ow > 0 && rw > 0 ? rw / ow : 1;
                scaleY = oh > 0 && rh > 0 ? rh / oh : 1;
                W = ow > 0 ? ow : rw;
                H = oh > 0 ? oh : rh;
                x = (Number.isFinite(clientX) ? clientX : (r.left || 0)) - (r.left || 0);
                y = (Number.isFinite(clientY) ? clientY : (r.top || 0)) - (r.top || 0);
                if (scaleX > 0) x = x / scaleX;
                if (scaleY > 0) y = y / scaleY;
            }
            // Taille du panneau en px LOCAUX : `offsetWidth`/`offsetHeight` le
            // sont déjà — surtout PAS son `getBoundingClientRect()` (px écran).
            const tw = tooltipEl.offsetWidth || 0;
            const th = tooltipEl.offsetHeight || 0;
            let left = x + TOOLTIP_GAP;
            let top = y + TOOLTIP_GAP;
            if (tw > 0 && W > 0 && left + tw > W - TOOLTIP_EDGE) left = x - TOOLTIP_GAP - tw;
            if (th > 0 && H > 0 && top + th > H - TOOLTIP_EDGE) top = y - TOOLTIP_GAP - th;
            if (tw > 0 && W > 0) {
                left = Math.min(Math.max(TOOLTIP_EDGE, left), Math.max(TOOLTIP_EDGE, W - tw - TOOLTIP_EDGE));
            }
            if (th > 0 && H > 0) {
                top = Math.min(Math.max(TOOLTIP_EDGE, top), Math.max(TOOLTIP_EDGE, H - th - TOOLTIP_EDGE));
            }
            tooltipEl.style.left = r2(left) + "px";
            tooltipEl.style.top = r2(top) + "px";
        }

        function showTooltip(index, clientX, clientY, approxValue) {
            const spec = handle.spec;
            if (!spec || !spec.tooltip) {
                hideTooltip();
                return false;
            }
            const content = tooltipContent(spec, index, approxValue);
            if (!content) {
                // Trou, série vide, index hors bornes : rien à montrer — aucune
                // valeur inventée, le panneau reste FERMÉ.
                hideTooltip();
                return false;
            }
            ensureTooltipNodes();
            renderTooltipContent(content);
            tooltipEl.hidden = false;
            tooltipEl.setAttribute("data-index", String(index));
            activeIndex = index;
            if (Number.isFinite(clientX) || Number.isFinite(clientY)) {
                lastPoint = { x: clientX, y: clientY };
            }
            placeTooltip(clientX, clientY);
            return true;
        }

        function hideTooltip() {
            activeIndex = null;
            handle.tooltipText = null;
            if (!tooltipEl) return;
            tooltipEl.hidden = true;
            tooltipEl.removeAttribute("data-index");
        }

        // Centre de la cible de survol d'un index : on lit le rect de la BANDE
        // (`data-i` posé par la couche de survol), jamais une formule.
        function pointOfIndex(index) {
            let node = null;
            if (svg.querySelector) {
                node = svg.querySelector('.holaf-chart__hit[data-i="' + index + '"]');
                if (!node) node = svg.querySelector('[data-i="' + index + '"]');
            }
            let x = TOOLTIP_EDGE;
            let y = TOOLTIP_EDGE;
            if (node && typeof node.getBoundingClientRect === "function") {
                const r = node.getBoundingClientRect();
                if (r.width > 0 || r.height > 0) {
                    x = r.left + r.width / 2;
                    y = r.top + r.height / 2;
                }
            }
            return { x, y };
        }

        function onPointerMove(ev) {
            if (!tooltipWanted()) return;
            const index = dataIndexOf(ev && ev.target);
            if (index === null) {
                hideTooltip();
                return;
            }
            lastPoint = { x: ev.clientX, y: ev.clientY };
            keyIndex = index;
            showTooltip(index, ev.clientX, ev.clientY, pointerApproxValue(ev));
        }
        function onPointerLeave() {
            if (!tooltipWanted()) return;
            hideTooltip();
        }
        function onFocus() {
            if (!tooltipWanted()) return;
            const spec = handle.spec;
            const last = Math.max(0, (spec ? spec.n : 0) - 1);
            keyIndex = Math.min(keyIndex, last);
            const p = pointOfIndex(keyIndex);
            showTooltip(keyIndex, p.x, p.y, null);
        }
        function onBlur() {
            hideTooltip();
        }
        function onKeyDown(ev) {
            if (!tooltipWanted()) return;
            const spec = handle.spec;
            const key = ev && ev.key;
            const last = Math.max(0, (spec ? spec.n : 0) - 1);
            if (key === "ArrowRight" || key === "ArrowLeft" || key === "Home" || key === "End") {
                let next = keyIndex;
                if (key === "ArrowRight") next = Math.min(last, keyIndex + 1);
                else if (key === "ArrowLeft") next = Math.max(0, keyIndex - 1);
                else if (key === "Home") next = 0;
                else next = last;
                keyIndex = next;
                const p = pointOfIndex(next);
                showTooltip(next, p.x, p.y, null);
                if (ev.preventDefault) ev.preventDefault();
                return;
            }
            if (key === "Escape") {
                hideTooltip();
                if (liveEl) liveEl.textContent = "";
                if (ev.preventDefault) ev.preventDefault();
            }
        }

        // Réconciliation par rendu : nœuds CONSERVÉS (update() ne recrée rien),
        // contenu rafraîchi si un point est affiché.
        function syncTooltip(spec, result) {
            if (!spec.tooltip) {
                removeTooltipNodes();
                return;
            }
            ensureTooltipNodes();
            const last = Math.max(0, spec.n - 1);
            keyIndex = Math.min(keyIndex, last);
            if (activeIndex === null) return;
            if (activeIndex > last) {
                hideTooltip();
                return;
            }
            const content = tooltipContent(spec, activeIndex, null);
            if (!content) {
                hideTooltip();
                return;
            }
            renderTooltipContent(content);
            tooltipEl.hidden = false;
            tooltipEl.setAttribute("data-index", String(activeIndex));
            if (lastPoint) placeTooltip(lastPoint.x, lastPoint.y);
            if (result && result.geo) handle.geometry = result.geo;
        }

        function render() {
            return renderPass(0);
        }
        // `depth` = nombre de RATTRAPAGES de mise en page déjà faits dans ce
        // rendu (cf. fin de fonction), borné par MAX_LAYOUT_PASSES.
        function renderPass(depth) {
            if (destroyed) return handle;
            // La largeur n'est mesurée QUE si les polices sont en pixels réels :
            // sans `fontSizePx`, aucune lecture de layout (comportement 0.1.0).
            const wantsPx = toNum(rawOpts.fontSizePx, NaN) > 0;
            const spec = buildSpec(type, rawOpts, wantsPx ? measureRenderWidth() : 0);
            lastWidth = spec.fontPx === null ? 0 : spec.renderedWidth;
            handle.renderCount++;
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
            else if (type === "grouped") result = renderBarsGrouped(svg, spec);
            else if (type === "area") result = renderStackedArea(svg, spec);
            else if (type === "lines") result = renderLines(svg, spec);
            else if (type === "pie") result = renderPie(svg, spec);
            else result = renderHbars(svg, spec);

            // Couche de survol TRANSPARENTE (0.3.0) : posée SEULEMENT quand
            // `tooltip` est demandé, APRÈS le tracé (donc au-dessus). `pie`
            // n'en a pas besoin : ses parts portent déjà `data-i`.
            if (spec.tooltip && type !== "pie") renderHitLayer(svg, spec, result.geo);

            // Légende HTML (hors <svg>) : rendue après le tracé, dans le même
            // passage — update() la met à jour comme le reste.
            syncLegend(spec, result.legend);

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
            // Infobulle : nœuds créés / retirés et contenu réconcilié en place.
            syncTooltip(spec, result);
            syncObserver(spec);

            // RATTRAPAGE DE MISE EN PAGE (0.5.0) — piège n°1 de la légende
            // latérale : la colonne naît AVEC le rendu, donc le <svg> peut
            // rétrécir APRÈS la mesure de largeur. La conversion de police
            // aurait alors utilisé une largeur trop grande (conteneur) ⇒ texte
            // trop petit. On remesure la largeur du <svg> et, si elle a changé,
            // on refait UN rendu avec la bonne largeur. Borné : la largeur de
            // la colonne ne dépend que de sa police en px et de son contenu,
            // pas de la largeur du tracé — la passe suivante est donc stable.
            if (spec.fontPx !== null && depth < MAX_LAYOUT_PASSES) {
                const svgW = measureSvgWidth();
                if (svgW > 0 && Math.abs(svgW - spec.renderedWidth) > WIDTH_EPSILON) {
                    return renderPass(depth + 1);
                }
            }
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
            // Débranchement du ResizeObserver : aucune notification après
            // destroy(), aucune fuite de closure sur le conteneur.
            if (observer) {
                observer.disconnect();
                observer = null;
            }
            handle.observer = null;
            // Infobulle : panneau, région d'annonce, ÉCOUTEURS, tabindex et
            // classe de positionnement retirés (un `pointermove` après
            // destroy() ne déclenche plus rien).
            removeTooltipNodes();
            while (svg.firstChild) svg.removeChild(svg.firstChild);
            if (svg.parentNode) svg.parentNode.removeChild(svg);
            // La légende est du HTML du CONTENEUR : elle doit partir avec.
            detachLegend();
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
    // Barres groupées (0.6.0) : plusieurs séries côte à côte par catégorie,
    // `null` = aucune barre, plafond d'échelle optionnel (`yCap`).
    function barsGrouped(container, options) {
        return createChart(container, "grouped", options);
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
    function pie(container, options) {
        return createChart(container, "pie", options);
    }

    return {
        version: VERSION,
        barsStacked,
        barsGrouped,
        stackedArea,
        lines,
        hbars,
        pie,
        // CSS complet (mode « fichier .css externe », hôtes à CSP stricte).
        getCss,
        configure,
        setStyleNonce,
        // Exposés pour les hôtes qui veulent composer (légende maison, etc.).
        tones: TONE_KEYS.slice(),
        toneColor,
        VIEW_WIDTH: VIEW_W,
        // Taille de texte recommandée (px réels) pour l'option `fontSizePx`.
        defaultFontSizePx: DEFAULT_FONT_PX,
    };
})();

// Exposition globale (scripts classiques de la page).
if (typeof window !== "undefined") {
    window.HolafCharts = HolafCharts;
}

// Export ESM (import { HolafCharts } from "./holaf-charts.js").
export { HolafCharts };
