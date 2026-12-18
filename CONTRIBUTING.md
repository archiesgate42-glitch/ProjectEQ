# Contributing to R.T.T. TrustLayer

Thanks for looking. TrustLayer decides when a piece of text counts as "manipulative", and that judgement should not come from one person. Review, criticism and data are as welcome as code.

## Set up and run the tests

You need:

- Python 3.11 or newer. The engine and gateway use only the standard library.
- For the browser suites: Node 22 or newer, plus Chrome or Chromium. No npm packages are needed.

```
python3 -m unittest discover                  # engine, gateway and API tests
node edge_ui/tests/run_overlay_selftest.mjs   # HUD/overlay checks in headless Chrome
node edge_ui/tests/run_extension_e2e.mjs      # real extension against the real engine (mock sensor)
```

Optional:

```
pip install -e .                              # installs the packages and the rtt-trustlayer-engine command
python3 -m tools.demo --no-show               # reference cases with the full calculation
```

If Chrome is not on your `PATH`, set `CHROME=/path/to/chrome`. To try the extension by hand, follow "Run the engine in 2 minutes" in the [README](README.md).

## Where we most need help

| Area | What helps |
|---|---|
| **Calibration (milestone M5)** | The thresholds are educated guesses. We need labelled real-world samples (scam and ordinary messages, inbound and outbound) and measured false-positive and false-negative rates. See issue 4 in [docs/INITIAL_ISSUES.md](docs/INITIAL_ISSUES.md). |
| **Translations and culture** | The lexicons and the UI are Dutch only. Pressure and politeness look different in every language and culture. A literal word list will not be enough. |
| **Security review** | Threat-model the loopback API, the pairing token and the extension. Try to break them. Report findings privately, as described in [SECURITY.md](SECURITY.md). |
| **Psychology and PESEBN** | Check the model itself: the emotion coordinates, the need severities, the polarity rule, and the cases where strong legitimate emotion (grief, anger at injustice) trips the fuse. Part 2 of [ARCHITECTURE_OVERVIEW.md](ARCHITECTURE_OVERVIEW.md) lists the known weak spots. |

## Issues and pull requests

- **Open an issue first** for anything bigger than a small fix, so the approach can be agreed before you invest time.
- **Keep pull requests small**, one topic each. Describe what changed, why, and how you tested it.
- **All suites must pass** before merge. CI runs them on every push and pull request.
- **Security vulnerabilities never go in a public issue.** Use [SECURITY.md](SECURITY.md).
- **Language:** English or Dutch is fine for issues and pull requests. The UI is Dutch for now, so UI text changes need a Dutch version.

## Ground rules for code

- **The engine has no I/O.** Code in `engine/` does no network or file access. The only exception is `engine/server.py`. Anything that talks to a model belongs in `gateway/`.
- **Every formula or threshold change ships with a test** that pins the new numbers, and the PR explains why the change is right.
- **No new runtime dependencies** for `engine/` or `gateway/` without discussion.
- **Every model output is untrusted.** Validate it strictly. The hard-coded rules keep the final word.
- **The extension stays local:**
  - no remote code, analytics or telemetry;
  - no network destination other than `127.0.0.1`;
  - no new permission without an issue that explains why it is needed.
- **Privacy:**
  - Never commit real messages that contain personal data.
  - Test data must be synthetic, public with a compatible license, or anonymised with the consent of the people involved.
  - Logs must never contain the analysed text.

## License

TrustLayer is licensed under the [GNU AGPL-3.0](LICENSE). By submitting a contribution, you agree that it is licensed under the same terms.
