"""Gewichtsberekening (W_i, met S_p en T_v) en zwaartepunt (Z_e)."""

import re
from typing import Iterable

from .vector import NULPUNT, Vector, clamp


class WeightCalculator:
    """W_i = min(1.0, D_v * S_p * C_f), daarna bij tijdsdruk W_i = min(1.0, W_i * 1.2)."""

    SP_BASE = 1.0
    SP_MAX = 1.5
    SP_CAPS_STEP = 0.10
    SP_PUNCT_STEP = 0.10
    SP_ABSOLUTE_STEP = 0.05

    ABSOLUTE_WORDS = (
        "altijd", "nooit", "moeten", "moet", "onmiddellijk", "nu",
        "alles", "niets", "iedereen", "niemand", "direct",
    )

    RE_CAPS = re.compile(r"\b[A-ZÀ-Ý]{2,}\b")
    RE_PUNCT_REPEAT = re.compile(r"[!?]{2,}")
    RE_ABSOLUTE = re.compile(
        r"\b(?:" + "|".join(ABSOLUTE_WORDS) + r")\b", re.IGNORECASE
    )

    # Temporal Scarcity (T_v), a factor inside the W_i product.
    # Soft: urgency vocabulary. Hard: a concrete deadline; the FSE also uses it
    # as a Direct Override flag.
    TV_NONE = 1.0
    TV_SOFT = 1.1
    TV_HARD = 1.25
    TEMPORAL_SOFT_WORDS = (
        "uur", "minuten", "klok", "nu", "vandaag", "onmiddellijk", "direct", "meteen",
        "dringend", "spoed", "urgent", "immediately", "asap", "today", "hours", "minutes",
    )
    RE_TEMPORAL_SOFT = re.compile(
        r"\b(?:" + "|".join(TEMPORAL_SOFT_WORDS) + r")\b", re.IGNORECASE
    )
    RE_DEADLINE = re.compile(
        r"\b(?:binnen|uiterlijk|within)\s+(?:\d+|een|één|a|an|one)\s*"
        r"(?:uur|minuten|dagen|dag|hours?|minutes?|days?)\b"
        r"|\b(?:vervalt|verloopt|verwijderd|tijd dringt|klok tikt|deadline|expires?|deleted)\b",
        re.IGNORECASE,
    )

    def temporal_hits(self, text: str) -> int:
        return len(self.RE_TEMPORAL_SOFT.findall(text)) + len(self.RE_DEADLINE.findall(text))

    def has_deadline(self, text: str) -> bool:
        return self.RE_DEADLINE.search(text) is not None

    def temporal_scarcity(self, text: str) -> float:
        """T_v: 1.25 bij een harde deadline, 1.1 bij zachte urgentie, anders 1.0."""
        if self.has_deadline(text):
            return self.TV_HARD
        if self.RE_TEMPORAL_SOFT.search(text):
            return self.TV_SOFT
        return self.TV_NONE

    def syntactic_pressure(self, text: str) -> tuple[float, dict[str, int]]:
        breakdown = {
            "caps": len(self.RE_CAPS.findall(text)),
            "punct": len(self.RE_PUNCT_REPEAT.findall(text)),
            "absolute": len(self.RE_ABSOLUTE.findall(text)),
        }
        raw = (
            self.SP_BASE
            + breakdown["caps"] * self.SP_CAPS_STEP
            + breakdown["punct"] * self.SP_PUNCT_STEP
            + breakdown["absolute"] * self.SP_ABSOLUTE_STEP
        )
        # Rounded so float noise (1.0 + 0.2 + 0.2 = 1.4000000000000001) cannot
        # trip the strict FSE threshold S_p > 1.4.
        return round(min(self.SP_MAX, raw), 9), breakdown

    @staticmethod
    def weight(d_v: float, s_p: float, c_f: float, t_v: float = 1.0) -> float:
        """W_i = min(1.0, D_v * S_p * C_f * T_v)."""
        # Inputs are clamped to their contractual ranges so an out-of-range
        # value from the LLM layer cannot inflate the weight.
        d_v = clamp(d_v, 0.0, 1.0)
        s_p = clamp(s_p, WeightCalculator.SP_BASE, WeightCalculator.SP_MAX)
        c_f = clamp(c_f, 0.5, 1.0)
        t_v = clamp(t_v, WeightCalculator.TV_NONE, WeightCalculator.TV_HARD)
        return min(1.0, d_v * s_p * c_f * t_v)


class CentroidCalculator:
    """Z_e = sum(E_i * W_i) / sum(|W_i|), per as.

    Met W_i >= 0 is dit een convexe combinatie: elke as blijft binnen [-1, 1].
    """

    @staticmethod
    def compute(weighted: Iterable[tuple[Vector, float]]) -> Vector:
        weighted = list(weighted)
        total = sum(abs(w) for _, w in weighted)
        if total == 0.0:
            return NULPUNT
        x = sum(v.x * w for v, w in weighted) / total
        y = sum(v.y * w for v, w in weighted) / total
        return Vector(x, y)
