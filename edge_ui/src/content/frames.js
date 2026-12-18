/*
 * R.T.T. TrustLayer: frame coordinator (shared by inbound_sensor.js and outbound_sensor.js)
 *
 * With all_frames the content scripts run in every frame of a tab, each with its own HUD. Two things must still
 * behave as ONE tab:
 *   - the outbound send lock: an editor often lives in an iframe (TinyMCE, webmail) while the send button sits in
 *     the top frame, so a lock raised in one frame must hold in all of them;
 *   - the HUD panel: a small iframe has no room for a 372 px panel and its override button. The panel therefore
 *     appears in the TOP frame; veils stay in the frame that owns the element (positions are frame-local).
 *
 *   frame ──runtime.sendMessage({type:"rtt:to-top" | "rtt:to-frame" | "rtt:broadcast", payload})──▶ service worker
 *   service worker ──tabs.sendMessage({type:"rtt:relay", payload, fromFrame}, {frameId?})──▶ frame(s)
 *
 * The service worker is a pure relay with a whitelist of kinds; it keeps no lock state. The top frame is the
 * authority. If the top frame runs no content script (a page where extensions cannot run, the PDF viewer, ...),
 * toTop() answers { ok: false } and each frame falls back to working on its own, as before.
 *
 *   RTTFrames.isTop                          true in the top frame
 *   RTTFrames.toTop(payload)                 -> Promise<reply | { ok: false, error }>
 *   RTTFrames.toFrame(frameId, payload)      top frame only
 *   RTTFrames.broadcast(payload)             every frame of the tab, the sender included: handlers must be idempotent
 *   RTTFrames.on(kind, (payload, fromFrame) => reply | Promise<reply>)
 *
 * Content scripts share one isolated world per extension, so RTTFrames is invisible to the page's own JavaScript,
 * and the page cannot send these messages: chrome.runtime is not reachable from the main world.
 */
(() => {
  "use strict";

  if (globalThis.RTTFrames || !globalThis.RTTBridge) return;

  // A cross-origin parent still exposes window.top as a WindowProxy, so this comparison is always allowed.
  const isTop = window === window.top;
  const handlers = new Map(); // kind -> handler

  async function send(type, extra) {
    if (!RTTBridge.alive()) return { ok: false, error: "CONTEXT_INVALIDATED" };
    try {
      const reply = await chrome.runtime.sendMessage({ type, ...extra });
      return reply && typeof reply.ok === "boolean" ? reply : { ok: false, error: "NO_RESPONSE" };
    } catch {
      return { ok: false, error: "NO_RESPONSE" };
    }
  }

  const toTop = (payload) => send("rtt:to-top", { payload });
  const toFrame = (frameId, payload) => send("rtt:to-frame", { frameId, payload });
  const broadcast = (payload) => send("rtt:broadcast", { payload });

  function on(kind, handler) {
    if (handlers.has(kind)) throw new Error(`RTTFrames: handler voor ${kind} bestaat al`);
    handlers.set(kind, handler);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // Only relays from our own service worker (tabs.sendMessage from it has no sender.tab).
    if (sender.id !== chrome.runtime.id || sender.tab || message?.type !== "rtt:relay") return false;
    const handler = handlers.get(message.payload?.kind);
    if (!handler) return false;
    let reply;
    try {
      reply = handler(message.payload, message.fromFrame);
    } catch (err) {
      console.error("[TrustLayer] frame-handler", err?.name);
      sendResponse({ ok: false, error: "HANDLER" });
      return false;
    }
    if (reply && typeof reply.then === "function") {
      reply.then((r) => sendResponse(r ?? { ok: true }), () => sendResponse({ ok: false, error: "HANDLER" }));
      return true; // asynchronous answer
    }
    sendResponse(reply ?? { ok: true });
    return false;
  });

  globalThis.RTTFrames = Object.freeze({ isTop, toTop, toFrame, broadcast, on });
})();
