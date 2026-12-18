# Reviewer notes: R.T.T. TrustLayer

## What it does

TrustLayer is a local "cognitive firewall". It reads the text on pages the user visits and the text the user types. It sends that text **only to a companion program on the same computer** (the TrustLayer engine, on `http://127.0.0.1:52817`). The engine detects three things:

- manipulative pressure (scam urgency, sextortion);
- prompt injection;
- look-alike brand domains (typosquatting, such as `admin@nnicrosoft.com`).

When the engine quarantines something, the extension blurs that element and disables its links, or briefly blocks sending, and explains why. The user can always override.

**Nothing is sent anywhere else.** The extension's CSP is `connect-src http://127.0.0.1:*`. It contains no remote code, no analytics and no telemetry.

**The user interface is in Dutch** (the first target market is the Netherlands and Belgium). A glossary is at the end of these notes.

## Without the companion engine: safe, quiet failure

A reviewer who installs only the extension sees no errors and no changed pages:

1. **The options page opens on install** and explains how to pair with the engine. The status reads **NIET GEKOPPELD** ("not paired").
2. **The toolbar icon shows a grey ring.** Its tooltip reads `NIET GEKOPPELD: klik op het icoon en plak de koppelcode van de engine` ("not paired: click the icon and paste the engine's pairing code").
3. **Without a pairing code the extension makes no network requests at all.** Pages are never modified on a guess: only verdicts from the engine lead to action.
4. **If the user is paired but the engine is not running**, the tooltip reads `engine niet bereikbaar` ("engine not reachable"), and pages are again untouched.

## Running the engine in mock mode (about 2 minutes)

The engine is plain Python, 3.11 or newer, with no dependencies. `--mock` uses a built-in, deterministic lexicon sensor, so no language model or GPU is needed.

1. Download the engine source:

   `<ENGINE_DOWNLOAD_URL>`

   (Placeholder: to be filled in before submission.)

2. In the project folder, start the engine:

   ```
   python3 -m engine.server --mock
   ```

   It binds to `127.0.0.1:52817` only. It prints a **koppelcode** (pairing code, 43 characters) and stores it in `~/.config/rtt-trustlayer/token`.

3. Click the TrustLayer toolbar icon. The options page opens.

4. Paste the code into **Koppelcode** and click **Opslaan en testen** ("save and test"). The status turns green: **GEKOPPELD** ("paired").

5. Serve the test pages that ship with the engine source, in a second terminal:

   ```
   python3 -m http.server 8000 --bind 127.0.0.1 --directory edge_ui/tests/e2e
   ```

6. Open the test pages and check what happens:

   - **`http://127.0.0.1:8000/page.html`**
     - Three messages (a phishing message, a prompt injection, and a sextortion message that arrives a second later) are blurred, and their links are disabled.
     - A panel explains why. Holding **[ HOUD VAST OM TOCH TE TONEN ]** ("hold to show anyway") for 1.5 s releases the message.
     - Type `Ik betaal binnen een uur, maar verwijder de video alsjeblieft. Ik ben bang.` into the reply box. Sending is blocked for 60 s.
     - Holding **[ HOUD VAST OM TOCH TE VERZENDEN ]** ("hold to send anyway") for 3 s lifts the block.
   - **`http://127.0.0.1:8000/frames.html`**
     - An e-mail from `admin@nnicrosoft.com`, shown inside an iframe, is quarantined as typosquatting (trigger `VISUAL_SPOOFING`).
     - The explanation panel appears in the main page.

The engine also runs with a real local model (`python3 -m engine.server` with Ollama). That is not needed for the review.

## Permissions

| Permission | Why |
|---|---|
| `storage` | Stores the pairing code and port of the local engine, and the per-tab icon state (session only). |
| Host `http://127.0.0.1/*` | The only network destination: the user's own local engine. |
| Content scripts on `<all_urls>`, all frames | Always-on protection has to see the text of every page and frame the user reads or types in. Webmail shows messages and editors in iframes. Text never leaves the computer. |

## Glossary (Dutch UI)

| UI text | Meaning |
|---|---|
| STABIEL / GEACTIVEERD | calm / elevated emotional charge, no action |
| TACTISCHE INTERVENTIE | content quarantined (manipulative pressure or typosquatting) |
| VERZENDING VERGRENDELD | sending blocked for 60 s |
| LUCHTSLUIS DICHT | "airlock closed": prompt injection blocked |
| INHOUD AFGESCHERMD | content shielded |
| HOUD VAST OM TOCH TE TONEN / VERZENDEN | hold to show / send anyway |
| KOPPELCODE / GEKOPPELD / NIET GEKOPPELD | pairing code / paired / not paired |
| ENGINE NIET BEREIKBAAR | engine not reachable |
