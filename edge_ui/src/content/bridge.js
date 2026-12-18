/*
 * R.T.T. TrustLayer: content-side bridge (shared by inbound_sensor.js and outbound_sensor.js)
 *
 * One job: get an engine verdict for a piece of text, as cheaply as possible.
 *
 *   RTTBridge.analyze("IN" | "OUT", text)  ->  Promise<{ ok: true, result, hash } | { ok: false, error, hash }>
 *
 * - Hashes the text locally and keeps the verdict per hash, so the same string is never sent twice from this page
 *   (a single-page app that re-renders the same e-mail ten times costs one engine call).
 * - Concurrent requests for the same text share one in-flight promise.
 * - Failures are not cached: the next mutation or keystroke may try again.
 * - Talks only to our own service worker (chrome.runtime.sendMessage); never to the network.
 *
 * Content scripts share one isolated world per extension, so RTTBridge is visible to the sensors but not to the
 * page's own JavaScript.
 */
(() => {
  "use strict";

  if (globalThis.RTTBridge) return;

  const MAX_TEXT_CHARS = 20_000; // engine/server.py MAX_TEXT_CHARS; longer texts are analysed by their first part
  const CACHE_MAX = 500; // verdicts remembered per page (only hashes and verdicts, never the text)

  // hash -> Promise<verdict>; Map order doubles as LRU order.
  const verdicts = new Map();

  /** True while the extension is alive; false after it was reloaded/updated/removed ("context invalidated"). */
  const alive = () => Boolean(globalThis.chrome?.runtime?.id);

  /** Collapse runs of whitespace so layout differences do not produce different hashes. */
  const normalizeText = (s) => String(s).replace(/\s+/g, " ").trim();

  async function analyze(flow, text) {
    const clipped = text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text;
    const hash = await hashText(`${flow}\u0000${clipped}`);

    let pending = verdicts.get(hash);
    if (pending) {
      verdicts.delete(hash);
      verdicts.set(hash, pending);
    } else {
      pending = send(flow, clipped).then((verdict) => {
        if (!verdict.ok) verdicts.delete(hash);
        return verdict;
      });
      verdicts.set(hash, pending);
      while (verdicts.size > CACHE_MAX) verdicts.delete(verdicts.keys().next().value);
    }
    return { ...(await pending), hash };
  }

  async function send(flow, text) {
    if (!alive()) return { ok: false, error: "CONTEXT_INVALIDATED" };
    try {
      const reply = await chrome.runtime.sendMessage({ type: "rtt:analyze", flow, text });
      return reply && typeof reply.ok === "boolean" ? reply : { ok: false, error: "NO_RESPONSE" };
    } catch {
      // Thrown when the worker could not be reached, or when the extension was reloaded under this page.
      return { ok: false, error: alive() ? "NO_RESPONSE" : "CONTEXT_INVALIDATED" };
    }
  }

  /**
   * SHA-256 where the page is a secure context (https, localhost, file). crypto.subtle does not exist on plain-http
   * pages, so there we fall back to cyrb53 run with two seeds (2 x 53 bits). That is fine for de-duplication, but it
   * is not collision-resistant against a page that crafts collisions on purpose. On such a page the worst case is
   * that one text reuses another text's verdict.
   */
  async function hashText(s) {
    if (globalThis.crypto?.subtle) {
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
      return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    }
    return `c53-${cyrb53(s, 0x9e3779b9).toString(16)}-${cyrb53(s, 0x85ebca6b).toString(16)}`;
  }

  // cyrb53 by bryc (public domain): a fast, well-distributed 53-bit string hash.
  function cyrb53(str, seed) {
    let h1 = 0xdeadbeef ^ seed;
    let h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
    h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
    h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }

  globalThis.RTTBridge = Object.freeze({ analyze, alive, normalizeText, MAX_TEXT_CHARS });
})();
