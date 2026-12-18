/*
 * R.T.T. TrustLayer: outbound sensor (the writing scanner)
 *
 * Watches what the USER writes, sends it to the engine (flow OUT), and when the engine sees manipulative pressure
 * in the user's own text (FSE_QUARANTAINE + OUT, e.g. a victim typing "ik betaal binnen een uur, verwijder de video")
 * it blocks sending for 60 seconds: a cooling-off period against the scammer's clock.
 *
 *   capture-phase `input` on textarea / input[type=text] / [contenteditable]
 *     ─(800 ms after the last keystroke)─▶ RTTBridge.analyze("OUT") ─▶ FSE_OUTBOUND?
 *         ─▶ 60 s lock in EVERY frame of the tab (RTTFrames broadcast): submit, Enter-to-send and send-button
 *            clicks are swallowed, so an editor in an iframe also locks the send button in the top frame
 *         ─▶ TrustLayerHUD.show("FSE_OUTBOUND", …) in the top frame, with the remaining seconds
 *
 * "Send anyway": the panel's 3 s hold ends the lock in all frames. That exact text never locks again on this page,
 * and for 120 s no new text locks either, so fixing one typo does not slam the door shut again. The user always has
 * the last word; the lock is a speed bump against the scammer's clock, not a prison.
 *
 * Why listeners on `window` in the capture phase, registered at document_start?
 *   Capture on window is the very first stop of every event, and document_start runs before any page script, so our
 *   listeners come first. stopImmediatePropagation() then keeps the page's own send handlers from ever seeing the
 *   event.
 *
 * Honest limits (this will never be airtight, and it should not pretend to be):
 *   - Apps that send from `beforeinput`, `mousedown` or a timer, or that call form.submit() directly (which fires no
 *     submit event), are not stopped. Per-site adapters are an M5 item.
 *   - Reloading the page ends the lock.
 *   - TODO(1.x, Shadow DOM): composedPath() already finds editors and send buttons inside OPEN shadow roots, because
 *     the listeners sit on window. Editors and buttons inside CLOSED shadow roots are retargeted to their host and
 *     are missed. Web components with closed roots fall outside the frame coordinator too: they need
 *     chrome.dom.openOrClosedShadowRoot() and listeners per root.
 * Only FSE_OUTBOUND locks. Injection verdicts on the user's own text only colour the badge.
 */
(() => {
  "use strict";

  if (globalThis.__rttOutboundSensor || !globalThis.RTTBridge || !globalThis.TrustLayerHUD || !globalThis.RTTFrames) return;
  globalThis.__rttOutboundSensor = true;

  const { STATES } = TrustLayerHUD;
  const hud = TrustLayerHUD.instance();

  // ---------- tuning ----------

  const DEBOUNCE_MS = 800; // after the last keystroke
  const LOCK_MS = 60_000; // engine ui_action DISABLE_SUBMIT_BUTTON_60S
  const GRACE_MS = 120_000; // after "send anyway": no new lock for this long
  const MAX_ALLOWED = 64; // texts the user chose to send anyway, remembered per page (hashes only)
  const MIN_TEXT_CHARS = 12;
  const MIN_WORDS = 3;

  // Fields we never read, even when they are plain text inputs: credentials, payment data, contact data.
  const PRIVATE_AUTOCOMPLETE = /\b(?:cc-[a-z-]+|one-time-code|current-password|new-password|username|email|tel(?:-[a-z-]+)?|street-address|postal-code|bday(?:-[a-z]+)?|transaction-amount)\b/i;
  const PRIVATE_NAME = /(?:^|[^a-z])(?:iban|cvc|cvv|card|pin|otp|password|wachtwoord|token)(?:[^a-z]|$)/i;

  // Buttons whose label says "this sends something". Used for controls outside a <form> (chat apps, webmail).
  const SEND_LABEL = /\b(?:send|verzend|verstuur|stuur|submit|post|plaats|reply|antwoord|beantwoord|betaal|pay|bevestig|confirm|transfer|overmaken|doorgaan|continue)\w*/i;
  const BUTTON_LIKE = 'button, input[type="submit"], input[type="image"], [role="button"]';

  // ---------- state ----------

  const timers = new WeakMap(); // editor -> debounce timer
  let lockUntil = 0; // performance.now() timestamp; monotonic, unaffected by clock changes
  let lockResult = null; // the verdict that caused the lock, shown in the HUD
  let lockHash = null; // hash of the text that caused it
  let graceUntil = 0; // performance.now() timestamp; no new lock before this
  const allowed = new Set(); // hashes of texts the user chose to send anyway
  // Does the top frame coordinate? Assume yes until it fails to answer; then this frame shows its own panel.
  let topPresent = !RTTFrames.isTop;

  const locked = () => performance.now() < lockUntil;
  const showsPanel = () => RTTFrames.isTop || !topPresent;

  // ---------- 1. find the editor behind an event ----------

  function editorFrom(event) {
    // composedPath()[0] is the real target, even inside open shadow roots (web-component editors).
    const node = event.composedPath()[0];
    if (!(node instanceof Element)) return null;
    switch (node.localName) {
      case "textarea":
        return isPrivate(node) ? null : node;
      case "input":
        return node.type === "text" && !isPrivate(node) ? node : null; // .type is "text" for a missing type too
      default: {
        if (!node.isContentEditable) return null;
        // Climb to the editing host, so a rich editor counts as one field however deep the caret sits.
        let host = node;
        while (host.parentElement?.isContentEditable) host = host.parentElement;
        return host;
      }
    }
  }

  function isPrivate(field) {
    return PRIVATE_AUTOCOMPLETE.test(field.getAttribute("autocomplete") ?? "")
      || PRIVATE_NAME.test(`${field.name ?? ""} ${field.id ?? ""}`);
  }

  function readText(editor) {
    // innerText for rich editors: it keeps line breaks between <div>s, which textContent would glue into one word.
    return editor.localName === "textarea" || editor.localName === "input" ? editor.value : editor.innerText;
  }

  // ---------- 2. debounce typing ----------

  function onInput(event) {
    if (event.isComposing) return; // IME composition in progress (CJK, dead keys); compositionend follows
    const editor = editorFrom(event);
    if (!editor) return;
    clearTimeout(timers.get(editor));
    timers.set(editor, setTimeout(() => inspect(editor), DEBOUNCE_MS));
  }

  // ---------- 3. ask the engine ----------

  async function inspect(editor) {
    timers.delete(editor);
    if (!editor.isConnected) return;
    const text = RTTBridge.normalizeText(readText(editor));
    if (text.length < MIN_TEXT_CHARS || text.split(" ").length < MIN_WORDS) return;

    const verdict = await RTTBridge.analyze("OUT", text);
    // No verdict (engine offline, timeout, ...) means no lock: we never block the user on a guess.
    if (!verdict.ok) return;
    if (TrustLayerHUD.stateFromResult(verdict.result) !== STATES.FSE_OUTBOUND) return;
    // STABIEL / GEACTIVEERD / injection: nothing here; the service worker's badge reflects it.
    if (allowed.has(verdict.hash) || performance.now() < graceUntil) return; // the user already chose to send
    lock(LOCK_MS / 1000, verdict.result, verdict.hash);
    // Every other frame of the tab locks too. We receive our own broadcast as well; lock() ignores the repeat.
    RTTFrames.broadcast({ kind: "lock", seconds: LOCK_MS / 1000, result: verdict.result, hash: verdict.hash });
  }

  // ---------- 4. the lock ----------

  function lock(seconds, result, hash) {
    if (allowed.has(hash)) return;
    if (locked() && hash === lockHash) return; // the echo of our own broadcast, or a repeat
    lockUntil = performance.now() + seconds * 1000; // a new alarming text restarts the full cooling-off period
    lockResult = result;
    lockHash = hash;
    if (showsPanel()) showLock();
  }

  function showLock() {
    if (!showsPanel()) {
      // The top frame owns the panel; ask it to show it again (the user may have dismissed it).
      RTTFrames.toTop({ kind: "lock-nudge" }).then((reply) => {
        if (reply.ok) return;
        topPresent = false;
        showLock();
      });
      return;
    }
    const seconds = Math.ceil((lockUntil - performance.now()) / 1000);
    if (seconds > 0) hud.show(STATES.FSE_OUTBOUND, { ...lockResult, lock_seconds: seconds });
  }

  /** "Send anyway" (here or in another frame): end the lock and stay out of the user's way for a while. */
  function unlock(hash) {
    if (typeof hash === "string") {
      allowed.add(hash);
      if (allowed.size > MAX_ALLOWED) allowed.delete(allowed.values().next().value);
    }
    graceUntil = performance.now() + GRACE_MS;
    lockUntil = 0;
    lockResult = null;
    lockHash = null;
    if (hud.state === STATES.FSE_OUTBOUND) hud.close(); // this frame's panel may still be showing it
  }

  hud.addEventListener("override", (event) => {
    if (event.detail.state !== STATES.FSE_OUTBOUND) return;
    const hash = lockHash;
    unlock(hash);
    RTTFrames.broadcast({ kind: "unlock", hash });
  });

  // ---------- 5. coordination between the frames of this tab ----------

  RTTFrames.on("lock", ({ seconds, result, hash }) => {
    if (Number.isFinite(seconds) && seconds > 0 && seconds <= LOCK_MS / 1000 && result && typeof result === "object") {
      lock(seconds, result, typeof hash === "string" ? hash : null);
    }
  });
  RTTFrames.on("unlock", ({ hash }) => unlock(hash));
  // Top frame only (subframes are never addressed with toTop): show the panel again for a locked subframe.
  RTTFrames.on("lock-nudge", () => {
    if (locked()) showLock();
  });
  // A frame that loads while the tab is locked (or in its grace period) asks the top frame for the current state.
  RTTFrames.on("lock-get", () => ({
    ok: true,
    lock: locked() ? { seconds: (lockUntil - performance.now()) / 1000, result: lockResult, hash: lockHash } : null,
    graceSeconds: Math.max(0, (graceUntil - performance.now()) / 1000),
    allowed: [...allowed],
  }));

  if (!RTTFrames.isTop) {
    RTTFrames.toTop({ kind: "lock-get" }).then((reply) => {
      if (!reply.ok) {
        topPresent = false;
        return;
      }
      if (Array.isArray(reply.allowed)) for (const h of reply.allowed.slice(-MAX_ALLOWED)) if (typeof h === "string") allowed.add(h);
      if (reply.graceSeconds > 0) graceUntil = Math.max(graceUntil, performance.now() + reply.graceSeconds * 1000);
      if (reply.lock) lock(reply.lock.seconds, reply.lock.result, reply.lock.hash);
    });
  }

  function swallow(event) {
    event.preventDefault(); // no form submission, no newline, no default button action
    event.stopImmediatePropagation(); // and the page's own listeners never hear about it
  }

  // Enter-to-send. keydown, keypress and keyup are all swallowed, because apps differ in which one they send on.
  function onKey(event) {
    if (event.key !== "Enter" || event.isComposing || !locked()) return; // Enter that confirms an IME word is not "send"
    const editor = editorFrom(event);
    if (!editor) return;
    // In a textarea Enter is a newline and Ctrl/Cmd+Enter sends; in chat-style editors Enter sends and
    // Shift+Enter is a newline. Block only the sending combination, so the user can keep editing.
    const sends = editor.localName === "textarea" ? event.ctrlKey || event.metaKey : !event.shiftKey;
    if (!sends) return;
    swallow(event);
    if (event.type === "keydown") showLock(); // the panel may have been dismissed: tell the user why
  }

  function onSubmit(event) {
    if (!locked()) return;
    swallow(event);
    showLock();
  }

  function onClick(event) {
    if (!locked() || !sendControl(event)) return;
    swallow(event);
    showLock();
  }

  function sendControl(event) {
    for (const node of event.composedPath()) {
      if (!(node instanceof Element) || !node.matches(BUTTON_LIKE)) continue;
      // A real submit control of a form: no guessing needed.
      if (node.form && (node.localName === "input" || node.type === "submit")) return node;
      // Anything else that looks like a button: judge it by its label.
      const label = [node.getAttribute("aria-label"), node.getAttribute("title"), node.value, node.textContent]
        .filter(Boolean).join(" ");
      return SEND_LABEL.test(label) ? node : null;
    }
    return null;
  }

  // ---------- wiring ----------

  window.addEventListener("input", onInput, true);
  window.addEventListener("compositionend", onInput, true);
  for (const type of ["keydown", "keypress", "keyup"]) window.addEventListener(type, onKey, true);
  window.addEventListener("submit", onSubmit, true);
  window.addEventListener("click", onClick, true);
})();
