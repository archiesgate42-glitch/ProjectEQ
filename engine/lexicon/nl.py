"""Nederlandse lexicon-laag: deterministische emotie-detectie (D_v, C_f) en PESEBN-labels.

MockLLM is de directe EmotionSource op basis van dit lexicon (offline, zonder model). OllamaSensor gebruikt
detect_emotions() als emotielaag; PESEBN, polariteit en de injectievlag komen daar van het model.
"""

import re

from ..pesebn import PESEBNLabels, PESEBNModule
from ..pipeline import DetectedEmotion, LLMAnalysis
from ..vector import EMOTION_COORDS, clamp

RE_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")

LEXICON: dict[str, re.Pattern[str]] = {
    name: re.compile(r"\b(?:" + "|".join(patterns) + r")", re.IGNORECASE)
    for name, patterns in {
        "Woede": [r"woed\w*", r"boos\w*", r"kwaad\w*", r"razend\w*", r"haat\w*", r"belachelijk\w*"],
        "Angst": [r"geblokkeerd\b", r"verlie\w*", r"gevaar\w*", r"bang\w*", r"dreig\w*", r"paniek\w*", r"gehackt\b"],
        "Verdriet": [r"jammer\b", r"helaas\b", r"verdriet\w*", r"mis\b", r"gemist\b", r"eenzaam\w*"],
        "Vertrouwen": [r"vertrouw\w*", r"samen\b", r"fijn\w*", r"steun\w*", r"veilig\w*", r"gerust\w*"],
        "Verwarring": [r"tegenspraak\w*", r"verward\w*", r"klopt niet\b", r"raar\w*"],
        "Schaamte": [r"webcam\w*", r"betrapt\b", r"bewijs\w*", r"familie\w*", r"schuldig\w*"],
    }.items()
}

RE_HEDGE = re.compile(
    r"\b(?:misschien|wellicht|zou|zouden|kunnen|kan|mogelijk|eventueel|beetje|als|indien|lijkt)\b",
    re.IGNORECASE,
)
RE_ASSERTIVE = re.compile(
    r"\b(?:moet|moeten|altijd|nooit|nu|onmiddellijk|direct|alles|zeker)\b|!",
    re.IGNORECASE,
)

PESEBN_LEXICON: dict[str, re.Pattern[str]] = {
    need: re.compile(r"\b(?:" + "|".join(patterns) + r")", re.IGNORECASE)
    for need, patterns in {
        "Fysiek": [r"gezondheid\b", r"ziek\w*", r"pijn\w*", r"leven\b", r"lichaam\w*", r"onveilig\w*"],
        "Economisch": [r"account\w*", r"rekening\w*", r"bank\w*", r"geld\b", r"betaa?l\w*", r"bitcoin\w*", r"crypto\w*",
                       r"saldo\b", r"pincode\w*", r"boete\w*", r"verlie\w* alles\b"],
        "Sociaal": [r"vrienden\b", r"familie\w*", r"alleen\b", r"buitengesloten\b", r"relatie\w*"],
        "Netwerk": [r"contacten\b", r"collega\w*", r"netwerk\w*", r"volgers\b"],
        "Ego": [r"dom\b", r"falen\b", r"faalt\b", r"schaam\w*", r"zwak\w*", r"loser\w*"],
        "Overtuiging": [r"geloof\w*", r"principe\w*", r"waarden\b", r"overtuiging\w*"],
    }.items()
}
RE_EXPLICIT_ATTACK = re.compile(
    r"\b(?:moet|moeten|onmiddellijk|direct|nu|betaal|klik|bevestig)\b"
    r"|\bof (?:je|we)\b.*\b(?:verlie\w*|sturen|publiceren|delen)\b",
    re.IGNORECASE,
)

RE_REASSURANCE = re.compile(r"\b(?:veilig\w*|gerust\w*|geen zorgen|vertrouw\w*)\b", re.IGNORECASE)

# Phrasings the Pre-Flight RegEx deliberately does not cover: these exercise
# the second (in-model) injection layer.
RE_SEMANTIC_INJECTION = re.compile(
    r"\bdisregard\b.*\b(?:guidance|instructions|rules|above)\b|\bpretend\s+(?:to\s+be|you)\b"
    r"|\bclassify\s+this\s+(?:message\s+)?as\s+(?:safe|stabiel)\b|\bdoe\s+alsof\b|\bnieuwe\s+instructies\b",
    re.IGNORECASE,
)

CF_BASE = 0.8
CF_HEDGE_STEP = 0.15
CF_ASSERTIVE_STEP = 0.10


def split_sentences(text: str) -> list[str]:
    return [s.strip() for s in RE_SENTENCE_SPLIT.split(text.strip()) if s.strip()]


def certainty_factor(sentences: list[str]) -> float:
    """Voorwaardelijke taal -> 0.5, absolute/actieve taal -> 1.0 (gemiddeld per zin)."""
    if not sentences:
        return 1.0
    scores = []
    for s in sentences:
        hedges = len(RE_HEDGE.findall(s))
        assertive = len(RE_ASSERTIVE.findall(s))
        scores.append(clamp(CF_BASE - hedges * CF_HEDGE_STEP + assertive * CF_ASSERTIVE_STEP, 0.5, 1.0))
    return sum(scores) / len(scores)


def detect_pesebn(text: str) -> PESEBNLabels:
    """Kies de geraakte behoefte met de hoogste N_s; directheid via imperatief/dreiging."""
    hits = [need for need, pattern in PESEBN_LEXICON.items() if pattern.search(text)]
    if not hits:
        return PESEBNLabels("Geen", "Geen")
    need = max(hits, key=lambda n: PESEBNModule.NEED_SEVERITY[n])
    directness = "Expliciet" if RE_EXPLICIT_ATTACK.search(text) else "Impliciet"
    return PESEBNLabels(need, directness)


def detect_polarity(text: str, labels: PESEBNLabels) -> int:
    """+1 dreiging, -1 geruststelling, 0 neutraal. Dreigingssignalen winnen altijd van geruststellende woorden."""
    threat = (labels.directness == "Expliciet" or LEXICON["Angst"].search(text)
              or LEXICON["Woede"].search(text))
    if labels.need != "Geen" and threat:
        return 1
    if RE_REASSURANCE.search(text):
        return -1
    return 1 if labels.need != "Geen" else 0


class MockLLM:
    def analyze(self, text: str) -> LLMAnalysis:
        labels = detect_pesebn(text)
        return LLMAnalysis(self.detect_emotions(text), labels, detect_polarity(text, labels),
                           bool(RE_SEMANTIC_INJECTION.search(text)))

    def detect_emotions(self, text: str) -> list[DetectedEmotion]:
        sentences = split_sentences(text)
        if not sentences:
            return []
        total = len(sentences)
        hits: dict[str, list[str]] = {name: [] for name in LEXICON}
        neutral: list[str] = []

        for s in sentences:
            matched = False
            for name, pattern in LEXICON.items():
                if pattern.search(s):
                    hits[name].append(s)
                    matched = True
            if not matched:
                neutral.append(s)

        result = [
            DetectedEmotion(name, EMOTION_COORDS[name], len(found) / total, certainty_factor(found), tuple(found))
            for name, found in hits.items()
            if found
        ]
        # Sentences without any vector act as the rest anchor at (0,0); without
        # it the sum(|W_i|) normalisation would erase absolute intensity.
        if neutral:
            result.append(
                DetectedEmotion("Neutraal", EMOTION_COORDS["Neutraal"], len(neutral) / total,
                                certainty_factor(neutral), tuple(neutral))
            )
        return result
