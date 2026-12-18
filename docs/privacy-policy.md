# Privacybeleid R.T.T. TrustLayer / Privacy policy

Laatst gewijzigd / Last changed: 6 december 2026 (2026-12-06)
Contact: `<CONTACTADRES>`

*English version below.*

---

## Nederlands

**Kort gezegd: TrustLayer verwerkt alles op je eigen computer. Er gaat niets naar ons, naar een cloud of naar derden. Er is geen telemetrie en geen analytics, en er wordt geen tekst bewaard.**

### 1. Wat er verwerkt wordt

- **Tekst op de webpagina's die je bezoekt**, ook in ingesloten frames (bijvoorbeeld een geopend e-mailbericht). Zo kan TrustLayer manipulatieve druk, prompt-injectie en nagebootste domeinnamen (typosquatting) herkennen.
- **Tekst die je typt** in tekstvakken en editors, zodat TrustLayer je kan waarschuwen voordat je onder druk iets verstuurt.
- **Velden die TrustLayer nooit leest:** velden voor wachtwoorden, eenmalige codes, betaalgegevens (kaartnummer, IBAN, CVC, pincode), e-mailadressen, telefoonnummers en adressen.

### 2. Waar het verwerkt wordt

- **Uitsluitend op je eigen apparaat.** De extensie stuurt tekst alleen naar de TrustLayer-engine die jij zelf op dezelfde computer draait, op het loopback-adres `127.0.0.1`. De engine gebruikt eventueel een taalmodel dat ook lokaal draait (Ollama op `127.0.0.1`).
- De beveiligingsregels van de extensie (Content Security Policy `connect-src http://127.0.0.1:*`) maken andere netwerkbestemmingen technisch onmogelijk.
- **Er is geen server van ons.** We ontvangen niets.

### 3. Wat er bewaard wordt

- **In de extensie** (alleen in je browser):
  - De koppelcode en het poortnummer van je lokale engine (`chrome.storage.local`).
  - Per tabblad de kleur van het werkbalkicoon, alleen in het werkgeheugen; dit verdwijnt als je de browser sluit.
  - Een tijdelijke cache in het werkgeheugen met **hashes** van geanalyseerde tekst en het oordeel van de engine, zodat dezelfde tekst niet twee keer geanalyseerd wordt. De tekst zelf wordt niet bewaard. De cache verdwijnt bij het sluiten van de pagina of de browser.
- **In de engine** (op je computer):
  - De koppelcode, in een bestand dat alleen jij kunt lezen (`~/.config/rtt-trustlayer/token`).
  - De engine schrijft geen geanalyseerde tekst naar schijf. Het toegangslog in de terminal bevat alleen het verzoek (`POST /v1/analyze`) en de statuscode, nooit de tekst.
- **Wissen:**
  - Ontkoppel via de opties van de extensie, of verwijder de extensie.
  - Verwijder `~/.config/rtt-trustlayer/` om de koppelcode van de engine te wissen.

### 4. Wat er gedeeld wordt

**Niets, met niemand.**
- Geen verkoop van gegevens.
- Geen advertenties.
- Geen analytics, geen telemetrie en geen crashrapporten.
- Geen gebruik voor andere doelen dan de waarschuwing zelf.
- Geen gebruik om kredietwaardigheid te beoordelen.

### 5. Wat je zelf in de hand hebt

- **Toch tonen of toch verzenden:** elke waarschuwing kun je bewust overrulen door een knop ingedrukt te houden.
- **Ontkoppelen:** in de opties van de extensie. Daarna stuurt de extensie niets meer naar de engine.
- **Pauzeren:** stop de engine. Zonder engine doet de extensie niets met je pagina's.
- **Verwijderen:** verwijder de extensie via `chrome://extensions` en verwijder de engine van je computer.

### 6. Contact en wijzigingen

- Vragen? Neem contact op via `<CONTACTADRES>`.
- Wijzigingen in dit beleid publiceren we op deze pagina, met een nieuwe datum bovenaan.

---

## English

**In short: TrustLayer processes everything on your own computer. Nothing is sent to us, to a cloud, or to third parties. There is no telemetry and no analytics, and no text is stored.**

### 1. What is processed

- **Text on the web pages you visit**, including embedded frames (for example an opened e-mail message). This lets TrustLayer detect manipulative pressure, prompt injection and look-alike (typosquatted) domain names.
- **Text you type** into text fields and editors, so TrustLayer can warn you before you send something under pressure.
- **Fields TrustLayer never reads:** fields for passwords, one-time codes, payment data (card number, IBAN, CVC, PIN), e-mail addresses, phone numbers and postal addresses.

### 2. Where it is processed

- **Only on your own device.** The extension sends text only to the TrustLayer engine that you run yourself on the same computer, on the loopback address `127.0.0.1`. The engine may use a language model that also runs locally (Ollama on `127.0.0.1`).
- The extension's Content Security Policy (`connect-src http://127.0.0.1:*`) makes any other network destination technically impossible.
- **We operate no server.** We receive nothing.

### 3. What is stored

- **In the extension** (only in your browser):
  - The pairing code and port number of your local engine (`chrome.storage.local`).
  - The toolbar icon's colour per tab, in memory only. It is gone when you close the browser.
  - A temporary in-memory cache of **hashes** of analysed text and the engine's verdict, so the same text is not analysed twice. The text itself is not stored. The cache is cleared when the page or browser closes.
- **In the engine** (on your computer):
  - The pairing code, in a file only you can read (`~/.config/rtt-trustlayer/token`).
  - The engine writes no analysed text to disk. Its terminal access log contains only the request (`POST /v1/analyze`) and the status code, never the text.
- **Deleting:**
  - Unpair in the extension's options, or remove the extension.
  - Delete `~/.config/rtt-trustlayer/` to erase the engine's pairing code.

### 4. What is shared

**Nothing, with no one.**
- No sale of data.
- No advertising.
- No analytics, no telemetry and no crash reports.
- No use for any purpose other than the warning itself.
- No use for determining creditworthiness.

### 5. Your controls

- **Show anyway or send anyway:** you can deliberately override every warning by holding a button.
- **Unpair:** in the extension's options. After that the extension sends nothing to the engine.
- **Pause:** stop the engine. Without the engine the extension does nothing to your pages.
- **Remove:** remove the extension at `chrome://extensions` and remove the engine from your computer.

### 6. Contact and changes

- Questions? Contact us at `<CONTACTADRES>`.
- Changes to this policy are published on this page, with a new date at the top.
