/*
 * R.T.T. TrustLayer: service worker (the secure bridge)
 *
 * The ONLY component that talks to the local EFC engine. Content scripts never fetch the engine themselves:
 *
 *   content script ──runtime.sendMessage──▶ service worker ──fetch──▶ http://127.0.0.1:<port>/v1/analyze
 *                  ◀──── { ok, result } ───                ◀── EFCResult JSON (rtt.efc.result/v1)
 *   options page   ──{type:"rtt:health"}──▶ service worker ──fetch──▶ http://127.0.0.1:<port>/v1/health
 *
 * Second job: the relay between the frames of one tab (see src/content/frames.js). It forwards whitelisted
 * messages to the top frame, to one frame, or to all frames, and keeps no state of its own.
 *
 * Why route through here?
 *   - A content script runs under the host page's rules: the page's CSP (connect-src) and CORS apply to its fetches.
 *     The service worker runs under the extension's own origin, and `host_permissions: http://127.0.0.1/*` lets
 *     it reach the engine without CORS. Verified on Chrome 157: one POST, no OPTIONS preflight, and Chrome sends
 *     `Origin: chrome-extension://<id>`, which the engine requires.
 *   - The pairing token lives only here, never in a page-reachable context.
 *   - One place to queue, de-duplicate, time out, and paint the toolbar badge.
 *
 * Manifest CSP: `connect-src http://127.0.0.1:*`. Even a bug in this file cannot send text to the internet.
 *
 * Failure policy: if the engine is offline, slow, busy or rejects the pairing token, the reply is
 * { ok: false, error } and the content scripts do NOTHING to the page. The extension never blurs on a guess;
 * only engine verdicts count. The badge turns grey so the user knows protection is not active.
 * (The engine itself fails closed: a broken sensor comes back as FSE_QUARANTAINE with trigger SENSOR_FAULT,
 * and that IS acted on.)
 *
 * Configuration (chrome.storage.local, written by the options page src/options/options.html):
 *   enginePort    default 52817, the engine's DEFAULT_PORT (`python -m engine.server`)
 *   pairingToken  no default: without it every call answers UNPAIRED without touching the network, and the badge
 *                 says "NIET GEKOPPELD". The engine keeps its token in a 0600 file, so pairing survives restarts.
 * The options page opens on install and when the toolbar icon is clicked.
 */
"use strict";

// ---------- configuration ----------

const ENGINE_HOST = "127.0.0.1"; // never "localhost": that can resolve to ::1 or be remapped in /etc/hosts
const DEFAULT_PORT = 52817; // engine/server.py DEFAULT_PORT
const ANALYZE_PATH = "/v1/analyze";
const TOKEN_HEADER = "X-RTT-Token";
const HEALTH_PATH = "/v1/health";
const HEALTH_SCHEMA = "rtt.efc.health/v1";

const REQUEST_TIMEOUT_MS = 10_000; // hard cap per engine call; start the engine with --llm-timeout 8 to stay below it
const QUEUE_WAIT_MAX_MS = 30_000; // a request that waited this long in line is stale: answer BUSY, the page retries later
const MAX_QUEUE = 16; // the engine analyses one text at a time; more than this in line means we are overloaded
const MAX_TEXT_CHARS = 20_000; // engine/server.py MAX_TEXT_CHARS
const CACHE_MAX = 256; // results kept in memory, keyed by SHA-256(flow + text); lost when the worker sleeps

const RESULT_SCHEMA = "rtt.efc.result/v1";
const FLOWS = new Set(["IN", "OUT"]);

// Verdict levels for the badge. Higher wins within one page.
const LEVEL = Object.freeze({ NONE: -1, STABIEL: 0, GEACTIVEERD: 1, QUARANTAINE: 2 });
const LEVEL_OF_STATUS = Object.freeze({
  STABIEL: LEVEL.STABIEL,
  GEACTIVEERD: LEVEL.GEACTIVEERD,
  FSE_QUARANTAINE: LEVEL.QUARANTAINE,
  PROMPT_INJECTION_QUARANTAINE: LEVEL.QUARANTAINE,
});

// Badge: a coloured dot on a dark pill reads the same on light and dark toolbars.
// Colour is never the only signal: the tooltip (action title) names the state in words.
const BADGE_PILL = "#14181b";
const BADGE = Object.freeze({
  [LEVEL.STABIEL]: { text: "●", color: "#a6f23a", title: "STABIEL: geen manipulatieve druk gemeten" },
  [LEVEL.GEACTIVEERD]: { text: "●", color: "#ffc233", title: "GEACTIVEERD: verhoogde emotionele lading, onder de FSE-drempels" },
  [LEVEL.QUARANTAINE]: { text: "●", color: "#ff3a52", title: "QUARANTAINE: inhoud op deze pagina is afgeschermd of vergrendeld" },
  error: { text: "○", color: "#93a39c" },
});
const ERROR_TITLE = Object.freeze({
  OFFLINE: "engine niet bereikbaar op 127.0.0.1; is `python -m engine.server` gestart?",
  TIMEOUT: `engine antwoordde niet binnen ${REQUEST_TIMEOUT_MS / 1000} s`,
  UNPAIRED: "NIET GEKOPPELD: klik op het icoon en plak de koppelcode van de engine",
  UNAUTHORIZED: "engine weigerde de koppelcode (403); koppel opnieuw via het icoon (of controleer --extension-id)",
  BUSY: "engine bezet; analyse later opnieuw",
  ENGINE_ERROR: "interne fout in de engine (500)",
  BAD_RESPONSE: "onverwacht antwoord van de engine",
  BAD_REQUEST: "engine weigerde het verzoek",
  BAD_CONFIG: "ongeldige poort of koppelcode; corrigeer ze via het icoon",
});

// ---------- message entry point ----------

// MV3 rule: register listeners synchronously at the top level, so a sleeping worker wakes up for them.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Only our own content scripts and pages. (onMessage never receives other extensions' messages unless
  // externally_connectable is set, which this manifest does not do; the check documents the assumption.)
  if (sender.id !== chrome.runtime.id) return false;
  switch (message?.type) {
    case "rtt:analyze":
      return onAnalyze(message, sender, sendResponse);
    case "rtt:health":
      // Only from our own extension pages (the options page), never from a content script.
      if (sender.tab && !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`)) return false;
      checkHealth().then(sendResponse, () => sendResponse({ ok: false, error: "BAD_RESPONSE" }));
      return true;
    case "rtt:to-top":
    case "rtt:to-frame":
    case "rtt:broadcast":
      return onRelay(message, sender, sendResponse);
    default:
      return false;
  }
});

function onAnalyze(message, sender, sendResponse) {
  const problem = validateMessage(message);
  if (problem) {
    sendResponse({ ok: false, error: "BAD_REQUEST", detail: problem });
    return false;
  }

  analyze(message.flow, message.text)
    .then((verdict) => {
      noteForBadge(sender, verdict);
      sendResponse(verdict);
    })
    .catch((err) => {
      console.error("[TrustLayer] interne fout", err?.name);
      sendResponse({ ok: false, error: "BAD_RESPONSE" });
    });
  return true; // keep the channel open: the answer is asynchronous
}

function validateMessage(m) {
  if (!FLOWS.has(m.flow)) return "flow moet IN of OUT zijn";
  if (typeof m.text !== "string" || !m.text.trim()) return "text moet een niet-lege string zijn";
  if (m.text.length > MAX_TEXT_CHARS) return `text is langer dan ${MAX_TEXT_CHARS} tekens`;
  return null;
}

// ---------- cache + in-flight de-duplication ----------

// key -> Promise<verdict>. The same text from two tabs (or twice from one) costs one engine call.
const results = new Map();

async function analyze(flow, text) {
  const key = await sha256Hex(`${flow}\u0000${text}`);
  const hit = results.get(key);
  if (hit) {
    results.delete(key); // re-insert: Map order doubles as LRU order
    results.set(key, hit);
    return hit;
  }
  const pending = enqueue(flow, text).then((verdict) => {
    if (!verdict.ok) results.delete(key); // never cache failures: the next attempt may succeed
    return verdict;
  });
  results.set(key, pending);
  while (results.size > CACHE_MAX) results.delete(results.keys().next().value);
  return pending;
}

async function sha256Hex(s) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- queue: one engine call at a time, outbound first ----------

// The engine holds one analysis slot (it answers 503 after 5 s in its own queue). Serialising here keeps
// us from tripping that, and lets the user's own typing (OUT) jump ahead of background page scanning (IN).
const lanes = { OUT: [], IN: [] };
let pumping = false;

function enqueue(flow, text) {
  if (lanes.OUT.length + lanes.IN.length >= MAX_QUEUE) return Promise.resolve({ ok: false, error: "BUSY" });
  return new Promise((resolve) => {
    lanes[flow].push({ flow, text, resolve, queuedAt: Date.now() });
    pump();
  });
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    for (let job; (job = lanes.OUT.shift() ?? lanes.IN.shift()); ) {
      if (Date.now() - job.queuedAt > QUEUE_WAIT_MAX_MS) {
        job.resolve({ ok: false, error: "BUSY" });
        continue;
      }
      job.resolve(await callEngine(job.flow, job.text));
    }
  } finally {
    pumping = false;
  }
}

// ---------- the engine call ----------

/** -> { base, token } | { error: "UNPAIRED" | "BAD_CONFIG" } */
async function readConfig() {
  const { enginePort, pairingToken } = await chrome.storage.local.get({ enginePort: DEFAULT_PORT, pairingToken: null });
  if (pairingToken === null || pairingToken === "") return { error: "UNPAIRED" };
  const port = Number(enginePort);
  // Header-safe printable ASCII only: a CR/LF in a token must never reach a header.
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[\x21-\x7e]{8,512}$/.test(String(pairingToken))) {
    return { error: "BAD_CONFIG" };
  }
  return { base: `http://${ENGINE_HOST}:${port}`, token: String(pairingToken) };
}

/** One POST to the engine. -> { response } | { ok: false, error } */
async function post(config, path, body) {
  try {
    const response = await fetch(`${config.base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", [TOKEN_HEADER]: config.token },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), // the clock starts here, not while queued
      cache: "no-store",
      credentials: "omit",
      redirect: "error", // the engine never redirects; a redirect means something else is listening
      referrerPolicy: "no-referrer",
    });
    return { response };
  } catch (err) {
    // TimeoutError from AbortSignal.timeout; TypeError for refused connections, CSP blocks, resets.
    return { ok: false, error: err?.name === "TimeoutError" ? "TIMEOUT" : "OFFLINE" };
  }
}

function statusError(status) {
  switch (status) {
    case 403:
      return { ok: false, error: "UNAUTHORIZED" }; // the engine says nothing more on purpose
    case 503:
      return { ok: false, error: "BUSY" };
    case 500:
      return { ok: false, error: "ENGINE_ERROR" };
    default:
      return { ok: false, error: "BAD_REQUEST", detail: `HTTP ${status}` };
  }
}

/** Pairing test for the options page: same gate as an analysis, but no model call. */
async function checkHealth() {
  const config = await readConfig();
  if (config.error) return { ok: false, error: config.error };
  const sent = await post(config, HEALTH_PATH, "{}");
  if (!sent.response) return sent;
  if (sent.response.status !== 200) return statusError(sent.response.status);
  let body;
  try {
    body = await sent.response.json();
  } catch {
    return { ok: false, error: "BAD_RESPONSE" };
  }
  if (body?.schema !== HEALTH_SCHEMA || body.ok !== true) return { ok: false, error: "BAD_RESPONSE" };
  return { ok: true, sensor: typeof body.sensor === "string" ? body.sensor.slice(0, 32) : "?" };
}

async function callEngine(flow, text) {
  const config = await readConfig();
  if (config.error) return { ok: false, error: config.error }; // UNPAIRED: no network traffic at all

  const sent = await post(config, ANALYZE_PATH, JSON.stringify({ text, flow })); // exactly the two keys the engine accepts
  if (!sent.response) return sent;
  const response = sent.response;

  switch (response.status) {
    case 200:
      break;
    default:
      return statusError(response.status);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    return { ok: false, error: "BAD_RESPONSE" };
  }
  // Trust, but verify the contract: anything else listening on this port must not steer the UI.
  if (result?.schema !== RESULT_SCHEMA || !Object.hasOwn(LEVEL_OF_STATUS, result.status) || result.flow_direction !== flow) {
    return { ok: false, error: "BAD_RESPONSE" };
  }
  return { ok: true, result };
}

// ---------- relay between the frames of one tab (src/content/frames.js) ----------

// Kinds the content scripts may send each other. Anything else is dropped here.
const RELAY_KINDS = new Set(["lock", "unlock", "lock-get", "lock-nudge", "quarantine", "quarantine-gone", "release"]);
const MAX_RELAY_CHARS = 64_000; // an engine result is a few KB; this is generous

function onRelay(message, sender, sendResponse) {
  const tabId = sender.tab?.id;
  const payload = message.payload;
  if (tabId === undefined || tabId < 0 || !Number.isInteger(sender.frameId) || !payload || typeof payload !== "object"
      || !RELAY_KINDS.has(payload.kind) || JSON.stringify(payload).length > MAX_RELAY_CHARS) {
    sendResponse({ ok: false, error: "BAD_REQUEST" });
    return false;
  }
  let options;
  if (message.type === "rtt:to-top") {
    options = { frameId: 0 };
  } else if (message.type === "rtt:to-frame") {
    // Only the top frame (the coordinator) addresses single frames.
    if (sender.frameId !== 0 || !Number.isInteger(message.frameId) || message.frameId <= 0) {
      sendResponse({ ok: false, error: "BAD_REQUEST" });
      return false;
    }
    options = { frameId: message.frameId };
  } else {
    options = {}; // broadcast: every frame of the tab, the sender included
  }
  chrome.tabs.sendMessage(tabId, { type: "rtt:relay", payload, fromFrame: sender.frameId }, options)
    .then((reply) => sendResponse(reply && typeof reply.ok === "boolean" ? reply : { ok: true }))
    // No content script there (a page extensions may not touch, the PDF viewer, a frame that just navigated).
    .catch(() => sendResponse({ ok: false, error: "NO_TARGET" }));
  return true;
}

// ---------- options page ----------

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === chrome.runtime.OnInstalledReason.INSTALL) chrome.runtime.openOptionsPage().catch(() => {});
});
// No popup is defined, so a click on the toolbar icon lands here.
chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage().catch(() => {});
});

// ---------- toolbar badge ----------

// Per tab we keep the WORST verdict seen on the current document, plus the last transport error.
// Stored in chrome.storage.session (memory-only, survives the worker sleeping, invisible to content scripts).
// Updates are chained so two answers arriving together cannot overwrite each other.
let badgeChain = Promise.resolve();

function noteForBadge(sender, verdict) {
  const tabId = sender.tab?.id;
  if (tabId === undefined || tabId < 0) return;
  // The badge belongs to the top-level document. Subframes have documentIds of their own; they merge into the
  // tab's current state and never reset it.
  const documentId = sender.frameId === 0 ? sender.documentId ?? sender.url ?? "" : null;
  const level = verdict.ok ? LEVEL_OF_STATUS[verdict.result.status] : null;
  badgeChain = badgeChain
    .then(() => updateBadge(tabId, documentId, level, verdict.ok ? null : verdict.error))
    .catch(() => {}); // the tab may have closed in the meantime
}

async function updateBadge(tabId, documentId, level, error) {
  const key = `badge:${tabId}`;
  let state = (await chrome.storage.session.get(key))[key];
  // A different top-level document in the same tab (navigation) starts from a clean slate.
  if (!state) state = { documentId, level: LEVEL.NONE, error: null };
  else if (documentId !== null && state.documentId !== documentId) {
    // state.documentId === null: only subframes reported so far; adopt the top document without losing their verdicts.
    state = state.documentId === null ? { ...state, documentId } : { documentId, level: LEVEL.NONE, error: null };
  }
  if (level !== null) {
    state.level = Math.max(state.level, level);
    state.error = null; // the engine answered, so whatever went wrong before is over
  } else {
    state.error = error;
  }
  await chrome.storage.session.set({ [key]: state });
  await paintBadge(tabId, state);
}

async function paintBadge(tabId, { level, error }) {
  // Quarantine outranks everything; a transport error outranks "all calm", because calm is then unverified.
  let look;
  let title;
  if (level === LEVEL.QUARANTAINE || (!error && level !== LEVEL.NONE)) {
    look = BADGE[level];
    title = look.title;
  } else if (error) {
    look = BADGE.error;
    title = `NIET ACTIEF: ${ERROR_TITLE[error] ?? error}`;
  } else {
    await chrome.action.setBadgeText({ tabId, text: "" });
    await chrome.action.setTitle({ tabId, title: "R.T.T. TrustLayer" });
    return;
  }
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: look.text }),
    chrome.action.setBadgeTextColor({ tabId, color: look.color }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_PILL }),
    chrome.action.setTitle({ tabId, title: `R.T.T. TrustLayer | ${title}` }),
  ]);
}

// A new page load in the tab: clear the badge (the documentId check above handles the stragglers).
// changeInfo.status is available without the "tabs" permission.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading") return;
  badgeChain = badgeChain
    .then(async () => {
      await chrome.storage.session.remove(`badge:${tabId}`);
      await chrome.action.setBadgeText({ tabId, text: "" });
      await chrome.action.setTitle({ tabId, title: "R.T.T. TrustLayer" });
    })
    .catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove(`badge:${tabId}`).catch(() => {});
});
