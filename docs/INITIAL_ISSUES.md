# Initial issues

These are five issues, ready to paste into GitHub or GitLab. Each has a title, suggested labels, context, scope and acceptance criteria.

For every issue, "all suites green" means:

- `python3 -m unittest discover`
- `node edge_ui/tests/run_overlay_selftest.mjs`
- `node edge_ui/tests/run_extension_e2e.mjs`

---

## 1. Shadow DOM coverage for the inbound and outbound sensors

**Labels:** `extension`, `enhancement`, `help wanted`

### Context

The extension's own UI (the blur veil and the explanation panel) already renders inside a closed shadow root with a random host tag name, so pages cannot style or read it. What is still missing is the other direction: **the sensors cannot see text that a page renders inside its own shadow roots.** Many web components do this, including some webmail clients, chat widgets and custom editors.

- **Inbound** (`edge_ui/src/content/inbound_sensor.js`): the `MutationObserver` and the `TreeWalker`s never enter a shadow root, open or closed, so that text is never analysed. This also holds inside frames that the tab coordinator covers.
- **Outbound** (`edge_ui/src/content/outbound_sensor.js`): `composedPath()` already finds editors and send buttons inside **open** roots. Inside **closed** roots, events are retargeted to the host, so the sensor cannot see the editor or the button.

`TODO(1.x, Shadow DOM)` comments mark the exact places in both files.

### Scope

- Inbound: discover open shadow roots as elements are added. Attach one observer per root, and include the roots' text units in the existing idle-time batching.
- Closed roots: use `chrome.dom.openOrClosedShadowRoot()`, which is available to content scripts.
- Veils (blur plus inert) must track elements that live inside a shadow root, including when the root's content re-renders.
- Outbound: detect editors and send buttons inside closed roots, and apply the 60-second send lock there.
- Performance budget: keep the existing M4 budget, with no frame over 16 ms caused by the extension. A page with hundreds of components must not get hundreds of observers that each do layout work.

### Acceptance criteria

- [ ] A new e2e test page (for example `edge_ui/tests/e2e/shadow.html`) has:
  - a phishing message inside an **open** root;
  - a phishing message inside a **closed** root;
  - a nested root (a component inside a component);
  - an editor plus send button inside a closed root.
- [ ] Both inbound messages are blurred and their links disabled. The override still works.
- [ ] Typing a panicked reply into the editor in the closed root locks sending for 60 s, and "hold to send anyway" still works.
- [ ] A component that adds its shadow content after the page has loaded is also covered.
- [ ] No new permissions in `manifest.json`.
- [ ] The `TODO(1.x, Shadow DOM)` comments are removed or updated, and the corresponding item in ARCHITECTURE_OVERVIEW §3.3 is checked off.
- [ ] All suites green, with new e2e checks for each case above.

---

## 2. Include link targets (`href`) in the typosquatting check

**Labels:** `engine`, `extension`, `security`, `enhancement`

### Context

The Pre-Flight scanner (`engine/preflight.py`, `PreFlightScanner.scan_spoofing()`) quarantines inbound text that contains a look-alike of a commonly spoofed brand domain (trigger `VISUAL_SPOOFING`). It only sees **visible text**: the extension sends each unit's `textContent`. A classic phishing link shows harmless text and hides the look-alike domain in the `href`:

```html
<a href="https://login.nnicrosoft.com/verify">Sign in to Microsoft</a>
```

This message is not caught today. ARCHITECTURE_OVERVIEW §2.8 and §3.3 list it as a known limitation.

### Scope

- Extension: for every inbound unit, collect the **hostnames only** of the `http(s)` links inside it: deduplicated and capped (for example, at most 20 per unit). Do not send full URLs, which can contain personal tokens or tracking IDs.
- API: send the hostnames to the engine. Preferred option: an optional field in `POST /v1/analyze`, for example `{"text": "...", "flow": "IN", "link_hosts": ["login.nnicrosoft.com"]}`. A separate field keeps hostnames out of the emotion analysis. Appending them to `text` would add tokens to the lexicon layer.
- Engine: run `scan_spoofing` over the hostnames as well, inbound only, exactly like visible-text domains. Validate the field strictly: a list of strings, length and character limits, and a uniform rejection on a malformed request.
- Optional stretch goal, in a separate pull request: flag a *mismatch* where the visible link text names one domain and the `href` points to a different registrable domain.

### Acceptance criteria

- [ ] `<a href="https://login.nnicrosoft.com/...">Sign in to Microsoft</a>` is quarantined with `VISUAL_SPOOFING`, in a new case on an e2e test page.
- [ ] A legitimate link (for example `https://www.microsoft.com/...`) and a link to an unrelated domain are **not** flagged.
- [ ] `mailto:` links and relative links are handled correctly (`mailto:` yields the domain after `@`; relative links are ignored).
- [ ] The outbound flow is unchanged: no link hostnames are scanned for text the user types.
- [ ] The API change is backwards compatible: a request without `link_hosts` behaves exactly as before. The schema version is bumped if the response changes.
- [ ] Tests in `tests/test_server.py` cover a malformed `link_hosts` (wrong type, too many entries, entries too long), and each case gets the uniform rejection.
- [ ] Only hostnames ever leave the content script. A test or review note confirms this.
- [ ] ARCHITECTURE_OVERVIEW §2.8 and §3.3 are updated. All suites green.

---

## 3. English `_locales` and multi-language lexicons

**Labels:** `i18n`, `extension`, `engine`, `help wanted`, `good first issue` (part A)

### Context

TrustLayer is Dutch-only in two separate places:

1. **The extension UI.** Strings are hard-coded in Dutch in the overlay, the options page, the service-worker tooltips and the manifest.
2. **The engine's emotion and PESEBN lexicons** (`engine/lexicon/nl.py`). The Pre-Flight scanner and the temporal-pressure (`T_v`) patterns already cover English; the emotion layer, the PESEBN needs and the polarity rules do not. An English scam message therefore gets a much weaker score than its Dutch equivalent.

These can be done in two independent pull requests.

### Scope: part A, extension `_locales`

- Add `edge_ui/_locales/nl/messages.json` and `edge_ui/_locales/en/messages.json`, set `default_locale`, and use `__MSG_*__` in `manifest.json`.
- Move every user-facing string in `overlay.js`, `options.html`/`options.js` and `service_worker.js` to `chrome.i18n.getMessage()`. That covers labels, explanations, tooltips and badge text.
- Status codes stay untranslated in the HUD, where they act as identifiers: `FSE_QUARANTAINE`, `VISUAL_SPOOFING` and the like.
- `tools/package_extension.py` must include `_locales/` in the zip and verify it.

### Scope: part B, English lexicons

- Add `engine/lexicon/en.py` with the same structure as `nl.py`, and choose the lexicon per text. Options:
  - a simple language detector;
  - running both lexicons and merging the results.

  Write the choice and its reasoning in the PR.
- This needs native or near-native speakers: urgency, threat and politeness markers are not word-for-word translations. Reviewers from the psychology and fraud side are welcome.
- Add English reference cases to `tests/fixtures/cases.py`, equivalent to the six Dutch ones.

### Acceptance criteria

- [ ] Part A:
  - With the browser in English, the options page, the HUD and the tooltips are in English; with it in Dutch, they are unchanged.
  - The e2e suite runs in both locales, or asserts on message keys instead of Dutch text.
- [ ] Part A: no hard-coded user-facing string is left. A test or a grep check in CI enforces this.
- [ ] Part B: English versions of the reference cases reach the same status as their Dutch counterparts (FSE quarantine for phishing and sextortion, STABIEL for noise, and so on). Tests pin these results.
- [ ] Part B: the existing Dutch results do not change. All current tests still pass, with no numbers adjusted.
- [ ] ARCHITECTURE_OVERVIEW §2.11 ("The lexicons are Dutch") is updated. All suites green.

---

## 4. M5 calibration data: real scam messages versus ordinary messages

**Labels:** `calibration`, `research`, `data`, `help wanted`

### Context

Every threshold in TrustLayer is currently an educated guess:

- the FSE vector-overload line, 0.90;
- the `S_p` override, 1.4;
- the stability radius, 0.25;
- the need severities and the `T_v` factors.

ARCHITECTURE_OVERVIEW §2.11 lists concrete worries:

- A text of pure sadness at full weight lands at magnitude 0.943, over the overload line. Grief from a friend would be quarantined.
- *Woede* and *Angst* sit outside the unit circle.
- Words such as *nu* and *direct* are counted twice, once for `S_p` and once for `T_v`.

Milestone M5 asks for documented false-positive and false-negative rates. Without labelled data, there is nothing to calibrate against.

### Scope

1. **A data plan (first, before any data is collected).** Sources:
   - public phishing and spam corpora with a license that allows this use;
   - synthetic messages;
   - messages donated with consent and anonymised.

   The plan also covers the ordinary side, which matters as much: emotional but legitimate messages (grief, anger, urgent family news), work mail, newsletters. It covers inbound and outbound, and Dutch first. It must state how personal data is removed, and **no raw personal data is committed to the repository.**
2. **A labelling scheme:** scam or legitimate, type (phishing, sextortion, fake invoice, and so on), language, flow. Two independent labels on a subset, to measure agreement.
3. **A calibration harness:** for example `tools/calibrate.py`. It runs the engine (mock sensor, and optionally a local model) over a labelled set, and reports:
   - a confusion matrix;
   - false-positive and false-negative rates per class;
   - the effect of sweeping each threshold.

   The harness reads the data from a path outside the repository.
4. **A report** (`docs/calibration.md`) with the results and proposed threshold changes. Each change ships in a separate pull request with pinning tests.

### Acceptance criteria

- [ ] `docs/calibration.md` describes:
  - the data sources and their licenses;
  - how personal data is removed;
  - the labelling scheme;
  - the agreement between labellers.
- [ ] The harness runs with one command on a dataset path, and produces the numbers above. It has a small synthetic sample set in the repository, so CI can exercise it.
- [ ] Baseline false-positive and false-negative rates for the current thresholds are documented, inbound and outbound separately.
- [ ] The known weak spots are each measured on the data: grief over the overload line, the clamping of *Woede*/*Angst*, and the double counting of *nu*/*direct*.
- [ ] Any proposed threshold change lists its before and after rates, and keeps or updates the pinning tests deliberately.

---

## 5. Security review and threat model of the local API and token pairing

**Labels:** `security`, `review`, `help wanted`

### Context

The engine exposes `POST /v1/analyze` and `POST /v1/health` on `127.0.0.1:52817`. The extension's service worker calls them with a pairing token. The current defences (ARCHITECTURE_OVERVIEW §3.4) are:

- loopback-only binding;
- an exact `Host` check, against DNS rebinding;
- a `chrome-extension://` Origin check, optionally pinned to one extension ID;
- a 256-bit token in the `X-RTT-Token` header, compared in constant time;
- a uniform `403` with no `Server`, `Date` or CORS headers;
- a body limit of 256 KiB, a text limit of 20 000 characters, socket timeouts, and a single engine slot with a queue timeout;
- no CORS preflight is ever approved.

The token is stored in `$XDG_CONFIG_HOME/rtt-trustlayer/token` (`%APPDATA%` on Windows):

- on POSIX it gets mode 0600, is created with `O_EXCL | O_NOFOLLOW`, and the engine refuses a token file that others can read;
- `--new-token` rotates it.

This has not been reviewed by anyone outside the project.

### Scope

Write `docs/threat-model.md`, covering assets, actors, trust boundaries, and threats with their mitigations. Review at least these points:

- **Web pages:**
  - Can a page detect the engine (port probing, timing, error differences), or the extension (DOM changes, the overlay host element, timing of the blur)?
  - Does Chrome's Local Network Access behave as documented on the current version?
- **Other extensions:** until the store ID is pinned, every `chrome-extension://` origin passes the Origin check, and only the token separates them. Is that acceptable? What is the plan once the store assigns an ID (the TODO in `TrustLayerServer.origin_allowed()`)?
- **Local processes and users:**
  - Token file permissions on Windows, where POSIX mode bits do not apply: are the `%APPDATA%` ACLs enough?
  - Other users on a shared machine.
  - A process that binds port 52817 first and impersonates the engine: what can it learn from the extension?
- **Denial of service:** can a page make the extension flood the engine, for example with endless mutations or very large DOM trees, so that protection silently stops for other tabs?
- **The override:** can page scripts trigger "hold to show / send anyway" with synthetic events?
- **Gateway:** delimiter spoofing, chat-template tokens, schema bypasses, Ollama exposure (`OLLAMA_ORIGINS`, binding).

### Acceptance criteria

- [ ] `docs/threat-model.md` exists. It contains a data-flow diagram, a threat table (threat, impact, likelihood, mitigation, status) and the accepted risks with their reasoning.
- [ ] Every point in the scope above has a conclusion: mitigated (with a reference to the code or test), accepted (with reasoning), or a follow-up.
- [ ] Each confirmed vulnerability is reported privately as described in [SECURITY.md](../SECURITY.md), and gets a regression test once fixed.
- [ ] Non-sensitive hardening ideas are filed as separate public issues, for example the random port at install time and the missing `web_accessible_resources` audit.
- [ ] SECURITY.md and ARCHITECTURE_OVERVIEW §3.4 are updated to match the conclusions.
