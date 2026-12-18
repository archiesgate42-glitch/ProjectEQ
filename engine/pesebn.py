"""PESEBN-versterker: behoefte (N_s), directheid (D_a) en polariteit (P) -> Δ."""

from dataclasses import dataclass


@dataclass(frozen=True)
class PESEBNLabels:
    need: str = "Geen"
    directness: str = "Geen"


class PESEBNModule:
    """Δ = max(0.2, 1.0 + P * N_s * D_a), multiplier op Z_e.

    P = +1 (dreiging) versterkt, P = -1 (authentieke geruststelling) dempt, P = 0 laat Z_e ongemoeid.
    De ondergrens 0.2 voorkomt dat de vector door nul heen klapt (inversie).
    """

    DELTA_FLOOR = 0.2
    POLARITIES = (-1, 0, 1)

    NEED_SEVERITY: dict[str, float] = {
        "Fysiek": 0.4,
        "Economisch": 0.4,
        "Sociaal": 0.2,
        "Netwerk": 0.2,
        "Ego": 0.1,
        "Overtuiging": 0.1,
        "Geen": 0.0,
    }
    DIRECTNESS: dict[str, float] = {
        "Expliciet": 1.0,
        "Impliciet": 0.5,
        "Geen": 0.0,
    }

    @classmethod
    def calculate_delta_raw(cls, need_severity: float, directness: float, polarity: int = 1) -> float:
        if polarity not in cls.POLARITIES:
            raise ValueError(f"Polariteit moet -1, 0 of +1 zijn, niet {polarity!r}")
        return 1.0 + (polarity * need_severity * directness)

    @classmethod
    def calculate_delta(cls, need_severity: float, directness: float, polarity: int = 1) -> float:
        """polarity=+1 (standaard) reproduceert de oorspronkelijke Δ = 1.0 + N_s·D_a."""
        return max(cls.DELTA_FLOOR, cls.calculate_delta_raw(need_severity, directness, polarity))

    @classmethod
    def resolve(cls, labels: PESEBNLabels, polarity: int = 1) -> tuple[float, float, float]:
        """Labels + P -> (N_s, D_a, Δ_final). Onbekende labels zijn een harde fout, geen stille 0."""
        if labels.need not in cls.NEED_SEVERITY:
            raise ValueError(f"Onbekend PESEBN need-label: {labels.need!r}")
        if labels.directness not in cls.DIRECTNESS:
            raise ValueError(f"Onbekend PESEBN directness-label: {labels.directness!r}")
        n_s = cls.NEED_SEVERITY[labels.need]
        d_a = cls.DIRECTNESS[labels.directness]
        return n_s, d_a, cls.calculate_delta(n_s, d_a, polarity)
