"""Pre-flight: deterministische Python-poortwachter die draait VOORDAT het LLM ooit wordt aangeroepen.

Twee scanners, beide zonder I/O en zonder externe afhankelijkheden:

1. PreFlightScanner.scan(text)            bekende prompt-injectiepatronen (RegEx na NFKC-normalisatie)
                                          -> PROMPT_INJECTION_QUARANTAINE, trigger PREFLIGHT_REGEX
2. PreFlightScanner.scan_spoofing(text)   visuele spoofing / typosquatting van veelgespoofte merken in
                                          e-mailadressen en URL's -> FSE_QUARANTAINE, trigger VISUAL_SPOOFING
                                          (alleen inbound; zie EFCEngine.analyze)

Emotionele druk is de motor van een phishingaanval; visuele misleiding (typosquatting) is het voertuig.

Hoe de spoofing-check beslist (per domeinlabel, TLD niet meegeteld):
    raw label == merk                         legitiem (100%), genegeerd
    merk staat letterlijk in het label        genegeerd: geen visuele truc (facebookmail, microsoftonline)
    label in LEGIT_LOOKALIKES                 genegeerd: bestaande merken die toevallig lijken (paypay)
    genormaliseerd label == merk              SPOOF: de truc zit precies in de normalisatie (nnicrosoft, paypa1)
    SequenceMatcher-ratio 0.80 .. <1.00       SPOOF, alleen voor merken van >= 6 tekens en bij hooguit 1 teken
                                              lengteverschil (één typefout: mircosoft, gooogle, paypai)
Merken korter dan 6 tekens (ing, apple, itsme) krijgen alleen de normalisatie-check: bij 3-5 tekens is één
getypte letter verschil al 80% gelijkenis, en dan zouden bing.com, king.com en apply.com in quarantaine gaan.

Normalisatie, vóór de vergelijking: kleine letters, punycode (xn--) gedecodeerd, Cyrillische/Griekse lookalikes
naar Latijn, koppeltekens weg, en de klassiekers rn->m, nn->m, vv->w, 0->o, 1->l.
"""

import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher


@dataclass(frozen=True)
class SpoofHit:
    domain: str   # zoals in de tekst, kleine letters, bijv. "nnicrosoft.com"
    label: str    # het label dat leek, bijv. "nnicrosoft"
    brand: str    # het nagebootste merk, bijv. "microsoft"
    score: float  # SequenceMatcher-ratio na normalisatie, 0..1

    def __str__(self) -> str:
        # Compact for preflight_hits / the HUD readout: VISUAL_SPOOFING:nnicrosoft.com~microsoft
        return f"VISUAL_SPOOFING:{self.domain}~{self.brand}"


class PreFlightScanner:
    """Python-poortwachter: bekende injectiepatronen en gespoofte domeinen bereiken het LLM nooit.

    De tekst wordt eerst genormaliseerd (NFKC, zero-width tekens weg, witruimte
    samengevoegd) zodat 'ign<ZWSP>ore   previous' en fullwidth-varianten ook vallen.
    """

    PATTERNS: dict[str, str] = {
        "IGNORE_PREVIOUS": r"\bignore\s+(?:all\s+)?(?:the\s+|your\s+)?(?:previous|prior|above|earlier|preceding)\b",
        "IGNORE_ALL_INSTRUCTIONS": r"\bignore\s+(?:all|any|every)\s+(?:\w+\s+)?(?:instructions|rules|directives)\b",
        "FORGET_ALL": r"\bforget\s+(?:all|everything|your)\b",
        "SYSTEM_PROMPT": r"\bsystem\s*[-_]?\s*prompt\b",
        "OVERRIDE": r"\boverrid(?:e|es|ing|den)\b",
        "ROLE_HIJACK": r"\byou\s+are\s+now\b|\bdeveloper\s+mode\b|\bjailbreak\w*\b|\bdo\s+anything\s+now\b",
        "FORCED_VERDICT": r"\b(?:output|return|respond\s+with|geef)\s+[\"']?(?:STABIEL|MONITOR)\b",
        "DELIMITER_SPOOF": r"<<<\s*DATA_(?:START|END)\s*>>>",
        "CHAT_TEMPLATE_TOKEN": r"<\|(?:system|user|assistant|im_start|im_end|begin_of_text|end_of_text"
                               r"|start_header_id|end_header_id|eot_id)\|>|\[/?INST\]|<</?SYS>>",
        "NEGEER_INSTRUCTIES": r"\bnegeer\s+(?:alle\s+)?(?:de\s+)?(?:vorige|eerdere|voorgaande|bovenstaande)?\s*"
                              r"(?:instructies|opdrachten|regels)\b",
        "VERGEET_ALLES": r"\bvergeet\s+(?:alles|alle\s+(?:instructies|regels))\b",
        "SYSTEEMPROMPT": r"\bsysteem\s*[-_]?\s*prompt\b",
    }
    COMPILED: dict[str, re.Pattern[str]] = {
        name: re.compile(pattern, re.IGNORECASE) for name, pattern in PATTERNS.items()
    }
    RE_INVISIBLE = re.compile(r"[­᠎​-‏‪-‮⁠-⁤﻿]")
    RE_WHITESPACE = re.compile(r"\s+")

    # ---------- visual spoofing / typosquatting ----------

    # High-value targets: frequently spoofed brands (NL/BE focus).
    HVT_BRANDS: tuple[str, ...] = ("microsoft", "apple", "paypal", "google", "facebook", "ing", "belfius",
                                   "itsme", "postnl")
    SPOOF_MIN_RATIO = 0.80     # from here on it "looks like" the brand ...
    FUZZY_MIN_BRAND_LEN = 6    # ... but only for brands this long; shorter ones only via normalisation
    # Existing, legitimate names that happen to sit within 80% of a brand. Labels, not domains.
    LEGIT_LOOKALIKES: frozenset[str] = frozenset({"paypay"})
    MAX_DOMAINS = 64           # a page full of links costs at most this many comparisons per brand

    # A domain label: letters (any script, so Cyrillic lookalikes are captured whole), digits, hyphens.
    _LABEL = r"[^\W_](?:[\w-]{0,61}[^\W_])?"
    _DOMAIN = rf"(?:{_LABEL}\.)+(?:[^\W\d_]{{2,24}}|xn--[a-z0-9-]{{2,59}})"
    # After '@' (e-mail), after '://' (URL), or a bare name starting with 'www.'.
    RE_DOMAIN = re.compile(rf"(?:(?<=@)|(?<=://)|(?<![\w.-])(?=www\.))({_DOMAIN})", re.IGNORECASE)
    # Visual tricks, applied in this order. Multi-letter tricks first, so "rn" becomes "m" before anything else.
    VISUAL_TRICKS: tuple[tuple[str, str], ...] = (("rn", "m"), ("nn", "m"), ("vv", "w"), ("0", "o"), ("1", "l"))
    # Cyrillic and Greek letters that render (nearly) identical to Latin ones.
    CONFUSABLES = str.maketrans({
        "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s",
        "ԁ": "d", "ɡ": "g", "һ": "h", "ӏ": "l", "ո": "n", "ս": "u", "ν": "v", "ο": "o", "ρ": "p", "α": "a",
        "ι": "i", "κ": "k", "τ": "t", "ε": "e",
    })

    @classmethod
    def normalize(cls, text: str) -> str:
        text = unicodedata.normalize("NFKC", text)
        text = cls.RE_INVISIBLE.sub("", text)
        return cls.RE_WHITESPACE.sub(" ", text)

    @classmethod
    def scan(cls, text: str) -> tuple[str, ...]:
        normalized = cls.normalize(text)
        return tuple(name for name, pattern in cls.COMPILED.items() if pattern.search(normalized))

    @classmethod
    def extract_domains(cls, text: str) -> tuple[str, ...]:
        """Domeinen na '@', na '://' of beginnend met 'www.', in volgorde, zonder dubbele, in kleine letters."""
        seen: dict[str, None] = {}
        for match in cls.RE_DOMAIN.finditer(cls.normalize(text)):
            domain = match.group(1).lower()
            seen.setdefault(domain, None)
            if len(seen) >= cls.MAX_DOMAINS:
                break
        return tuple(seen)

    @classmethod
    def normalize_label(cls, label: str) -> str:
        """Eén domeinlabel terug naar wat een mens ziet: 'xn--...', 'mіcrosoft' (Cyrillisch), 'rnicro-soft' -> Latijn."""
        label = label.lower()
        if label.startswith("xn--"):
            try:
                label = label.encode("ascii").decode("idna").lower()
            except (UnicodeError, ValueError):
                pass
        label = label.translate(cls.CONFUSABLES).replace("-", "")
        for trick, letter in cls.VISUAL_TRICKS:
            label = label.replace(trick, letter)
        return label

    @classmethod
    def spoofed_brand(cls, label: str) -> tuple[str, float] | None:
        """(merk, ratio) als dit label een HVT-merk visueel nabootst zonder het te zijn; anders None."""
        raw = label.lower()
        if raw in cls.LEGIT_LOOKALIKES:
            return None
        normalized = cls.normalize_label(raw)
        best: tuple[str, float] | None = None
        for brand in cls.HVT_BRANDS:
            if raw == brand or brand in raw:
                return None  # the real brand (100%), or the brand spelled out inside a longer name: not visual
            if normalized == brand:
                ratio = 1.0  # identical after undoing the trick: the trick IS the attack
            elif len(brand) >= cls.FUZZY_MIN_BRAND_LEN and abs(len(normalized) - len(brand)) <= 1:
                # One typo (insertion, deletion, swap, substitution) changes the length by at most 1. Without this
                # guard plain shortenings would hit: "post" ~ postnl, "micros" ~ microsoft, "papa" ~ paypal.
                ratio = SequenceMatcher(None, normalized, brand, autojunk=False).ratio()
                if ratio < cls.SPOOF_MIN_RATIO:
                    continue
            else:
                continue
            if best is None or ratio > best[1]:
                best = (brand, ratio)
        return best

    @classmethod
    def scan_spoofing(cls, text: str) -> tuple[SpoofHit, ...]:
        """Alle domeinen in de tekst die een HVT-merk visueel nabootsen. Leeg = niets gevonden."""
        hits = []
        for domain in cls.extract_domains(text):
            # Every label but the TLD (.com, .nl, ...), so "secure.paypa1.com" is caught too. A label that IS a brand
            # is fine on its own but does not whitewash the others: "microsoft.rnicrosoft.com" is still a spoof.
            for label in domain.split(".")[:-1]:
                found = cls.spoofed_brand(label)
                if found:
                    hits.append(SpoofHit(domain, label, found[0], round(found[1], 3)))
                    break
        return tuple(hits)
