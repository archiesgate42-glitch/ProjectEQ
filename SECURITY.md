# Security policy

TrustLayer reads everything a user reads and types in the browser, and it runs a local HTTP service. A flaw in it can expose exactly the people it is meant to protect, so we take reports seriously. Please help us fix problems before they are public.

## Supported versions

TrustLayer is a prototype. Only the latest commit on `main`, currently version 0.4.x, receives security fixes.

## What is in scope

- **The engine API (`engine/server.py`):**
  - the loopback binding;
  - the Host and Origin checks (DNS rebinding);
  - the pairing token: generation, storage (mode 0600) and comparison;
  - uniform rejection, request limits, the queue, and denial of service by a web page.
- **The extension (`edge_ui/`):**
  - anything that lets a web page read verdicts or pairing data, detect or fingerprint the extension, trigger the override ("hold to show / send anyway") without the user, or inject content into the overlay;
  - anything that sends page text anywhere other than the local engine.
- **The gateway (`gateway/`):**
  - bypassing the pinned system prompt, the payload delimiters or the strict output schema;
  - a transport that leaves loopback.
- **Packaging (`tools/package_extension.py`):** files that should not ship in the store zip.

## What is better as a public issue

- **Detection misses and false alarms.** A scam message that is not flagged, a normal message that is, or a new prompt-injection phrasing that the Pre-Flight scanner misses. The detection is heuristic by design. Public examples help calibration. Exception: if a bypass is being used in active campaigns, report it privately.
- **Attacks that need the user's own account already compromised.** For example, malware running as the same user reads `~/.config/rtt-trustlayer/token`. This is a known, accepted limit of a local tool. Ideas to harden it are still welcome.
- **Vulnerabilities in Ollama, Chrome or Python themselves.** Report those upstream.

## How to report

Use **GitHub Private Vulnerability Reporting**: open <https://github.com/archiesgate42-glitch/ProjectEQ/security/advisories/new>, or go to the *Security* tab of <https://github.com/archiesgate42-glitch/ProjectEQ> and click *Report a vulnerability*. Only the maintainers can see the report.

Please include:

- the affected component and commit;
- the steps to reproduce, or a proof of concept;
- the impact as you see it;
- whether you want to be credited, and under what name.

Do not include real personal data in your report, such as real messages or real tokens.

## What you can expect

This is a volunteer project, so these times are targets, not guarantees:

- **Within 7 days:** we confirm that we received your report.
- **Within 30 days:** we give a first assessment and a plan.
- **Disclosure:** coordinated. We aim to publish a fix and an advisory within 90 days of the report, sooner when a fix is simple. If we need longer, we will ask you and explain why.
- **Credit:** in the advisory and the changelog, unless you prefer to stay anonymous.

## Safe harbour

We will not pursue or support legal action against good-faith research that:

- tests only on your own machine and with your own accounts;
- accesses no data belonging to others and keeps the data you do touch to a minimum;
- does not degrade service for others;
- gives us reasonable time to fix the issue before you disclose it.
