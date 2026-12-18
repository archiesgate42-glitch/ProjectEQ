/*
 * R.T.T. TrustLayer: inbound sensor (the reading scanner)
 *
 * Watches what the page SHOWS the user, sends each text block to the engine (flow IN), and locks down blocks the
 * engine quarantines.
 *
 *   MutationObserver ─▶ dirty nodes ─(500 ms quiet)─▶ requestIdleCallback ─▶ text units ─▶ RTTBridge.analyze("IN")
 *                                                                                              │
 *       STABIEL / GEACTIVEERD ──▶ nothing in the DOM (the service worker paints the toolbar badge)
 *       FSE_INBOUND / PREFLIGHT_INJECTION / LLM_INJECTION ──▶ element.inert = true + TrustLayerHUD veil
 *
 * Design rules
 * - Hands off calm pages. Any DOM change is a fingerprint (a page can detect that TrustLayer runs), so the DOM is
 *   touched only when the engine has quarantined something.
 * - Protect the page's frame rate: mutations are batched (500 ms debounce, at most 2 s for pages that never stop
 *   mutating), the work runs in requestIdleCallback slices, text is read with textContent (no layout), and hidden
 *   tabs wait until they become visible.
 * - The engine decides; this file never guesses. No verdict (engine offline, timeout, ...) means no action.
 * - The user always has the last word: the HUD's hold-to-override releases the element and the same text is not
 *   locked again on this page.
 *
 * What is a "text unit"? The block element (p, li, td, div, ...) that OWNS a text node, judged on its own text only:
 * text inside nested blocks belongs to those blocks. So a page wrapper such as <main> is never judged on the whole
 * page just because a button label sits directly inside it. If the block sits inside a message-like container
 * (article, [role=listitem], blockquote, ...) a few levels up, that whole container is the unit, so a three-paragraph
 * scam e-mail is judged, and veiled, as one message. This is a heuristic: it can never fit every site. Per-site
 * adapters belong in M5.
 *
 * Frames: this file runs in every frame (all_frames). A subframe veils and inerts its own elements, but hands the
 * PANEL to the top frame through RTTFrames ("quarantine"), because a small iframe has no room for it. The top frame
 * queues such remote entries next to its own, and a "show anyway" there is sent back ("release") to the subframe.
 * Without a coordinating top frame, a subframe shows its own panel, as before.
 *
 * TODO(1.x, Shadow DOM): the MutationObserver and the TreeWalkers do not enter shadow roots, open or closed. Text that
 * web components render inside their own shadow DOM is therefore never analysed, also not in frames the coordinator
 * covers. Needed: one observer per open root (found via the elements' shadowRoot as they are added), and
 * chrome.dom.openOrClosedShadowRoot() for closed roots; veils then have to track elements inside those roots.
 */
(() => {
  "use strict";

  if (globalThis.__rttInboundSensor || !globalThis.RTTBridge || !globalThis.TrustLayerHUD || !globalThis.RTTFrames) return;
  globalThis.__rttInboundSensor = true;

  const { STATES } = TrustLayerHUD;

  // ---------- tuning ----------

  const DEBOUNCE_MS = 500; // quiet period after the last mutation
  const MAX_WAIT_MS = 2_000; // ...but never postpone longer than this (tickers, live feeds)
  const IDLE_TIMEOUT_MS = 1_000; // requestIdleCallback deadline on pages that are never idle
  const FORCED_SLICE_MS = 8; // work budget when that deadline forces us to run anyway
  const MIN_TEXT_CHARS = 24; // shorter texts (buttons, menu items, labels) carry too little to judge
  const MIN_WORDS = 4;
  const MAX_UNIT_CHARS = 4_000; // a "block" bigger than this is a page wrapper, not a message
  const MAX_CONTAINER_DEPTH = 6; // how far up a message container may sit above the block

  const BLOCK_TAGS = new Set([
    "P", "LI", "TD", "TH", "DD", "DT", "BLOCKQUOTE", "PRE", "H1", "H2", "H3", "H4", "H5", "H6",
    "ARTICLE", "SECTION", "DIV", "ASIDE", "MAIN", "FIGCAPTION", "CAPTION", "SUMMARY", "DETAILS",
    "DIALOG", "ADDRESS", "FIELDSET", "LABEL",
  ]);
  const MESSAGE_CONTAINER = [
    "article", '[role="article"]', '[role="listitem"]', '[role="document"]', "blockquote", "li",
    "dialog", '[role="dialog"]', '[role="alertdialog"]',
  ].join(",");
  // Never analysed: code and styling, and editable fields (the outbound sensor owns those).
  // (SVG and MathML elements keep lower-case tag names in HTML documents.)
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION", "svg", "math"]);

  // States in which this sensor locks an element. (FSE_OUTBOUND belongs to the outbound sensor.)
  const LOCK_STATES = new Set([STATES.FSE_INBOUND, STATES.PREFLIGHT_INJECTION, STATES.LLM_INJECTION]);

  // ---------- state ----------

  const dirty = new Set(); // nodes added or changed since the last batch
  const walkers = []; // TreeWalkers still in progress (big subtrees are walked across several idle slices)
  const lastText = new WeakMap(); // unit -> text last sent; skips unchanged blocks without hashing
  // Insertion order = queue. Keys: a local Element -> { state, result, hash, inertBefore, key, delegated }, or, in the
  // top frame, "f<frameId>:<key>" -> { state, result, remote: { frameId, key } } for an element in a subframe.
  const quarantined = new Map();
  const byKey = new Map(); // subframe: key sent to the top frame -> local element
  const overridden = new Set(); // hashes the user chose to reveal; never locked again on this page
  let shown = null; // the queue key (element or remote id) the HUD is currently presenting
  let keySeq = 0;
  let debounceTimer = 0;
  let firstDirtyAt = 0;
  let idleHandle = 0;
  let waitingForVisible = false;
  let observer = null;

  const hud = TrustLayerHUD.instance();

  // ---------- 1. observe ----------

  function start() {
    observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "characterData") markDirty(record.target);
        else for (const node of record.addedNodes) markDirty(node);
      }
    });
    // childList + subtree: new blocks; characterData: text edited in place (live counters, streamed chat replies).
    // No "attributes": our own `inert` changes must not feed back into the scanner.
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    markDirty(document.body); // what was already on the page when we arrived
  }

  function markDirty(node) {
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.TEXT_NODE) return;
    dirty.add(node);
    const now = performance.now();
    if (!firstDirtyAt) firstDirtyAt = now;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flush, Math.max(0, Math.min(DEBOUNCE_MS, firstDirtyAt + MAX_WAIT_MS - now)));
  }

  // ---------- 2. debounce -> idle ----------

  function flush() {
    debounceTimer = 0;
    firstDirtyAt = 0;
    if (document.visibilityState === "hidden") {
      waitingForVisible = true; // a background tab costs the engine nothing until the user looks at it
      return;
    }
    requestSlice();
  }

  function requestSlice() {
    if (!idleHandle) idleHandle = requestIdleCallback(slice, { timeout: IDLE_TIMEOUT_MS });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && waitingForVisible) {
      waitingForVisible = false;
      requestSlice();
    }
  });

  // ---------- 3. find text units, within the idle budget ----------

  function slice(deadline) {
    idleHandle = 0;
    sweep();
    const stopAt = performance.now() + (deadline.didTimeout ? FORCED_SLICE_MS : Math.max(1, deadline.timeRemaining() - 1));
    const memo = new Map(); // element -> { unit, whole } | null, for this slice
    const units = new Map(); // unit -> whole (true: judged as one message; false: own text only)

    for (const node of dirty) {
      if (node.nodeType === Node.TEXT_NODE) addUnit(units, memo, node.parentElement);
      else if (node.isConnected) walkers.push(textWalker(node));
    }
    dirty.clear();

    while (walkers.length && performance.now() < stopAt) {
      const walker = walkers[0];
      let text;
      while ((text = walker.nextNode())) {
        addUnit(units, memo, text.parentElement);
        if (performance.now() >= stopAt) break;
      }
      if (!text) walkers.shift(); // finished; otherwise resume this walker in the next slice
    }

    for (const [unit, whole] of units) inspect(unit, whole);
    if (walkers.length || dirty.size) requestSlice();
  }

  function textWalker(root) {
    return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (t) => (t.data.trim().length > 1 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
  }

  function addUnit(units, memo, element) {
    if (!element) return;
    if (!memo.has(element)) memo.set(element, unitFor(element));
    const found = memo.get(element);
    if (found) units.set(found.unit, found.whole);
  }

  function unitFor(start) {
    if (!start.isConnected) return null;
    const block = ownerBlock(start);
    if (!block) return null;

    const container = block.closest(MESSAGE_CONTAINER);
    if (container && container !== document.body && depth(container, block) <= MAX_CONTAINER_DEPTH
        && container.textContent.length <= MAX_UNIT_CHARS) {
      return { unit: container, whole: true };
    }
    return { unit: block, whole: false };
  }

  /** The nearest block that owns this element's text; null for code, styling, editors, or text loose in <body>. */
  function ownerBlock(element) {
    for (let n = element; n && n !== document.body; n = n.parentElement) {
      if (SKIP_TAGS.has(n.tagName) || n.isContentEditable) return null;
      if (BLOCK_TAGS.has(n.tagName)) return n;
    }
    return null;
  }

  /**
   * The text of a unit. whole = true: everything inside (one message). whole = false: only the block's own text,
   * skipping nested blocks. Code, styling and editors are always skipped. Block starts and <br> become spaces, so
   * "zin een.</p><p>Zin twee" does not glue two sentences into one word, while "Bet<b>aal</b>" stays "Betaal".
   */
  function unitText(unit, whole) {
    const parts = [];
    const walker = document.createTreeWalker(unit, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (SKIP_TAGS.has(node.tagName) || node.isContentEditable) return NodeFilter.FILTER_REJECT;
        if (BLOCK_TAGS.has(node.tagName)) {
          if (!whole) return NodeFilter.FILTER_REJECT; // a nested block judges its own text
          parts.push(" ");
        } else if (node.tagName === "BR") {
          parts.push(" ");
        }
        return NodeFilter.FILTER_SKIP; // look inside, but only text nodes are returned
      },
    });
    for (let n; (n = walker.nextNode()); ) parts.push(n.data);
    return RTTBridge.normalizeText(parts.join(""));
  }

  function depth(ancestor, node) {
    let d = 0;
    for (let n = node; n && n !== ancestor; n = n.parentElement) if (++d > MAX_CONTAINER_DEPTH) break;
    return d;
  }

  // ---------- 4. ask the engine ----------

  async function inspect(unit, whole) {
    if (quarantined.has(unit) || insideQuarantine(unit)) return;

    const text = unitText(unit, whole);
    if (text.length < MIN_TEXT_CHARS || text.split(" ").length < MIN_WORDS) return;
    if (lastText.get(unit) === text) return; // unchanged since we last asked
    lastText.set(unit, text);

    const verdict = await RTTBridge.analyze("IN", text);
    if (!verdict.ok) {
      if (lastText.get(unit) === text) lastText.delete(unit); // allow a retry on the next mutation
      if (verdict.error === "CONTEXT_INVALIDATED") stop();
      return;
    }
    // The page may have moved on while we waited: only act on what is still there, unchanged.
    if (!unit.isConnected || lastText.get(unit) !== text) return;
    act(unit, verdict);
  }

  function insideQuarantine(node) {
    for (const key of quarantined.keys()) if (key instanceof Element && key.contains(node)) return true;
    return false;
  }

  // ---------- 5. act on the verdict ----------

  function act(element, { result, hash }) {
    const state = TrustLayerHUD.stateFromResult(result);
    // STABIEL and GEACTIVEERD: deliberately nothing. The badge in the toolbar is the only signal.
    if (!LOCK_STATES.has(state) || overridden.has(hash)) return;

    const entry = { state, result, hash, inertBefore: element.inert, key: null, delegated: false };
    quarantined.set(element, entry);
    // inert: links, buttons and fields inside can no longer be clicked, focused, or reached by a screen reader.
    // It is what actually disarms the element; the HUD's blur veil on top makes the lock visible.
    element.inert = true;
    hud.shield(element, state); // veiled now, even while the panel is still presenting an earlier element
    if (RTTFrames.isTop) {
      present();
      return;
    }
    // Subframe: the veil stays here, the panel goes to the top frame.
    entry.key = `q${++keySeq}`;
    entry.delegated = true;
    byKey.set(entry.key, element);
    RTTFrames.toTop({ kind: "quarantine", key: entry.key, state, result }).then((reply) => {
      if (reply.ok || quarantined.get(element) !== entry) return;
      entry.delegated = false; // no coordinating top frame: show the panel in this frame
      present();
    });
  }

  /** Release local elements the page removed. */
  function sweep() {
    for (const [key, entry] of quarantined) if (key instanceof Element && !key.isConnected) release(key, entry);
  }

  /**
   * Show one quarantined entry in the HUD. The others stay inert and wait their turn (first in, first shown).
   * Entries delegated to the top frame are presented there, never here.
   */
  function present() {
    sweep();

    if (hud.state === STATES.FSE_OUTBOUND) return; // the user's own send lock is on screen; we return on unlock
    if (shown !== null && quarantined.has(shown) && hud.state) return;

    shown = null;
    for (const [key, entry] of quarantined) {
      if (entry.delegated) continue;
      shown = key;
      break;
    }
    if (shown === null) return;
    const entry = quarantined.get(shown);
    if (shown instanceof Element) hud.show(entry.state, entry.result, shown);
    else hud.show(entry.state, { ...entry.result, rtt_source: "ingesloten frame" }, null); // veiled in its own frame
  }

  /** Give a local element back. notifyTop: tell the coordinator the entry is gone (not needed when it asked). */
  function release(element, entry, notifyTop = true) {
    hud.release(element); // no-op if the HUD already lifted the veil (override)
    element.inert = entry.inertBefore;
    quarantined.delete(element);
    if (entry.key) {
      byKey.delete(entry.key);
      if (entry.delegated && notifyTop) RTTFrames.toTop({ kind: "quarantine-gone", key: entry.key });
    }
    if (shown === element) shown = null;
  }

  // The user held "show anyway": release that entry, remember the choice, present the next one if any.
  // Also after an outbound "send anyway" (no inbound entry): whatever waited in the queue is shown now.
  hud.addEventListener("override", (event) => {
    const { target, state } = event.detail;
    const entry = target ? quarantined.get(target) : null;
    if (entry) {
      overridden.add(entry.hash);
      release(target, entry);
    } else if (!target && typeof shown === "string" && LOCK_STATES.has(state)) {
      const remote = quarantined.get(shown);
      quarantined.delete(shown);
      shown = null;
      if (remote) RTTFrames.toFrame(remote.remote.frameId, { kind: "release", key: remote.remote.key });
    }
    present();
  });

  // ---------- coordination between the frames of this tab ----------

  const remoteId = (frameId, key) => `f${frameId}:${key}`;

  // Top frame: a subframe quarantined an element and hands us the panel.
  RTTFrames.on("quarantine", ({ key, state, result }, fromFrame) => {
    if (!RTTFrames.isTop || typeof key !== "string" || !Number.isInteger(fromFrame) || !LOCK_STATES.has(state)
        || !result || typeof result !== "object") {
      return { ok: false };
    }
    quarantined.set(remoteId(fromFrame, key), { state, result, remote: { frameId: fromFrame, key } });
    present();
    return { ok: true };
  });

  // Top frame: the subframe's element disappeared (removed, or the frame unloaded).
  RTTFrames.on("quarantine-gone", ({ key }, fromFrame) => {
    const id = remoteId(fromFrame, key);
    if (!quarantined.delete(id) || shown !== id) return;
    shown = null;
    if (LOCK_STATES.has(hud.state)) hud.close();
    present();
  });

  // Subframe: the user chose "show anyway" in the top frame's panel.
  RTTFrames.on("release", ({ key }) => {
    const element = byKey.get(key);
    const entry = element && quarantined.get(element);
    if (!entry) return;
    overridden.add(entry.hash);
    release(element, entry, false);
  });

  // Subframe going away: the top frame must not keep presenting content that no longer exists.
  if (!RTTFrames.isTop) {
    addEventListener("pagehide", () => {
      for (const entry of quarantined.values()) {
        if (entry.delegated) RTTFrames.toTop({ kind: "quarantine-gone", key: entry.key });
      }
    });
  }
  // The outbound lock ended or was dismissed: the HUD is free again.
  hud.addEventListener("unlock", present);
  hud.addEventListener("dismiss", present);

  // ---------- lifecycle ----------

  function stop() {
    // The extension was reloaded or removed under this page. Stop scanning; locks already placed stay
    // (the HUD's override still works without the extension).
    observer?.disconnect();
    clearTimeout(debounceTimer);
    if (idleHandle) cancelIdleCallback(idleHandle);
    dirty.clear();
    walkers.length = 0;
  }

  // Loaded at document_start (so the outbound sensor's listeners come before the page's own): wait for <body>.
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
