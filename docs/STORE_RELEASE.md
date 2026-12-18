# Chrome Web Store-release: checklist

Dit is de Chrome Web Store, niet Google Play. Chrome op Android ondersteunt geen extensies.

Verwante documenten:
- `docs/REVIEWER_NOTES.md` (voor de reviewers van Google);
- `docs/privacy-policy.md`;
- ARCHITECTURE_OVERVIEW §3.5, "Store declarations" (teksten om in het dashboard te plakken).

## 1. Pakket bouwen

```
python3 -m unittest discover
node edge_ui/tests/run_overlay_selftest.mjs
node edge_ui/tests/run_extension_e2e.mjs --shots shots/
python3 tools/package_extension.py          # -> dist/trustlayer-<versie>.zip
```

- [ ] Alle suites groen.
- [ ] Versie in `edge_ui/manifest.json` verhoogd. Elke upload moet een hogere versie hebben.
- [ ] Zip uitgepakt en unpacked geladen als controle: iconen zichtbaar, geen fouten op `chrome://extensions`.

## 2. Assets

- [x] Iconen 16/32/48/128 in `edge_ui/icons/`, gemaakt met `python3 tools/make_icons.py`. Het 128 px-icoon heeft 96 px beeld en 16 px transparante rand.
- [ ] **Screenshots, 1280×800**: maak er minstens één, maximaal vijf. De e2e-suite met `--shots` maakt ze op exact dat formaat:

  | Bestand | Laat zien |
  |---|---|
  | `e2e_inbound.png` | phishingbericht afgeschermd, paneel TACTISCHE INTERVENTIE |
  | `e2e_iframe_inbound.png` | getyposquat afzenderadres (`nnicrosoft.com`) in een webmail-iframe |
  | `e2e_outbound.png` | verzendslot met "toch verzenden" |
  | `e2e_iframe_outbound.png` | slot vanuit een editor-iframe |
  | `e2e_options.png` | koppelen met de lokale engine |

- [ ] Optioneel: een kleine promotegel van 440×280.

## 3. Listing

**Categorie:** Privacy & Security (of "Tools").

**Korte beschrijving** (max. 132 tekens):

> Lokale cognitieve firewall: waarschuwt voor manipulatieve druk, phishing-domeinen en prompt-injectie. Alles blijft op je pc.

**Beschrijving** (concept):

> TrustLayer leest mee op de pagina's die je bekijkt en met wat je typt, en waarschuwt je wanneer tekst je onder druk probeert te zetten: nepurgentie, afpersing, nagebootste afzenders zoals `admin@nnicrosoft.com`, of verborgen instructies voor AI-assistenten.
>
> - Verdachte berichten worden vervaagd en hun links uitgeschakeld, met een uitleg waarom.
> - Typ je zelf onder druk ("ik betaal binnen een uur"), dan houdt TrustLayer het verzenden 60 seconden tegen.
> - Jij houdt het laatste woord: elke waarschuwing kun je bewust overrulen.
>
> **Alles gebeurt op je eigen computer.** TrustLayer werkt samen met de TrustLayer-engine, een klein programma dat je zelf lokaal draait, optioneel met een lokaal taalmodel via Ollama. Er gaat niets naar een cloud: geen telemetrie, geen analytics, geen opslag van tekst.
>
> **Vereist:** de TrustLayer-engine (Python 3.11+), te downloaden via `<ENGINE_DOWNLOAD_URL>`. Zonder engine doet de extensie niets met je pagina's.
>
> De interface is Nederlandstalig.

## 4. Privacy-tabblad in het dashboard

- [ ] **Single purpose**: neem de tekst over uit ARCHITECTURE_OVERVIEW §3.5.
- [ ] **Rechtvaardiging per permissie**: `storage`, host `127.0.0.1` en de content scripts. Ook deze teksten staan in §3.5.
- [ ] **Remote code**: "No, I am not using remote code."
- [ ] **Gegevenscategorieën**: kruis "Website content" en "Personal communications" aan (getypte tekst). Lees voor het invullen de actuele User Data FAQ van Google. Het blijft onzeker of verwerking die alleen lokaal gebeurt als "collection" telt; vink bij twijfel aan en leg het uit.
- [ ] **Certificeringen**: vink alle drie aan (geen verkoop, geen ongerelateerd gebruik, geen kredietwaardigheid).
- [ ] **Privacy policy URL**: publiceer `docs/privacy-policy.md` eerst, bijvoorbeeld via GitHub Pages, en vul daarna de URL in. Vervang `<CONTACTADRES>` door een echt contactadres.

## 5. Account en juridisch

- [ ] Ontwikkelaarsaccount aanmaken (eenmalige registratiekosten, tweestapsverificatie verplicht).
- [ ] **Trader- of non-traderstatus** opgeven. Dit is verplicht onder de DSA voor listings in de EU; zie §3.5. Kies op basis van de feiten.
- [ ] Download-URL van de engine vastleggen in de listing en in `docs/REVIEWER_NOTES.md`.

## 6. Indienen

- [ ] `dist/trustlayer-<versie>.zip` uploaden.
- [ ] De tekst van `docs/REVIEWER_NOTES.md` plakken in het veld voor de reviewers, met de echte download-URL.
- [ ] Zichtbaarheid: begin met "Unlisted" of een testgroep, dan pas "Public".

## 7. Na goedkeuring

- [ ] **Extensie-ID vastpinnen.** De store geeft een vast ID. Maak dat de standaard van de engine, zodat de engine alleen deze extensie accepteert. Zie de TODO in `TrustLayerServer.origin_allowed()` in `engine/server.py`. Tot die tijd: `python3 -m engine.server --extension-id <id>`.
- [ ] Microsoft Edge Add-ons: hetzelfde pakket kan daar apart worden ingediend.

## Bekende beperkingen voor 1.x

- **Shadow DOM.** Tekst in web components met een eigen shadow root wordt niet gelezen. De TODO's staan in de content scripts.
- **Linkadressen.** Een nagebootst domein dat alleen in de `href` van een link staat, en niet in de zichtbare tekst, ziet de engine nog niet.
- **Taal.** De interface is alleen in het Nederlands; `_locales` ontbreekt nog.
