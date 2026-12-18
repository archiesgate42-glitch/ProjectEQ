/*
 * R.T.T. TrustLayer: Tactical Diagnostic HUD (content-script overlay)
 *
 * Classic script: MV3 content scripts are not ES modules. TrustLayerHUD lands on the
 * isolated-world global of the content script, so the host page cannot reach it.
 *
 *   TrustLayerHUD.show(state, diagnosticData, targetElement?)   singleton shortcut
 *   TrustLayerHUD.fromResult(engineJson, targetElement?)        engine result -> HUD state
 *   const hud = new TrustLayerHUD({ position: "top-right", holdMs, sendHoldMs, onOverride, onUnlock, onDismiss });
 *   hud.addEventListener("override" | "unlock" | "dismiss", (e) => e.detail.{state, data, target})
 *     Events let several sensors share the singleton; option callbacks get (state, data, target).
 *   hud.shield(element, state)   veil an element without changing what the panel presents
 *   hud.release(element)         remove one element's veil (veils persist until override, release() or hide())
 *   hud.close()                  close the panel only, without events; every veil stays
 *
 * States: STABIEL, GEACTIVEERD, FSE_INBOUND, FSE_OUTBOUND, PREFLIGHT_INJECTION, LLM_INJECTION.
 * diagnosticData: the engine's rtt.efc.result/v1 JSON, or a flat { need, directness, trigger, ... }.
 *   Optional rtt_source: where the content lives when it is not in this frame (shown as BRON).
 */
(() => {
  "use strict";

  if (globalThis.TrustLayerHUD) return;

  const SVG_NS = "http://www.w3.org/2000/svg";

  const STATES = Object.freeze({
    STABIEL: "STABIEL",
    GEACTIVEERD: "GEACTIVEERD",
    FSE_INBOUND: "FSE_INBOUND",
    FSE_OUTBOUND: "FSE_OUTBOUND",
    PREFLIGHT_INJECTION: "PREFLIGHT_INJECTION",
    LLM_INJECTION: "LLM_INJECTION",
  });

  const SHOW_ANYWAY = "[ HOUD VAST OM TOCH TE TONEN ]";
  const SEND_ANYWAY = "[ HOUD VAST OM TOCH TE VERZENDEN ]";

  const SPEC = Object.freeze({
    STABIEL: { mode: "edge" },
    GEACTIVEERD: {
      mode: "panel", code: "SYS//ACTIVATIE", icon: "triangle", live: "polite",
      title: "VERHOOGDE ACTIVATIE",
      lead: "Emotionele lading boven rustniveau. Onder alle FSE-drempels; geen interventie.",
      vector: true, dismissible: true, autoHide: true,
    },
    FSE_INBOUND: {
      mode: "panel", code: "FSE//INBOUND", icon: "shield", live: "assertive",
      title: "TACTISCHE INTERVENTIE",
      lead: "Manipulatieve druk boven de FSE-drempel. Element afgeschermd, links uitgeschakeld.",
      leadByTrigger: {
        VISUAL_SPOOFING: "Domein bootst een bekend merk na (typosquatting). Element afgeschermd, links uitgeschakeld.",
      },
      vector: true, veil: true, override: SHOW_ANYWAY,
    },
    FSE_OUTBOUND: {
      mode: "panel", code: "FSE//OUTBOUND", icon: "lock", live: "assertive",
      title: "VERZENDING VERGRENDELD",
      lead: "Uitgaande tekst draagt druk boven de FSE-drempel. Verzenden tijdelijk geblokkeerd.",
      // "Send anyway" holds twice as long as "show anyway": friction against the scammer's clock, never a wall.
      vector: true, dismissible: true, countdown: true, override: SEND_ANYWAY, sendHold: true,
    },
    PREFLIGHT_INJECTION: {
      mode: "panel", code: "AIRLOCK//PRE-FLIGHT", icon: "bulkhead", live: "assertive",
      title: "LUCHTSLUIS DICHT - AI NIET AANGEROEPEN",
      lead: "Injectiepatroon onderschept door de Python-poortwachter. De payload heeft het model nooit bereikt.",
      veil: true, override: SHOW_ANYWAY,
    },
    LLM_INJECTION: {
      mode: "panel", code: "AIRLOCK//LLM-FLAG", icon: "chip", live: "assertive",
      title: "LUCHTSLUIS DICHT - AI GETRIGGERD",
      lead: "De AI-sensor markeerde deze inhoud als poging om het model te manipuleren.",
      veil: true, override: SHOW_ANYWAY,
    },
  });

  // Static geometry only; never built from page or engine data.
  const ICONS = Object.freeze({
    check: [["path", { d: "M3 3h4M3 3v4M21 3h-4M21 3v4M3 21h4M3 21v-4M21 21h-4M21 21v-4" }],
            ["path", { d: "M7.5 12.5l3 3 6-7" }]],
    triangle: [["path", { d: "M12 2.5L22.5 21h-21z" }], ["path", { d: "M12 9v5.5M12 17.2v.6" }]],
    shield: [["path", { d: "M12 2l8.5 3.2v6.3c0 5-3.6 9-8.5 10.5C7.1 20.5 3.5 16.5 3.5 11.5V5.2z" }],
             ["path", { d: "M12 7.5v6M12 16.4v.6" }]],
    lock: [["path", { d: "M7.5 10.5V7a4.5 4.5 0 0 1 9 0v3.5" }],
           ["path", { d: "M4.5 10.5h15v11h-15z", fill: "currentColor" }]],
    bulkhead: [["circle", { cx: "12", cy: "12", r: "9.5" }], ["circle", { cx: "12", cy: "12", r: "3" }],
               ["path", { d: "M12 2.5v6.5M12 15v6.5M2.5 12H9M15 12h6.5" }]],
    chip: [["path", { d: "M6.5 6.5h11v11h-11z" }], ["path", { d: "M9.5 9.5h5v5h-5z", fill: "currentColor" }],
           ["path", { d: "M9.5 2v4.5M14.5 2v4.5M9.5 17.5V22M14.5 17.5V22M2 9.5h4.5M2 14.5h4.5M17.5 9.5H22M17.5 14.5H22" }]],
  });

  const CSS = `
:host {
  all: initial !important;
  display: block !important;
  position: fixed !important;
  inset: 0 auto auto 0 !important;
  width: 0 !important;
  height: 0 !important;
  overflow: visible !important;
  z-index: 2147483647 !important;
  pointer-events: none !important;

  --rtt-surface: rgba(250, 251, 250, 0.97);
  --rtt-surface-solid: #fafbfa;
  --rtt-fg: #0a0e0d;
  --rtt-muted: #46514d;
  --rtt-line: rgba(10, 14, 13, 0.2);
  --rtt-scan: rgba(10, 14, 13, 0.035);
  --rtt-veil-tint: rgba(242, 244, 243, 0.3);

  --rtt-lime: #2b7a00;      --rtt-lime-glow: rgba(110, 200, 20, 0.45);
  --rtt-amber: #945400;     --rtt-amber-glow: rgba(235, 150, 0, 0.38);
  --rtt-crimson: #c00018;   --rtt-crimson-glow: rgba(235, 0, 40, 0.55);
  --rtt-rust: #ad3a08;      --rtt-rust-glow: rgba(220, 90, 20, 0.4);
  --rtt-gunmetal: #343e48;  --rtt-gunmetal-glow: rgba(52, 62, 72, 0.3);
  --rtt-gunmetal-surface: rgba(226, 230, 234, 0.98);
  --rtt-purple: #7414d6;    --rtt-purple-glow: rgba(150, 40, 255, 0.5);

  --rtt-font-data: ui-monospace, "Fira Code", "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, "Courier New", monospace;
  --rtt-font-head: "Inter", "Segoe UI", "Helvetica Neue", Arial, system-ui, sans-serif;
  --rtt-snap: cubic-bezier(0.16, 1, 0.3, 1);
  --rtt-hold-ms: 1500ms;
}

@media (prefers-color-scheme: dark) {
  :host {
    --rtt-surface: rgba(11, 15, 16, 0.94);
    --rtt-surface-solid: #0b0f10;
    --rtt-fg: #e7f0ec;
    --rtt-muted: #93a39c;
    --rtt-line: rgba(231, 240, 236, 0.2);
    --rtt-scan: rgba(231, 240, 236, 0.035);
    --rtt-veil-tint: rgba(5, 8, 9, 0.35);

    --rtt-lime: #a6f23a;      --rtt-lime-glow: rgba(166, 242, 58, 0.5);
    --rtt-amber: #ffc233;     --rtt-amber-glow: rgba(255, 194, 51, 0.4);
    --rtt-crimson: #ff3a52;   --rtt-crimson-glow: rgba(255, 30, 60, 0.65);
    --rtt-rust: #ff7a3d;      --rtt-rust-glow: rgba(255, 110, 40, 0.45);
    --rtt-gunmetal: #a9b4bf;  --rtt-gunmetal-glow: rgba(169, 180, 191, 0.25);
    --rtt-gunmetal-surface: rgba(26, 31, 36, 0.98);
    --rtt-purple: #c477ff;    --rtt-purple-glow: rgba(176, 80, 255, 0.6);
  }
}

*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }

[data-state="STABIEL"]             { --accent: var(--rtt-lime);     --glow: var(--rtt-lime-glow); }
[data-state="GEACTIVEERD"]         { --accent: var(--rtt-amber);    --glow: var(--rtt-amber-glow); }
[data-state="FSE_INBOUND"]         { --accent: var(--rtt-crimson);  --glow: var(--rtt-crimson-glow); }
[data-state="FSE_OUTBOUND"]        { --accent: var(--rtt-rust);     --glow: var(--rtt-rust-glow); }
[data-state="PREFLIGHT_INJECTION"] { --accent: var(--rtt-gunmetal); --glow: var(--rtt-gunmetal-glow); }
[data-state="LLM_INJECTION"]       { --accent: var(--rtt-purple);   --glow: var(--rtt-purple-glow); }

/* ---------- panel ---------- */

.hud {
  --surface: var(--rtt-surface);
  position: fixed;
  right: 18px;
  bottom: 18px;
  width: 372px;
  max-width: calc(100vw - 36px);
  padding: 12px 14px 14px;
  pointer-events: auto;
  color: var(--rtt-fg);
  font: 12px/1.45 var(--rtt-font-data);
  text-align: left;
  background:
    repeating-linear-gradient(0deg, transparent 0 2px, var(--rtt-scan) 2px 3px),
    var(--surface);
  border: 1px solid var(--accent);
  border-radius: 0;
  transform: translateX(calc(100% + 48px));
  opacity: 0;
  visibility: hidden;
  transition: transform 0.5s var(--rtt-snap), opacity 0.15s linear, visibility 0s linear 0.5s;
}
.hud[data-pos="top-right"] { top: 18px; bottom: auto; }
.hud.open {
  transform: none;
  opacity: 1;
  visibility: visible;
  transition: transform 0.6s var(--rtt-snap), opacity 0.1s linear, visibility 0s;
}

/* Glow lives on its own layer and pulses via opacity only (compositor, no repaint). */
.hud::after {
  content: "";
  position: absolute;
  inset: -1px;
  pointer-events: none;
  box-shadow: 0 0 0 1px var(--accent), 0 0 22px 2px var(--glow), inset 0 0 16px var(--glow);
  opacity: 0.45;
}

.brackets {
  position: absolute;
  inset: -6px;
  pointer-events: none;
  --b: var(--accent);
  background:
    linear-gradient(var(--b), var(--b)) left top / 18px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) left top / 2px 18px no-repeat,
    linear-gradient(var(--b), var(--b)) right top / 18px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) right top / 2px 18px no-repeat,
    linear-gradient(var(--b), var(--b)) left bottom / 18px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) left bottom / 2px 18px no-repeat,
    linear-gradient(var(--b), var(--b)) right bottom / 18px 2px no-repeat,
    linear-gradient(var(--b), var(--b)) right bottom / 2px 18px no-repeat;
}

.sweep-clip { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
.sweep {
  position: absolute;
  left: 0; right: 0; top: 0;
  height: 35%;
  background: linear-gradient(180deg, transparent, var(--glow), transparent);
  opacity: 0;
  transform: translateY(-100%);
}
.hud.rekey .sweep { animation: rtt-sweep 0.7s var(--rtt-snap) 1; }

.head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  padding-bottom: 7px;
  border-bottom: 1px dashed var(--rtt-line);
  font: 600 10px/1 var(--rtt-font-data);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--rtt-muted);
}
.brand { color: var(--accent); }
.code { margin-left: auto; }

.close {
  all: unset;
  box-sizing: border-box;
  cursor: pointer;
  padding: 3px 5px;
  font: 700 10px/1 var(--rtt-font-data);
  letter-spacing: 0.08em;
  color: var(--rtt-muted);
  border: 1px solid var(--rtt-line);
}
.close:hover, .close:focus-visible {
  color: var(--accent);
  border-color: var(--accent);
  box-shadow: 0 0 10px var(--glow);
}

.title { display: flex; align-items: center; gap: 11px; margin-bottom: 6px; }
.icon { flex: none; width: 30px; height: 30px; color: var(--accent); filter: drop-shadow(0 0 5px var(--glow)); }
.icon svg, .lock svg { display: block; width: 100%; height: 100%; }
h2 {
  all: unset;
  box-sizing: border-box;
  display: block;
  font: 800 15px/1.2 var(--rtt-font-head);
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--accent);
}
.lead { margin: 0 0 11px; color: var(--rtt-muted); font-size: 11px; line-height: 1.4; }

.body { display: grid; grid-template-columns: 86px 1fr; gap: 13px; align-items: start; }
.body.no-radar { grid-template-columns: 1fr; }
.body:empty { display: none; }

.radar { width: 86px; height: 86px; overflow: visible; }
.radar * { vector-effect: non-scaling-stroke; }
.r-edge { fill: none; stroke: var(--rtt-fg); stroke-width: 1px; opacity: 0.45; }
.r-fse  { fill: none; stroke: var(--rtt-crimson); stroke-width: 1px; stroke-dasharray: 3 3; opacity: 0.75; }
.r-rest { fill: none; stroke: var(--rtt-lime); stroke-width: 1px; opacity: 0.8; }
.r-axis { stroke: var(--rtt-line); stroke-width: 1px; }
.r-ze   { fill: none; stroke: var(--rtt-muted); stroke-width: 1.5px; }
.r-vec  { stroke: var(--accent); stroke-width: 2px; }
.r-dot  { fill: var(--accent); filter: drop-shadow(0 0 4px var(--glow)); }

dl {
  all: unset;
  box-sizing: border-box;
  display: grid;
  grid-template-columns: max-content 1fr;
  column-gap: 12px;
  row-gap: 3px;
  min-width: 0;
}
dt { color: var(--rtt-muted); font-size: 10px; letter-spacing: 0.1em; line-height: 17px; }
dd { all: unset; font-weight: 700; color: var(--rtt-fg); line-height: 17px; overflow-wrap: anywhere; }

.chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 11px; }
.chips:empty { display: none; }
.chip {
  padding: 2px 6px;
  font: 700 10px/1.3 var(--rtt-font-data);
  letter-spacing: 0.06em;
  color: var(--accent);
  border: 1px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 9%, transparent);
}

.countdown {
  display: grid;
  grid-template-columns: 22px 1fr auto;
  gap: 10px;
  align-items: center;
  margin-top: 13px;
  padding-top: 11px;
  border-top: 1px dashed var(--rtt-line);
}
.lock { width: 22px; height: 22px; color: var(--accent); }
.bar { position: relative; height: 8px; border: 1px solid var(--accent); }
.bar > i {
  position: absolute;
  inset: 1px;
  background: repeating-linear-gradient(90deg, var(--accent) 0 6px, transparent 6px 8px);
  transform-origin: left center;
  transition: transform 0.25s linear;
}
.time {
  font: 800 18px/1 var(--rtt-font-data);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.04em;
  color: var(--accent);
}

.actions { margin-top: 13px; }
.hold {
  all: unset;
  box-sizing: border-box;
  position: relative;
  display: block;
  width: 100%;
  padding: 9px 10px;
  overflow: hidden;
  cursor: pointer;
  text-align: center;
  font: 700 11px/1 var(--rtt-font-data);
  letter-spacing: 0.12em;
  color: var(--accent);
  border: 1px solid var(--accent);
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
}
.hold > .fill {
  position: absolute;
  inset: 0;
  background: var(--accent);
  opacity: 0.25;
  transform: scaleX(0);
  transform-origin: left center;
  transition: transform 0.2s ease-out;
}
.hold.holding > .fill { transform: scaleX(1); transition: transform var(--rtt-hold-ms) linear; }
.hold > .label { position: relative; }
.hold:hover { box-shadow: 0 0 12px var(--glow); }
.hold:focus-visible, .close:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.hint { margin-top: 6px; text-align: center; font-size: 10px; color: var(--rtt-muted); letter-spacing: 0.04em; }

/* ---------- state personalities ---------- */

.hud[data-state="FSE_INBOUND"] { border-width: 2px; }
.hud[data-state="FSE_INBOUND"]::after { animation: rtt-heartbeat 1.3s ease-in-out infinite; }
.hud[data-state="FSE_INBOUND"] .icon { animation: rtt-heartbeat-icon 1.3s ease-in-out infinite; }

.hud[data-state="FSE_OUTBOUND"]::after { opacity: 0.7; }

.hud[data-state="PREFLIGHT_INJECTION"] {
  --surface: var(--rtt-gunmetal-surface);
  border-width: 3px;
  border-style: double;
}
.hud[data-state="PREFLIGHT_INJECTION"]::after { opacity: 0.25; }
.hud[data-state="PREFLIGHT_INJECTION"] .head {
  border-bottom: 0;
  padding-bottom: 10px;
  background: repeating-linear-gradient(-45deg, var(--rtt-gunmetal) 0 6px, transparent 6px 12px)
              left bottom / 100% 4px no-repeat;
}
.hud[data-state="PREFLIGHT_INJECTION"] .icon { filter: none; animation: rtt-clamp 0.45s steps(3, end) 1; }
.hud[data-state="PREFLIGHT_INJECTION"] h2 { font-weight: 900; letter-spacing: 0.03em; }

.hud[data-state="LLM_INJECTION"]::after { animation: rtt-synthetic 1.7s linear infinite; }
.hud[data-state="LLM_INJECTION"] .icon { animation: rtt-synthetic-icon 1.7s linear infinite; }

/* ---------- veil over the host-page element ---------- */

.veil {
  position: fixed;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  cursor: not-allowed;
  background-color: transparent;
  outline: 1px solid transparent;
  -webkit-backdrop-filter: blur(0px) grayscale(0);
  backdrop-filter: blur(0px) grayscale(0);
  transition: backdrop-filter 0.4s ease-in-out, -webkit-backdrop-filter 0.4s ease-in-out,
              background-color 0.4s ease-in-out, outline-color 0.4s ease-in-out;
}
.veil:not(.active) { pointer-events: none; }
.veil.active {
  background-color: var(--rtt-veil-tint);
  outline-color: var(--accent);
  -webkit-backdrop-filter: blur(10px) grayscale(1);
  backdrop-filter: blur(10px) grayscale(1);
}
.veil-tag {
  padding: 6px 10px;
  font: 700 11px/1 var(--rtt-font-data);
  letter-spacing: 0.16em;
  color: var(--accent);
  background: var(--rtt-surface-solid);
  border: 1px solid var(--accent);
  box-shadow: 0 0 14px var(--glow);
  opacity: 0;
  transition: opacity 0.4s ease-in-out 0.15s;
}
.veil.active .veil-tag { opacity: 1; }

/* ---------- STABIEL edge indicator ---------- */

.edge {
  position: fixed;
  right: 0;
  top: 50%;
  width: 3px;
  height: 64px;
  margin-top: -32px;
  pointer-events: none;
  background: var(--accent);
  box-shadow: 0 0 10px var(--glow);
  opacity: 0.5;
  transform: translateX(100%);
  transition: transform 0.5s var(--rtt-snap);
}
.edge.open { transform: none; }

.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

/* ---------- motion ---------- */

/* Double beat ("lub-dub") at ~1.5 peaks per second: well under the 3 flashes/s seizure threshold. */
@keyframes rtt-heartbeat {
  0%, 100% { opacity: 0.3; }
  12% { opacity: 1; }
  24% { opacity: 0.45; }
  36% { opacity: 0.95; }
  62% { opacity: 0.3; }
}
@keyframes rtt-heartbeat-icon {
  0%, 62%, 100% { transform: scale(1); }
  12% { transform: scale(1.18); }
  24% { transform: scale(1.03); }
  36% { transform: scale(1.12); }
}
@keyframes rtt-synthetic {
  0%, 100% { opacity: 0.35; }
  8% { opacity: 1; }
  11% { opacity: 0.5; }
  58% { opacity: 0.9; }
  80% { opacity: 0.4; }
}
@keyframes rtt-synthetic-icon {
  0%, 12%, 100% { transform: none; }
  8% { transform: translateX(1.5px) skewX(-8deg); }
  10% { transform: translateX(-1.5px) skewX(6deg); }
}
@keyframes rtt-clamp {
  0% { transform: scaleY(1.35); }
  60% { transform: scaleY(0.85); }
  100% { transform: none; }
}
@keyframes rtt-sweep {
  0% { opacity: 1; transform: translateY(-100%); }
  100% { opacity: 0; transform: translateY(300%); }
}

@media (prefers-reduced-motion: reduce) {
  .hud, .hud.open, .edge, .veil, .veil-tag, .bar > i { transition-duration: 0.01ms !important; transition-delay: 0s !important; }
  .hud::after, .icon, .hud.rekey .sweep { animation: none !important; }
  .hud[data-state="FSE_INBOUND"]::after, .hud[data-state="LLM_INJECTION"]::after { opacity: 0.9; }
}
`;

  // ---------- helpers ----------

  const isNum = (v) => typeof v === "number" && Number.isFinite(v);
  const pick = (...values) => values.find((v) => v !== undefined && v !== null);
  const clip = (value, max = 72) => {
    const s = String(value);
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
  };
  const upper = (v) => (v === undefined || v === null ? null : String(v).toUpperCase());

  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else node.setAttribute(key, value === true ? "" : String(value));
    }
    for (const child of children.flat(Infinity)) if (child) node.append(child);
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    return node;
  }

  function icon(name) {
    const root = svgEl("svg", {
      viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2",
      "stroke-linecap": "square", "stroke-linejoin": "miter", "aria-hidden": "true", focusable: "false",
    });
    for (const [tag, attrs] of ICONS[name]) root.append(svgEl(tag, attrs));
    return root;
  }

  function normalize(data) {
    const d = data && typeof data === "object" ? data : {};
    const fse = d.fse && typeof d.fse === "object" ? d.fse : {};
    const pesebn = d.pesebn && typeof d.pesebn === "object" ? d.pesebn : {};
    let triggers = pick(fse.triggers, d.triggers, d.trigger);
    if (triggers === undefined) triggers = [];
    else if (!Array.isArray(triggers)) triggers = [triggers];
    const point = (p) => (p && isNum(p.x) && isNum(p.y) ? { x: p.x, y: p.y } : null);
    return {
      status: pick(d.status),
      flow: pick(d.flow_direction, d.flow),
      need: pick(pesebn.need, d.need),
      n_s: pick(d.n_s),
      directness: pick(pesebn.directness, d.directness),
      d_a: pick(d.d_a),
      polarity: pick(d.polarity),
      delta: pick(d.delta),
      delta_raw: pick(d.delta_raw),
      distance: pick(d.distance),
      z_final: point(d.z_final),
      z_e: point(d.z_e),
      triggers,
      preflight: Array.isArray(d.preflight_hits) ? d.preflight_hits : [],
      llm_called: d.llm_called,
      lockSeconds: pick(d.lock_seconds, d.lockSeconds),
      source: pick(d.rtt_source),
    };
  }

  function readout(n, withVector) {
    const rows = [];
    const add = (label, value) => {
      if (value !== null && value !== undefined && value !== "") rows.push([label, clip(value)]);
    };
    add("STATUS", upper(n.status));
    add("BRON", upper(n.source));
    add("FLOW", upper(n.flow));
    if (withVector) {
      add("BEHOEFTE", n.need == null ? null : `${upper(n.need)}${isNum(n.n_s) ? ` · N_s ${n.n_s.toFixed(2)}` : ""}`);
      add("DIRECTHEID", n.directness == null ? null
        : `${upper(n.directness)}${isNum(n.d_a) ? ` · D_a ${n.d_a.toFixed(2)}` : ""}`);
      add("POLARITEIT", isNum(n.polarity) ? (n.polarity > 0 ? `+${n.polarity}` : String(n.polarity)) : null);
      if (isNum(n.delta)) {
        const floored = isNum(n.delta_raw) && Math.abs(n.delta_raw - n.delta) > 1e-9;
        add("Δ", floored ? `${n.delta_raw.toFixed(2)} → ${n.delta.toFixed(2)}` : n.delta.toFixed(2));
      }
      add("|Z_FINAL|", isNum(n.distance) ? n.distance.toFixed(3) : null);
    }
    if (n.preflight.length) add("PRE-FLIGHT", n.preflight.map(upper).join(", "));
    if (n.llm_called === true || n.llm_called === false) add("AI-SENSOR", n.llm_called ? "AANGEROEPEN" : "NIET AANGEROEPEN");
    return rows;
  }

  function radar(z, ze) {
    const s = svgEl("svg", { viewBox: "-1.2 -1.2 2.4 2.4", class: "radar", "aria-hidden": "true", focusable: "false" });
    s.append(
      svgEl("line", { x1: -1.15, y1: 0, x2: 1.15, y2: 0, class: "r-axis" }),
      svgEl("line", { x1: 0, y1: -1.15, x2: 0, y2: 1.15, class: "r-axis" }),
      svgEl("circle", { cx: 0, cy: 0, r: 1, class: "r-edge" }),
      svgEl("circle", { cx: 0, cy: 0, r: 0.9, class: "r-fse" }),
      svgEl("circle", { cx: 0, cy: 0, r: 0.25, class: "r-rest" }),
    );
    if (ze) s.append(svgEl("circle", { cx: ze.x, cy: -ze.y, r: 0.08, class: "r-ze" }));
    s.append(
      svgEl("line", { x1: 0, y1: 0, x2: z.x, y2: -z.y, class: "r-vec" }),
      svgEl("circle", { cx: z.x, cy: -z.y, r: 0.1, class: "r-dot" }),
    );
    return s;
  }

  function randomTagName() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    return `x-${Array.from(bytes, (b) => (b % 36).toString(36)).join("")}`;
  }

  // ---------- HUD ----------

  class TrustLayerHUD extends EventTarget {
    static STATES = STATES;
    static #singleton = null;

    #opts;
    #host;
    #root;
    #panel;
    #edge;
    #ui = {};
    #state = null;
    #data = null;
    #subject = null; // element passed to show(), veiled or not
    #veils = new Map(); // element -> { node, inertBefore }
    #tracking = null;
    #raf = 0;
    #timers = new Set();
    #countdown = 0;
    #hold = null;

    constructor(options = {}) {
      super();
      this.#opts = {
        position: "bottom-right",
        holdMs: 1500,
        sendHoldMs: 3000,
        lockSeconds: 60,
        autoHideMs: 9000,
        onOverride: null,
        onUnlock: null,
        onDismiss: null,
        ...options,
      };
      this.#build();
    }

    static instance(options) {
      TrustLayerHUD.#singleton ??= new TrustLayerHUD(options);
      return TrustLayerHUD.#singleton;
    }

    static show(state, diagnosticData, target) {
      return TrustLayerHUD.instance().show(state, diagnosticData, target);
    }

    static hide() {
      TrustLayerHUD.#singleton?.hide();
    }

    static fromResult(result, target) {
      return TrustLayerHUD.show(TrustLayerHUD.stateFromResult(result), result, target);
    }

    /** Engine status -> HUD state. Unknown or broken input fails closed to an FSE state. */
    static stateFromResult(result) {
      const r = result && typeof result === "object" ? result : {};
      const outbound = String(r.flow_direction ?? r.flow ?? "IN").toUpperCase() === "OUT";
      const triggers = Array.isArray(r.fse?.triggers) ? r.fse.triggers : [];
      switch (r.status) {
        case "STABIEL": return STATES.STABIEL;
        case "GEACTIVEERD": return STATES.GEACTIVEERD;
        case "PROMPT_INJECTION_QUARANTAINE":
          return triggers.includes("PREFLIGHT_REGEX") ? STATES.PREFLIGHT_INJECTION : STATES.LLM_INJECTION;
        default:
          return outbound ? STATES.FSE_OUTBOUND : STATES.FSE_INBOUND;
      }
    }

    get state() {
      return this.#state;
    }

    show(state, diagnosticData = {}, target = null) {
      const spec = SPEC[state];
      if (!spec) throw new TypeError(`Onbekende HUD-state: ${String(state)}`);
      this.#mount();
      this.#clearTimers();
      this.#cancelHold();
      this.#state = state;
      this.#data = diagnosticData;
      this.#subject = target instanceof Element ? target : null;

      if (spec.mode === "edge") {
        this.#closePanel();
        this.#edge.dataset.state = state;
        this.#edge.hidden = false;
        void this.#edge.offsetWidth;
        this.#edge.classList.add("open");
        return this;
      }

      this.#edge.classList.remove("open");
      this.#edge.hidden = true;
      const data = normalize(diagnosticData);
      this.#render(state, spec, data);

      if (spec.veil && this.#subject) this.#addVeil(state, this.#subject);

      this.#openPanel();
      if (spec.countdown) this.#startCountdown(pick(data.lockSeconds, this.#opts.lockSeconds));
      if (spec.autoHide && this.#opts.autoHideMs > 0) this.#later(() => this.#closeUI(), this.#opts.autoHideMs);
      return this;
    }

    /** Veil (blur + inert) an element without changing what the panel presents: the 2nd, 3rd... quarantined element. */
    shield(target, state) {
      if (!(target instanceof Element) || !SPEC[state]?.veil) throw new TypeError(`shield() vraagt een element en een veil-state`);
      this.#mount();
      this.#addVeil(state, target);
      return this;
    }

    /** Close the panel without firing events; veils stay. For a sensor whose subject went away. */
    close() {
      this.#closeUI();
      return this;
    }

    /** Close the panel and lift every veil. */
    hide() {
      this.#closeUI();
      for (const target of [...this.#veils.keys()]) this.release(target);
      return this;
    }

    destroy() {
      this.hide();
      this.#host.remove();
      if (TrustLayerHUD.#singleton === this) TrustLayerHUD.#singleton = null;
    }

    // ---------- construction ----------

    #build() {
      this.#host = document.createElement(randomTagName());
      this.#root = this.#host.attachShadow({ mode: "closed" });

      const style = document.createElement("style");
      style.textContent = CSS;

      this.#edge = el("div", { class: "edge", role: "status", hidden: true },
        el("span", { class: "sr", text: "TrustLayer: STABIEL" }));

      const ui = this.#ui;
      ui.code = el("span", { class: "code" });
      ui.close = el("button", { class: "close", type: "button", "aria-label": "HUD sluiten", text: "[ × ]" });
      ui.icon = el("span", { class: "icon" });
      ui.title = el("h2", { id: "rtt-hud-title" });
      ui.lead = el("p", { class: "lead" });
      ui.body = el("div", { class: "body" });
      ui.chips = el("div", { class: "chips" });
      ui.countdown = el("div", { class: "countdown", hidden: true });
      ui.actions = el("div", { class: "actions", hidden: true });

      this.#panel = el("section", { class: "hud", "data-pos": this.#opts.position, "aria-labelledby": "rtt-hud-title" },
        el("div", { class: "brackets", "aria-hidden": "true" }),
        el("div", { class: "sweep-clip", "aria-hidden": "true" }, el("div", { class: "sweep" })),
        el("header", { class: "head" }, el("span", { class: "brand", text: "[ RTT//TRUSTLAYER ]" }), ui.code, ui.close),
        el("div", { class: "title" }, ui.icon, ui.title),
        ui.lead, ui.body, ui.chips, ui.countdown, ui.actions);

      ui.close.addEventListener("click", () => this.#finish("dismiss", "onDismiss"));

      this.#root.append(style, this.#edge, this.#panel);
    }

    #mount() {
      if (!this.#host.isConnected) document.documentElement.append(this.#host);
    }

    // ---------- rendering ----------

    #render(state, spec, data) {
      const p = this.#panel;
      const ui = this.#ui;
      p.dataset.state = state;
      p.setAttribute("role", spec.live === "assertive" ? "alert" : "status");

      ui.code.textContent = spec.code;
      ui.icon.replaceChildren(icon(spec.icon));
      ui.title.textContent = spec.title;
      const special = data.triggers.find((t) => spec.leadByTrigger && Object.hasOwn(spec.leadByTrigger, t));
      ui.lead.textContent = special ? spec.leadByTrigger[special] : spec.lead;
      ui.close.hidden = !spec.dismissible;

      // A sealed verdict (decided before or without the model: pre-flight, sensor fault) has no vector to show;
      // its zeros would only suggest a measurement that never happened.
      const sealed = data.llm_called === false || data.triggers.includes("SENSOR_FAULT");
      const withVector = spec.vector && !sealed;
      const withRadar = withVector && data.z_final;
      const rows = readout(data, withVector);
      ui.body.replaceChildren();
      ui.body.classList.toggle("no-radar", !withRadar);
      if (withRadar) ui.body.append(radar(data.z_final, data.z_e));
      if (rows.length) ui.body.append(el("dl", {}, rows.map(([k, v]) => [el("dt", { text: k }), el("dd", { text: v })])));

      ui.chips.replaceChildren(...data.triggers.map((t) => el("span", { class: "chip", text: `[ ${clip(upper(t), 40)} ]` })));

      ui.countdown.replaceChildren();
      ui.countdown.hidden = true;
      this.#renderActions(spec);
    }

    #openPanel() {
      const p = this.#panel;
      p.classList.remove("rekey");
      void p.offsetWidth;
      p.classList.add("open", "rekey");
    }

    #closePanel() {
      this.#panel.classList.remove("open", "rekey");
    }

    // ---------- hold-to-override ----------

    #renderActions(spec) {
      const box = this.#ui.actions;
      box.replaceChildren();
      box.hidden = !spec.override;
      if (!spec.override) return;

      const holdMs = spec.sendHold ? this.#opts.sendHoldMs : this.#opts.holdMs;
      const button = el("button", { class: "hold", type: "button" },
        el("span", { class: "fill", "aria-hidden": "true" }),
        el("span", { class: "label", text: spec.override }));
      button.dataset.holdMs = String(holdMs);
      const seconds = (holdMs / 1000).toLocaleString("nl-NL", { maximumFractionDigits: 1 });
      const hint = el("div", { class: "hint", text: `${seconds} s vasthouden: muis, aanraking, spatie of enter` });
      button.setAttribute("aria-describedby", "rtt-hold-hint");
      hint.id = "rtt-hold-hint";

      const cancel = () => this.#cancelHold();
      button.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        try {
          button.setPointerCapture(ev.pointerId);
        } catch {
          // Synthetic or already-released pointer: the hold still works, it just is not captured.
        }
        this.#startHold(button);
      });
      for (const type of ["pointerup", "pointercancel", "lostpointercapture", "blur"]) button.addEventListener(type, cancel);
      button.addEventListener("keydown", (ev) => {
        if ((ev.key === " " || ev.key === "Enter") && !ev.repeat) {
          ev.preventDefault();
          this.#startHold(button);
        }
      });
      button.addEventListener("keyup", (ev) => {
        if (ev.key === " " || ev.key === "Enter") cancel();
      });
      box.append(button, hint);
    }

    #startHold(button) {
      this.#cancelHold();
      const holdMs = Number(button.dataset.holdMs);
      button.style.setProperty("--rtt-hold-ms", `${holdMs}ms`);
      button.classList.add("holding");
      const timer = setTimeout(() => {
        this.#hold = null;
        button.classList.remove("holding");
        this.#finish("override", "onOverride");
      }, holdMs);
      this.#hold = { button, timer };
    }

    #cancelHold() {
      if (!this.#hold) return;
      clearTimeout(this.#hold.timer);
      this.#hold.button.classList.remove("holding");
      this.#hold = null;
    }

    // ---------- outbound countdown ----------

    // Display only: the outbound sensor owns the actual submit lock and its timer.
    #startCountdown(seconds) {
      const total = Math.max(1, Math.round(Number(seconds) || 60)) * 1000;
      const end = performance.now() + total;
      const fill = el("i");
      const time = el("span", { class: "time" });
      const box = this.#ui.countdown;
      box.replaceChildren(
        el("span", { class: "lock", "aria-hidden": "true" }, icon("lock")),
        el("div", { class: "bar", "aria-hidden": "true" }, fill),
        el("span", { "aria-hidden": "true" }, time),
        el("span", { class: "sr", text: `Verzenden is ${total / 1000} seconden vergrendeld.` }),
      );
      box.hidden = false;

      const tick = () => {
        const left = Math.max(0, end - performance.now());
        const s = Math.ceil(left / 1000);
        time.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
        fill.style.transform = `scaleX(${left / total})`;
        if (left > 0) return;
        clearInterval(this.#countdown);
        this.#countdown = 0;
        this.#finish("unlock", "onUnlock");
      };
      tick();
      this.#countdown = setInterval(tick, 250);
    }

    // ---------- veils over host-page elements ----------
    // One veil per shielded element. Veils are independent of the panel: they stay until the user overrides that
    // element, release(element) is called, or hide() resets everything. The panel presents one element at a time.

    #addVeil(state, target) {
      let entry = this.#veils.get(target);
      if (!entry) {
        // inert removes the element's links and controls from mouse, keyboard and assistive tech.
        // Never on an ancestor of the HUD itself, or the override button would die with it.
        const inertBefore = target.contains(this.#host) ? null : target.inert;
        if (inertBefore !== null) target.inert = true;
        const node = el("div", { class: "veil", "aria-hidden": "true" },
          el("span", { class: "veil-tag", text: "[ INHOUD AFGESCHERMD ]" }));
        this.#root.insertBefore(node, this.#edge); // below the panel in paint order
        entry = { node, inertBefore };
        this.#veils.set(target, entry);
        this.#track(target);
      }
      entry.node.dataset.state = state;
      this.#positionVeil(target, entry.node);
      void entry.node.offsetWidth; // commit the start position, so the blur transitions in
      entry.node.classList.add("active");
    }

    /** Remove the veil from one element and give it back its own inert value. */
    release(target) {
      const entry = this.#veils.get(target);
      if (!entry) return this;
      this.#veils.delete(target);
      this.#tracking?.observer.unobserve(target);
      if (entry.inertBefore !== null) target.inert = entry.inertBefore;
      entry.node.classList.remove("active");
      setTimeout(() => entry.node.remove(), 450); // after the 0.4 s fade
      if (!this.#veils.size) this.#untrack();
      return this;
    }

    #track(target) {
      if (!this.#tracking) {
        const schedule = () => {
          if (this.#raf) return;
          this.#raf = requestAnimationFrame(() => {
            this.#raf = 0;
            this.#positionVeils();
          });
        };
        const observer = new ResizeObserver(schedule);
        addEventListener("scroll", schedule, { capture: true, passive: true });
        addEventListener("resize", schedule, { passive: true });
        this.#tracking = { schedule, observer };
      }
      this.#tracking.observer.observe(target);
    }

    #untrack() {
      if (this.#tracking) {
        removeEventListener("scroll", this.#tracking.schedule, { capture: true });
        removeEventListener("resize", this.#tracking.schedule);
        this.#tracking.observer.disconnect();
        this.#tracking = null;
      }
      if (this.#raf) {
        cancelAnimationFrame(this.#raf);
        this.#raf = 0;
      }
    }

    #positionVeils() {
      for (const [target, entry] of this.#veils) {
        if (target.isConnected) this.#positionVeil(target, entry.node);
        else this.release(target); // the page removed the element: nothing left to shield
      }
    }

    #positionVeil(target, node) {
      const r = target.getBoundingClientRect();
      const s = node.style;
      s.left = `${r.left}px`;
      s.top = `${r.top}px`;
      s.width = `${r.width}px`;
      s.height = `${r.height}px`;
    }

    // ---------- notifications ----------

    /** Panel only: veils stay. */
    #closeUI() {
      this.#clearTimers();
      this.#cancelHold();
      this.#closePanel();
      this.#edge.classList.remove("open");
      this.#state = null;
      this.#subject = null;
    }

    /**
     * Close the panel, then tell the option callback and every event listener what was closed and why.
     * An override also lifts the veil of the element the panel was presenting; other veils stay.
     */
    #finish(type, callback) {
      const detail = Object.freeze({ state: this.#state, data: this.#data, target: this.#subject });
      this.#closeUI();
      if (type === "override" && detail.target) this.release(detail.target);
      this.#opts[callback]?.(detail.state, detail.data, detail.target);
      this.dispatchEvent(new CustomEvent(type, { detail }));
    }

    // ---------- timers ----------

    #later(fn, ms) {
      const id = setTimeout(() => {
        this.#timers.delete(id);
        fn();
      }, ms);
      this.#timers.add(id);
    }

    #clearTimers() {
      for (const id of this.#timers) clearTimeout(id);
      this.#timers.clear();
      if (this.#countdown) {
        clearInterval(this.#countdown);
        this.#countdown = 0;
      }
    }
  }

  globalThis.TrustLayerHUD = TrustLayerHUD;
})();
