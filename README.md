# RTT TrustLayer (ProjectEQ)

> *"We live in a time where we need to read pictures, listen to texts, and see music to know if it's real."*

**Built by people, for people.**  
RTT TrustLayer is a local-first, privacy-preserving cognitive firewall designed to detect online manipulation, phishing, and psychological pressure—before you click or reply. Technology shouldn't replace human judgment or harvest your data; it should protect your agency.

**Why this is open (and intentionally unfinished):**  
This prototype works end-to-end, but a tool meant to protect people cannot be built from a single perspective. It needs adversarial eyes from infosec, real-world grounding from psychology and anti-fraud, and honest critique. If you care about keeping the human in control, jump in.

## What it does

TrustLayer measures how much manipulative pressure a piece of text carries (fear, shame, urgency, a threat to something you need) and steps in before that pressure reaches you, or before you send something you wrote under it. Scam messages, sextortion and look-alike domains are its first targets. Everything runs on your own machine: a small Python engine, optionally a local model through Ollama, and a Chrome extension that talks only to `127.0.0.1`. No cloud, no telemetry, no stored text. Every verdict traces back to a formula and a rule in this repository, and the user can always override it. It is a buffer, not a guarantee.

![A phishing message and a sextortion message blurred by TrustLayer, with the explanation panel](docs/assets/screenshot-inbound.png)

## Status

**Working prototype, deliberately not finished.**

- The engine, the loopback API and the Manifest V3 extension work end to end.
- At this commit, all suites pass: **131 Python tests, 79 HUD checks and 55 end-to-end checks** (the real extension against the real engine in headless Chrome).
- What is not done yet:
  - The thresholds are not calibrated on real data.
  - The lexicons and the UI are Dutch only.
  - The emotion layer is a deterministic lexicon, not a model.
  - There is no store release.

To help, start with [CONTRIBUTING.md](CONTRIBUTING.md) and the [open issues](https://github.com/archiesgate42-glitch/ProjectEQ/issues).

## Run the engine in 2 minutes

You need Python 3.11 or newer (no packages), and Chrome or Chromium.

1. **Start the engine** in offline mock mode, which needs no model or GPU:

   ```bash
   python3 -m engine.server --mock
   
   ´´´ 

  It binds to `127.0.0.1:52817` only. It prints a pairing code (*koppelcode*) and stores it in `~/.config/rtt-trustlayer/token` (mode 0600).

1. **Start the engine** in offline mock mode, which needs no model or GPU:

   ```bash
   python3 -m engine.server --mock

It binds to 127.0.0.1:52817 only. It prints a pairing code (koppelcode) and stores it in ~/.config/rtt-trustlayer/token (mode 0600).

2. **Load the extension**:

        Open chrome://extensions and turn on Developer mode.

        Click Load unpacked and select the edge_ui/ folder.

        The options page opens. Paste the koppelcode and click Opslaan en testen. The status turns GEKOPPELD.

3. Open the test pages. In a second terminal, run:


  ```bash
  python3 -m http.server 8000 --bind 127.0.0.1 --directory edge_ui/tests/e2e
  
  ```
  
  http://127.0.0.1:8000/page.html: a phishing message, a prompt injection and a delayed sextortion message are blurred.

           - Hold the button for 1.5 s to show a message anyway.

           - Type a panicked reply to see sending locked for 60 s.

  http://127.0.0.1:8000/frames.html: a typosquatting address (admin@nnicrosoft.com) inside an iframe is quarantined.

To use a real local model instead of the mock, run Ollama on `127.0.0.1:11434` and start the engine with `python3 -m engine.server --model llama3:8b`. The UI text is Dutch; [docs/REVIEWER_NOTES.md](docs/REVIEWER_NOTES.md) has a glossary.

### Without the browser

```
python3 -m tools.demo --no-show     # the six reference cases, with the full calculation (plots need matplotlib)
```

## Tests

```
python3 -m unittest discover                  # 131 engine, gateway and API tests (stdlib only)
node edge_ui/tests/run_overlay_selftest.mjs   # 79 HUD checks (Node 22+, headless Chrome)
node edge_ui/tests/run_extension_e2e.mjs      # 55 end-to-end checks (extension + engine)
```

## Layout

| Path | What |
|---|---|
| `engine/` | The deterministic core: vector model, weights, PESEBN, FSE fuse, Pre-Flight scanner, lexicons. `engine/server.py` is the loopback API. |
| `gateway/` | Everything that talks to a model: the pinned system prompt, the strict output schema, the Ollama transport and an offline mock transport. |
| `edge_ui/` | The Manifest V3 extension (inbound and outbound sensors, overlay, options page) and its browser test suites. |
| `tools/` | Demo, field plots, icon generator, store packager. |
| `tests/` | Python tests and shared reference cases. |
| `docs/` | Privacy policy, store and reviewer notes, first issues. |

[ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md) explains the vision, the math, the security model, the known limitations and the roadmap.

## Security

Please do not report vulnerabilities in public issues. See [SECURITY.md](SECURITY.md).

## License

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).
