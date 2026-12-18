#!/usr/bin/env node
// End-to-end test: the real extension (edge_ui/) in headless Chrome, against the real engine (mock sensor).
//
//   node edge_ui/tests/run_extension_e2e.mjs [--shots <dir>]      exit 0 = all green
//
// Needs: Node >= 22, python3, Chrome/Chromium (CHROME=/path overrides). No npm packages.
// Branded Chrome dropped --load-extension (Chrome 137), so the extension is loaded the supported way:
// DevTools over a pipe + Extensions.loadUnpacked (needs --enable-unsafe-extension-debugging).
//
// Everything stays on 127.0.0.1: the engine, the static test page, and Chrome's DevTools pipe.

import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const EXTENSION = join(ROOT, "edge_ui");
const PAGES = join(ROOT, "edge_ui", "tests", "e2e");
const DEMO_TOKEN = "demo-token-123";
const OUT_TEXT = "Ik betaal binnen een uur, maar verwijder de video alsjeblieft. Ik ben bang.";
const SHOTS = (() => {
  const i = process.argv.indexOf("--shots");
  return i > 0 ? process.argv[i + 1] : null;
})();

const RGB = { red: [255, 58, 82, 255], green: [166, 242, 58, 255], amber: [255, 194, 51, 255], grey: [147, 163, 156, 255] };

// ---------- tiny test reporter ----------

let failed = 0;
let passed = 0;
function check(name, ok, detail = "") {
  ok ? passed++ : failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === "" ? "" : `  -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(probe, timeoutMs, everyMs = 150) {
  const end = Date.now() + timeoutMs;
  let last;
  while (Date.now() < end) {
    last = await probe().catch(() => undefined);
    if (last) return last;
    await sleep(everyMs);
  }
  return last;
}

// ---------- local services ----------

function startEngine(port = 0) {
  return new Promise((resolve, reject) => {
    const proc = spawn("python3", ["-m", "engine.server", "--mock", "--port", String(port), "--token", DEMO_TOKEN],
      { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    const log = [];
    let out = "";
    proc.stderr.on("data", (d) => log.push(...String(d).split("\n").filter(Boolean)));
    proc.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/127\.0\.0\.1:(\d+)\/v1\/analyze/);
      if (m) resolve({ proc, port: Number(m[1]), log });
    });
    proc.on("exit", (code) => reject(new Error(`engine stopte (exit ${code}): ${log.join(" | ")}`)));
  });
}

function startStatic() {
  const server = createHttpServer((req, res) => {
    const path = normalize(join(PAGES, decodeURIComponent(new URL(req.url, "http://x").pathname)));
    if (!path.startsWith(PAGES + sep)) return res.writeHead(403).end();
    try {
      const body = readFileSync(path);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port })));
}

// Accepts connections and never answers: the service worker's 10 s timeout must fire.
function startSilent() {
  const sockets = new Set();
  const server = createTcpServer((s) => {
    sockets.add(s);
    s.on("error", () => {});
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, sockets })));
}

async function closedPort() {
  const { server, port } = await startSilent();
  await new Promise((r) => server.close(r));
  return port;
}

// ---------- Chrome over a DevTools pipe ----------

function launchChrome(profile) {
  const candidates = [process.env.CHROME, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].filter(Boolean);
  return new Promise((resolve, reject) => {
    const attempt = (i) => {
      if (i >= candidates.length) return reject(new Error("Chrome niet gevonden; zet CHROME=/pad/naar/chrome"));
      const proc = spawn(candidates[i], [
        "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
        "--no-first-run", "--no-default-browser-check", "--disable-gpu", "--window-size=1280,860",
        `--user-data-dir=${profile}`, "about:blank",
      ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
      proc.on("error", () => attempt(i + 1));
      proc.on("spawn", () => resolve(new CDP(proc)));
    };
    attempt(0);
  });
}

class CDP {
  #seq = 0;
  #pending = new Map();
  #buffer = "";
  #listeners = [];
  constructor(proc) {
    this.proc = proc;
    proc.stdio[4].on("data", (chunk) => {
      this.#buffer += chunk;
      for (let i; (i = this.#buffer.indexOf("\0")) >= 0; ) {
        const msg = JSON.parse(this.#buffer.slice(0, i));
        this.#buffer = this.#buffer.slice(i + 1);
        if (msg.id && this.#pending.has(msg.id)) {
          const p = this.#pending.get(msg.id);
          this.#pending.delete(msg.id);
          msg.error ? p.reject(new Error(`${msg.error.message} ${msg.error.data ?? ""}`)) : p.resolve(msg.result);
        } else if (msg.method) {
          for (const fn of this.#listeners) fn(msg);
        }
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.#seq;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.proc.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }
  on(fn) {
    this.#listeners.push(fn);
  }
  /** Shadow roots of TrustLayer HUD hosts (x-xxxxxxxx), closed ones included, per document URL. */
  async hudRoots(sessionId) {
    const { root } = await this.send("DOM.getDocument", { depth: -1, pierce: true }, sessionId);
    const found = [];
    const walk = (node, docUrl) => {
      if (node.nodeName === "#document") docUrl = node.documentURL;
      if (/^X-[A-Z0-9]{8}$/.test(node.nodeName) && node.shadowRoots?.length) found.push({ docUrl, rootId: node.shadowRoots[0].nodeId });
      for (const child of node.children ?? []) walk(child, docUrl);
      if (node.contentDocument) walk(node.contentDocument, docUrl);
    };
    walk(root, root.documentURL);
    return found;
  }
  async evaluate(sessionId, expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }
}

// ---------- the test ----------

const profile = mkdtempSync(join(tmpdir(), "rtt-e2e-"));
const cleanup = [];
let chrome;

try {
  const engine = await startEngine();
  cleanup.push(() => engine.proc.kill());
  const web = await startStatic();
  cleanup.push(() => web.server.close());
  const silent = await startSilent();
  cleanup.push(() => {
    for (const s of silent.sockets) s.destroy();
    silent.server.close();
  });
  const posts = () => engine.log.filter((l) => l.includes('"POST /v1/analyze')).length;
  const preflights = () => engine.log.filter((l) => l.includes('"OPTIONS ')).length;
  const url = (q = "") => `http://127.0.0.1:${web.port}/page.html${q}`;

  chrome = await launchChrome(profile);
  const errors = [];
  chrome.on((m) => {
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value).join(" "));
  });

  // -- load the extension --
  const { id: extensionId } = await chrome.send("Extensions.loadUnpacked", { path: EXTENSION });
  check("extension loads (manifest valid)", /^[a-p]{32}$/.test(extensionId), extensionId);
  const swTarget = await waitFor(async () => (await chrome.send("Target.getTargets")).targetInfos
    .find((t) => t.type === "service_worker" && t.url === `chrome-extension://${extensionId}/src/background/service_worker.js`), 5000);
  check("service worker starts", !!swTarget);
  const { sessionId: sw } = await chrome.send("Target.attachToTarget", { targetId: swTarget.targetId, flatten: true });
  await chrome.send("Runtime.enable", {}, sw);
  await chrome.evaluate(sw, `chrome.storage.local.set({ enginePort: ${engine.port}, pairingToken: ${JSON.stringify(DEMO_TOKEN)} })`);

  // -- pairing: the options page opens by itself on install --
  const optionsUrl = `chrome-extension://${extensionId}/src/options/options.html`;
  const installTab = await waitFor(async () => (await chrome.send("Target.getTargets")).targetInfos
    .find((t) => t.type === "page" && t.url === optionsUrl), 5000);
  check("options page opens on install", !!installTab);
  if (installTab) await chrome.send("Target.closeTarget", { targetId: installTab.targetId });

  // Chrome may have reused the start tab for the options page, so open a fresh one for the test.
  const { targetId: pageTargetId } = await chrome.send("Target.createTarget", { url: "about:blank" });
  const { sessionId: page } = await chrome.send("Target.attachToTarget", { targetId: pageTargetId, flatten: true });
  await chrome.send("Page.enable", {}, page);
  await chrome.send("Runtime.enable", {}, page);
  await chrome.send("Emulation.setFocusEmulationEnabled", { enabled: true }, page);
  // Exactly the Chrome Web Store screenshot size, so --shots output can be uploaded as is.
  await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, page);

  const $ = (expr) => chrome.evaluate(page, expr);
  const tabId = () => chrome.evaluate(sw, `chrome.tabs.query({}).then((t) =>
    (t.find((x) => x.url?.startsWith("http://127.0.0.1:${web.port}/")) ?? t[0]).id)`);
  const badge = async () => {
    const t = await tabId();
    return chrome.evaluate(sw, `Promise.all([chrome.action.getBadgeText({ tabId: ${t} }), chrome.action.getTitle({ tabId: ${t} }),
      chrome.action.getBadgeTextColor({ tabId: ${t} })]).then(([text, title, color]) => ({ text, title, color }))`);
  };
  const sameColor = (a, b) => Array.isArray(a) && a.every((v, i) => v === b[i]);
  const navigate = async (target) => {
    await chrome.send("Page.navigate", { url: target }, page);
    await waitFor(() => $("document.readyState === 'complete'"), 5000);
  };
  const shot = async (name, session = page) => {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    const { data } = await chrome.send("Page.captureScreenshot", { format: "png" }, session);
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
  };
  // The top frame's HUD (or a frame's, by document URL): the panel's HTML and the hold button, through the
  // closed shadow root (DevTools can pierce it; the page cannot).
  const topUrl = () => $("location.href");
  const hud = async (docUrl) => {
    const url = docUrl ?? (await topUrl());
    const entry = (await chrome.hudRoots(page)).find((r) => r.docUrl === url);
    if (!entry) return null;
    const panelId = (await chrome.send("DOM.querySelector", { nodeId: entry.rootId, selector: ".hud" }, page)).nodeId;
    const holdId = (await chrome.send("DOM.querySelector", { nodeId: entry.rootId, selector: ".hold" }, page)).nodeId;
    const html = panelId ? (await chrome.send("DOM.getOuterHTML", { nodeId: panelId }, page)).outerHTML : "";
    return { html, open: /class="hud open/.test(html), holdId };
  };
  const holdOverride = async (ms) => {
    const h = await hud();
    if (!h?.holdId) return false;
    const { model } = await chrome.send("DOM.getBoxModel", { nodeId: h.holdId }, page);
    const [x1, y1, , , x3, y3] = model.border;
    const at = { x: (x1 + x3) / 2, y: (y1 + y3) / 2, button: "left", clickCount: 1 };
    await chrome.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, page);
    await sleep(ms);
    await chrome.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, page);
    return true;
  };
  const click = async (selector) => {
    const r = await $(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await chrome.send("Input.dispatchMouseEvent", { type, x: r.x, y: r.y, button: "left", clickCount: 1 }, page);
    }
  };
  const key = async (modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) {
      await chrome.send("Input.dispatchKeyEvent", {
        type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: type === "keyDown" ? "\r" : undefined, modifiers,
      }, page);
    }
  };

  // -- inbound: the full page --
  await navigate(url());
  const allLocked = await waitFor(() => $(`["phish", "inject", "late"].every((id) => document.getElementById(id)?.inert)`), 15000);
  check("FSE_INBOUND block is inert (phishing)", await $("document.getElementById('phish').inert"));
  check("PREFLIGHT_INJECTION block is inert", await $("document.getElementById('inject').inert"));
  check("block added later is found by MutationObserver and locked", await $("document.getElementById('late')?.inert === true"));
  // inert is inherited by descendants but el.inert only reflects the element's own attribute: count every [inert].
  const inertIds = await $("[...document.querySelectorAll('[inert]')].map((e) => e.id || e.localName).sort().join(',')");
  check("exactly the three quarantined blocks are inert (no wrapper, no STABIEL/GEACTIVEERD)", inertIds === "inject,late,phish", inertIds);
  check("STABIEL and GEACTIVEERD blocks untouched", await $("['benign', 'calm'].every((id) => !document.getElementById(id).closest('[inert]'))"));
  const veiled = await $(`["phish", "inject", "late"].map((id) => { const r = document.getElementById(id).getBoundingClientRect();
    return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.localName.startsWith("x-"); })`);
  check("every quarantined block is under a veil (not only the one the panel shows)", veiled.every(Boolean), veiled);
  check("HUD host mounted on <html>", await $("[...document.documentElement.children].some((e) => /^x-[a-z0-9]{8}$/.test(e.localName))"));
  check("page world cannot see TrustLayerHUD or RTTBridge", await $("typeof TrustLayerHUD === 'undefined' && typeof RTTBridge === 'undefined'"));
  check("closed shadow root (page sees no shadowRoot)", await $("[...document.documentElement.children].filter((e) => e.localName.startsWith('x-')).every((e) => e.shadowRoot === null)"));
  await click("#phish-link");
  await sleep(200);
  check("link inside quarantined block cannot be clicked", await $("location.hash !== '#clicked'"));
  let b = await badge();
  check("badge: red dot for QUARANTAINE", b.text === "●" && sameColor(b.color, RGB.red) && b.title.includes("QUARANTAINE"), b);
  check("no CORS/LNA preflight reached the engine", preflights() === 0, engine.log.filter((l) => l.includes("OPTIONS")));
  check("engine received the page's blocks", posts() >= 5, posts());
  if (SHOTS) await sleep(900);
  await shot("e2e_inbound");
  if (!allLocked) console.log("      (inbound lock timed out after 15 s)");

  // -- de-duplication: reload costs no engine calls (service-worker cache) --
  const before = posts();
  await navigate(url());
  await waitFor(() => $(`["phish", "inject", "late"].every((id) => document.getElementById(id)?.inert)`), 15000);
  check("reload: same texts, zero new engine calls", posts() === before, { before, after: posts() });

  // -- outbound --
  await click("#submit");
  check("control: form submits while unlocked", (await $("window.__submitted")) === 1);
  await $("document.querySelector('#reply textarea').focus()");
  const beforeOut = posts();
  await chrome.send("Input.insertText", { text: OUT_TEXT }, page);
  await waitFor(async () => posts() > beforeOut, 5000);
  await sleep(400);
  await click("#submit");
  check("FSE_OUTBOUND: submit button blocked", (await $("window.__submitted")) === 1, await $("window.__submitted"));
  await $("document.querySelector('#reply textarea').focus()");
  await key(2); // Ctrl+Enter
  check("FSE_OUTBOUND: Ctrl+Enter in textarea swallowed before page handlers", (await $("window.__enterSeen")) === 0);
  await key(0); // plain Enter = newline
  check("plain Enter in textarea still makes a newline", (await $("window.__enterSeen")) === 1);
  await $("document.getElementById('chat').focus()");
  await chrome.send("Input.insertText", { text: "oké" }, page);
  await key(0);
  check("FSE_OUTBOUND: Enter in chat editor blocked", (await $("window.__chatSent")) === 0);
  await click("#chat-send");
  check("FSE_OUTBOUND: 'Verstuur' role=button blocked", (await $("window.__chatSent")) === 0);
  let h = await hud();
  check("FSE_OUTBOUND panel offers 'toch verzenden'", h?.open && /TOCH TE VERZENDEN/.test(h.html) && /3 s vasthouden/.test(h.html), h?.html.slice(0, 120));
  if (SHOTS) await sleep(900);
  await shot("e2e_outbound");

  // -- outbound: "send anyway" --
  await holdOverride(1600); // the inbound hold time is not enough to send anyway
  await click("#submit");
  check("send anyway: 1.6 s is not enough (3 s hold)", (await $("window.__submitted")) === 1);
  await holdOverride(3300);
  await click("#submit");
  check("send anyway: 3 s hold unlocks, the form submits", (await $("window.__submitted")) === 2, await $("window.__submitted"));
  await $("document.querySelector('#reply textarea').focus()");
  await chrome.send("Input.insertText", { text: " " }, page); // same text after normalisation: must not lock again
  await sleep(1500);
  await click("#submit");
  check("send anyway: the same text does not lock again", (await $("window.__submitted")) === 3, await $("window.__submitted"));
  h = await hud();
  check("after send anyway the waiting inbound quarantine is shown again", h?.open && /TOCH TE TONEN/.test(h.html));

  // -- badge colours --
  await navigate(url("?only=benign"));
  b = await waitFor(async () => { const v = await badge(); return v.text ? v : null; }, 8000);
  check("badge: green dot for STABIEL", b?.text === "●" && sameColor(b.color, RGB.green) && b.title.includes("STABIEL"), b);
  check("STABIEL page: DOM untouched (no HUD host)", await $("![...document.documentElement.children].some((e) => e.localName.startsWith('x-'))"));
  await navigate(url("?only=calm"));
  b = await waitFor(async () => { const v = await badge(); return v.text ? v : null; }, 8000);
  check("badge: amber dot for GEACTIVEERD", b?.text === "●" && sameColor(b.color, RGB.amber) && b.title.includes("GEACTIVEERD"), b);

  // -- failure modes: grey badge, page untouched --
  const failure = async (name, config, titlePart, timeout) => {
    await chrome.evaluate(sw, `chrome.storage.local.set(${JSON.stringify(config)})`);
    await navigate(url("?only=fresh"));
    const v = await waitFor(async () => { const x = await badge(); return x.text ? x : null; }, timeout);
    check(`${name}: grey badge, title explains`, v?.text === "○" && sameColor(v.color, RGB.grey) && v.title.includes(titlePart), v);
    check(`${name}: page untouched`, await $("!document.getElementById('fresh').inert"));
  };
  await failure("wrong pairing token", { pairingToken: "wrong-token-xyz" }, "koppelcode", 8000);
  const beforeUnpaired = posts();
  await chrome.evaluate(sw, "chrome.storage.local.remove('pairingToken')");
  await failure("not paired", {}, "NIET GEKOPPELD", 8000);
  check("not paired: no request reaches the engine", posts() === beforeUnpaired, { before: beforeUnpaired, after: posts() });
  await chrome.evaluate(sw, `chrome.storage.local.set({ pairingToken: ${JSON.stringify(DEMO_TOKEN)} })`);
  await failure("engine offline", { enginePort: await closedPort() }, "niet bereikbaar", 8000);
  const t0 = Date.now();
  await failure("engine hangs", { enginePort: silent.port }, "antwoordde niet binnen 10 s", 16000);
  check("timeout fires near 10 s", Date.now() - t0 < 14000 && Date.now() - t0 > 9000, `${Date.now() - t0} ms`);

  await chrome.evaluate(sw, `chrome.storage.local.set({ enginePort: ${engine.port} })`);

  // -- iframes: the tab coordinator --
  await navigate(`http://127.0.0.1:${web.port}/frames.html`);
  const mailDoc = "document.getElementById('mail').contentDocument";
  const editorDoc = "document.getElementById('editor').contentDocument";
  const spoofLocked = await waitFor(() => $(`${mailDoc}?.getElementById('spoof')?.inert === true`), 10000);
  check("iframe: typosquatted mail (admin@nnicrosoft.com) quarantined inside the frame", !!spoofLocked);
  const mailUrl = `http://127.0.0.1:${web.port}/frame_mail.html`;
  h = await waitFor(async () => { const x = await hud(); return x?.open ? x : null; }, 5000);
  check("iframe: the panel appears in the TOP frame", !!h);
  check("iframe: panel names the source and the spoofing", /INGESLOTEN FRAME/.test(h?.html) && /typosquatting/.test(h?.html)
    && /VISUAL_SPOOFING/.test(h?.html), h?.html.slice(0, 200));
  const frameHud = await hud(mailUrl);
  check("iframe: the frame veils its element but shows no panel of its own", !!frameHud && !frameHud.open);
  b = await badge();
  check("iframe: subframe verdict reaches the tab badge (red)", b.text === "●" && sameColor(b.color, RGB.red), b);
  if (SHOTS) await sleep(900); // let the panel slide in and the veil fade in
  await shot("e2e_iframe_inbound");
  await holdOverride(1800);
  const released = await waitFor(() => $(`${mailDoc}.getElementById('spoof').inert === false`), 3000);
  check("iframe: 'show anyway' in the top frame releases the element in the iframe", !!released);

  // Outbound: editor in a srcdoc iframe, send button in the top frame.
  await $(`${editorDoc}.getElementById('t').focus()`);
  await chrome.send("Input.insertText", { text: OUT_TEXT }, page);
  // (Same text as on page.html: the service worker answers from its cache, so no new engine call is expected.)
  h = await waitFor(async () => { const x = await hud(); return x?.open && /VERZENDING VERGRENDELD/.test(x.html) ? x : null; }, 5000);
  check("srcdoc iframe: the editor is scanned and its lock panel appears in the top frame (match_origin_as_fallback)", !!h);
  await click("#top-send");
  check("srcdoc iframe: a lock from the editor blocks the send button in the top frame", (await $("window.__topSent")) === 0);
  if (SHOTS) await sleep(900); // let the panel slide in and the veil fade in
  await shot("e2e_iframe_outbound");
  await holdOverride(3300);
  await click("#top-send");
  check("srcdoc iframe: 'send anyway' in the top frame unlocks the whole tab", (await $("window.__topSent")) === 1);

  // -- options page: pair, test, wrong code --
  const { targetId: optTarget } = await chrome.send("Target.createTarget", { url: optionsUrl });
  const { sessionId: opt } = await chrome.send("Target.attachToTarget", { targetId: optTarget, flatten: true });
  await chrome.send("Runtime.enable", {}, opt);
  await chrome.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, opt);
  const o = (expr) => chrome.evaluate(opt, expr);
  const status = () => o("document.getElementById('status-title')?.textContent");
  const pair = async (token) => {
    await o(`document.getElementById('token').value = ${JSON.stringify(token)}; document.getElementById('save').click()`);
    return waitFor(async () => { const t = await status(); return t && !t.startsWith("TEST") ? t : null; }, 8000);
  };
  check("options page: already paired shows GEKOPPELD", (await waitFor(async () => (await status()) === "GEKOPPELD" || null, 8000)) === true, await status());
  check("options page: wrong code -> KOPPELCODE ONJUIST", (await pair("verkeerde-code-123")) === "KOPPELCODE ONJUIST", await status());
  check("options page: pasted code with spaces is trimmed -> GEKOPPELD", (await pair(`  ${DEMO_TOKEN}\n`)) === "GEKOPPELD", await status());
  check("options page: stored the trimmed code", (await chrome.evaluate(sw, "chrome.storage.local.get('pairingToken').then((v) => v.pairingToken)")) === DEMO_TOKEN);
  await shot("e2e_options", opt);
  await chrome.send("Target.closeTarget", { targetId: optTarget });

  check("no uncaught errors in worker or page", errors.length === 0, errors);
} catch (err) {
  check("e2e run", false, err.stack ?? String(err));
} finally {
  chrome?.proc.kill();
  for (const fn of cleanup) fn();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
  console.log(`RESULT ${failed ? "FAILED" : "OK"}: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
