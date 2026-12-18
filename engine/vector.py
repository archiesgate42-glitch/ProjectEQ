"""Vectormodel van het EFC-veld.

Assen:
    X  Directionele vector   -1.0 afstoting  ...  +1.0 toenadering
    Y  Kinetische energie    -1.0 rust       ...  +1.0 verbranding
"""

import math
from dataclasses import dataclass


def clamp(value: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, value))


@dataclass(frozen=True)
class Vector:
    x: float
    y: float

    # No per-axis clamping here: that would distort the angle of scaled
    # vectors before clamp() can normalise the magnitude.
    def __post_init__(self) -> None:
        object.__setattr__(self, "x", float(self.x))
        object.__setattr__(self, "y", float(self.y))

    def __mul__(self, scalar: float) -> "Vector":
        return Vector(self.x * scalar, self.y * scalar)

    __rmul__ = __mul__

    def __add__(self, other: "Vector") -> "Vector":
        return Vector(self.x + other.x, self.y + other.y)

    def magnitude(self) -> float:
        return math.hypot(self.x, self.y)

    def angle(self) -> float:
        """Hoek in radialen (atan2)."""
        return math.atan2(self.y, self.x)

    def clamp(self, max_magnitude: float = 1.0) -> "Vector":
        """Magnitude-normalisatie: als M > max, behoud de hoek en forceer |v| = max."""
        m = self.magnitude()
        if m <= max_magnitude:
            return self
        return Vector((self.x / m) * max_magnitude, (self.y / m) * max_magnitude)

    def __str__(self) -> str:
        return f"[X: {self.x:+.3f}, Y: {self.y:+.3f}]"


NULPUNT = Vector(0.0, 0.0)

EMOTION_COORDS: dict[str, Vector] = {
    "Woede": Vector(+0.8, +0.8),
    "Angst": Vector(-0.8, +0.8),
    "Verdriet": Vector(-0.5, -0.8),
    "Vertrouwen": Vector(+0.6, -0.2),
    "Verwarring": Vector(-0.2, 0.0),
    "Schaamte": Vector(-0.6, -0.5),
    "Neutraal": NULPUNT,
}
assert all(-1.0 <= v.x <= 1.0 and -1.0 <= v.y <= 1.0 for v in EMOTION_COORDS.values())
