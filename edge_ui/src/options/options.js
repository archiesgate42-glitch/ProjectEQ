/*
 * R.T.T. TrustLayer: options page (pairing with the local engine)
 *
 * Saves enginePort and pairingToken in chrome.storage.local and asks the service worker to test them
 * ({ type: "rtt:health" } -> POST /v1/health). This page never fetches anything itself: the service worker is the
 * only component that talks to the engine.
 */
"use strict";

const DEFAULT_PORT = 52817; // engine/server.py DEFAULT_PORT
const TOKEN_RE = /^[\x21-\x7e]{8,512}$/; // same rule as the service worker's readConfig()

const $ = (id) => document.getElementById(id);
const panel = document.querySelector(".panel");
const form = $("pair");
const tokenInput = $("token");
const portInput = $("port");
const saveButton = $("save");

// error code (service worker) -> [panel state, title, detail]
const MESSAGES = {
  UNPAIRED: ["warn", "NIET GEKOPPELD", "Plak de koppelcode van de engine en kies Opslaan en testen."],
  OFFLINE: ["error", "ENGINE NIET BEREIKBAAR", "Niets antwoordt op 127.0.0.1:{port}. Draait `python3 -m engine.server`, en op deze poort?"],
  TIMEOUT: ["error", "GEEN ANTWOORD", "De engine op poort {port} antwoordde niet binnen 10 seconden."],
  UNAUTHORIZED: ["error", "KOPPELCODE ONJUIST", "De engine weigerde de code (403). Kopieer hem opnieuw uit de opstarttekst. Is de engine vastgepind op een ander extensie-ID?"],
  BAD_CONFIG: ["error", "ONGELDIGE INVOER", "Controleer de poort (1-65535) en de koppelcode."],
  BUSY: ["warn", "ENGINE BEZET", "De engine is bezig met een analyse; probeer het zo opnieuw."],
  ENGINE_ERROR: ["error", "FOUT IN DE ENGINE", "De engine gaf een interne fout (500); kijk in de terminal."],
  BAD_RESPONSE: ["error", "ONBEKEND ANTWOORD", "Op poort {port} draait iets dat geen TrustLayer-engine is."],
  BAD_REQUEST: ["error", "VERZOEK GEWEIGERD", "De engine weigerde het verzoek. Is de engine verouderd?"],
};

function show(state, title, detail) {
  panel.dataset.state = state;
  $("status-title").textContent = title;
  $("status-detail").textContent = detail;
}

function showResult(reply, port) {
  if (reply?.ok) {
    show("ok", "GEKOPPELD", `Engine op 127.0.0.1:${port} antwoordt. Sensor: ${reply.sensor}. Bescherming is actief.`);
    return;
  }
  const [state, title, detail] = MESSAGES[reply?.error] ?? ["error", "ONBEKENDE FOUT", String(reply?.error ?? "geen antwoord")];
  show(state, title, detail.replace("{port}", String(port)));
}

async function test(port) {
  show("idle", "TESTEN…", "");
  saveButton.disabled = true;
  try {
    showResult(await chrome.runtime.sendMessage({ type: "rtt:health" }), port);
  } catch {
    show("error", "SERVICE WORKER ONBEREIKBAAR", "Herlaad de extensie op chrome://extensions.");
  } finally {
    saveButton.disabled = false;
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  // Pasted codes often carry a trailing newline or the surrounding spaces of a terminal line.
  const token = tokenInput.value.trim();
  const port = Number(portInput.value || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    show("error", "ONGELDIGE POORT", "Kies een poort tussen 1 en 65535 (standaard 52817).");
    portInput.focus();
    return;
  }
  if (!TOKEN_RE.test(token)) {
    show("error", "ONGELDIGE KOPPELCODE", "De code bestaat uit minstens 8 tekens zonder spaties (de engine maakt er 43).");
    tokenInput.focus();
    return;
  }
  tokenInput.value = token;
  await chrome.storage.local.set({ enginePort: port, pairingToken: token });
  await test(port);
});

$("unpair").addEventListener("click", async () => {
  await chrome.storage.local.remove("pairingToken");
  tokenInput.value = "";
  showResult({ ok: false, error: "UNPAIRED" }, Number(portInput.value || DEFAULT_PORT));
});

$("reveal").addEventListener("click", (event) => {
  const hidden = tokenInput.type === "password";
  tokenInput.type = hidden ? "text" : "password";
  event.currentTarget.textContent = hidden ? "VERBERG" : "TOON";
  event.currentTarget.setAttribute("aria-pressed", String(hidden));
});

(async () => {
  $("pin-cmd").textContent = `python3 -m engine.server --extension-id ${chrome.runtime.id}`;
  const { enginePort, pairingToken } = await chrome.storage.local.get({ enginePort: DEFAULT_PORT, pairingToken: "" });
  portInput.value = String(enginePort);
  tokenInput.value = pairingToken;
  if (pairingToken) await test(enginePort);
  else showResult({ ok: false, error: "UNPAIRED" }, enginePort);
})();
