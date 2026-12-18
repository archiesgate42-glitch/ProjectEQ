"""EFC-pijplijn: Pre-Flight -> sensor -> W_i (× T_v) -> Z_e -> PESEBN Δ -> Z_final = (Z_e × Δ).clamp() -> FSE.

Bevat ook het contract met de sensorlaag (DetectedEmotion, LLMAnalysis, SensorFault, EmotionSource, delimiters).
"""

import math
from dataclasses import dataclass, field
from typing import Protocol

from .fse import (FLOW_DIRECTIONS, FLOW_IN, STATUS_ACTIVE, STATUS_FSE, STATUS_INJECTION, STATUS_STABLE,
                  UI_ACTION_FSE, UI_ACTION_INJECTION, UI_ACTION_MONITOR, FSEModule, FSEVerdict)
from .pesebn import PESEBNLabels, PESEBNModule
from .preflight import PreFlightScanner
from .vector import NULPUNT, Vector
from .weights import CentroidCalculator, WeightCalculator


@dataclass(frozen=True)
class DetectedEmotion:
    """Output-contract van de (mock) LLM-laag."""
    name: str
    vector: Vector
    d_v: float
    c_f: float
    sentences: tuple[str, ...]


@dataclass(frozen=True)
class LLMAnalysis:
    emotions: list[DetectedEmotion]
    pesebn: PESEBNLabels
    polarity: int = 0
    injection_flag: bool = False


DATA_START = "<<<DATA_START>>>"
DATA_END = "<<<DATA_END>>>"


class SensorFault(Exception):
    """De LLM-sensor gaf geen bruikbare output (transportfout of schema-schending)."""


class EmotionSource(Protocol):
    def analyze(self, text: str) -> LLMAnalysis: ...


@dataclass(frozen=True)
class EmotionComponent:
    name: str
    vector: Vector
    d_v: float
    s_p: float
    c_f: float
    w: float
    sp_breakdown: dict[str, int] = field(default_factory=dict)
    t_v: float = 1.0
    t_v_hits: int = 0

    @property
    def temporal_pressure(self) -> bool:
        return self.t_v > WeightCalculator.TV_NONE


@dataclass(frozen=True)
class EFCResult:
    text: str
    components: tuple[EmotionComponent, ...]
    z_e: Vector
    pesebn: PESEBNLabels
    n_s: float
    d_a: float
    delta: float
    z_amplified: Vector
    z_final: Vector
    distance: float
    status: str
    flow_direction: str = FLOW_IN
    fse: FSEVerdict = FSEVerdict(False)
    polarity: int = 0
    preflight_hits: tuple[str, ...] = ()
    llm_called: bool = True
    delta_raw: float = 1.0

    @property
    def delta_floored(self) -> bool:
        return self.delta != self.delta_raw

    @property
    def was_clamped(self) -> bool:
        return self.z_amplified != self.z_final

    @property
    def fse_triggered(self) -> bool:
        return self.fse.triggered

    @property
    def injection_quarantined(self) -> bool:
        return self.status == STATUS_INJECTION

    @property
    def ui_action(self) -> str:
        if self.injection_quarantined:
            return UI_ACTION_INJECTION
        if self.fse.triggered:
            return UI_ACTION_FSE[self.flow_direction]
        return UI_ACTION_MONITOR


class EFCEngine:
    STABILITY_RADIUS = 0.25

    def __init__(self, source: EmotionSource, calculator: WeightCalculator | None = None,
                 scanner: type[PreFlightScanner] = PreFlightScanner):
        self.source = source
        self.calc = calculator or WeightCalculator()
        self.scanner = scanner

    @staticmethod
    def _sealed(text: str, flow: str, status: str, triggers: tuple[str, ...],
                preflight_hits: tuple[str, ...] = (), llm_called: bool = True) -> EFCResult:
        """Quarantaine zonder vectoranalyse: alle wiskunde staat op het Nulpunt."""
        return EFCResult(text, (), NULPUNT, PESEBNLabels(), 0.0, 0.0, 1.0, NULPUNT, NULPUNT, 0.0,
                         status, flow, FSEVerdict(True, triggers), 0, preflight_hits, llm_called)

    def analyze(self, text: str, flow_direction: str = FLOW_IN) -> EFCResult:
        flow = flow_direction.upper()
        if flow not in FLOW_DIRECTIONS:
            raise ValueError(f"flow_direction moet 'IN' of 'OUT' zijn, niet {flow_direction!r}")

        hits = self.scanner.scan(text)
        if hits:
            return self._sealed(text, flow, STATUS_INJECTION, (FSEModule.TRIGGER_PREFLIGHT,),
                                preflight_hits=hits, llm_called=False)

        # Visual spoofing is phishing, not an attack on the model: FSE quarantine (inbound: blur + links disabled),
        # decided before the LLM is called. Inbound only: a user who TYPES a look-alike address (e.g. asking a
        # helpdesk "is admin@nnicrosoft.com real?") must not get a 60 s send lock for it.
        if flow == FLOW_IN:
            spoofs = self.scanner.scan_spoofing(text)
            if spoofs:
                return self._sealed(text, flow, STATUS_FSE, (FSEModule.TRIGGER_VISUAL_SPOOFING,),
                                    preflight_hits=tuple(str(hit) for hit in spoofs), llm_called=False)

        try:
            analysis = self.source.analyze(text)
        except SensorFault:
            return self._sealed(text, flow, STATUS_FSE, (FSEModule.TRIGGER_SENSOR_FAULT,))
        if analysis.injection_flag:
            return self._sealed(text, flow, STATUS_INJECTION, (FSEModule.TRIGGER_LLM_INJECTION,))

        components = []
        for emo in analysis.emotions:
            evidence = " ".join(emo.sentences)
            s_p, breakdown = self.calc.syntactic_pressure(evidence)
            t_v = self.calc.temporal_scarcity(evidence)
            w = self.calc.weight(emo.d_v, s_p, emo.c_f, t_v)
            components.append(
                EmotionComponent(emo.name, emo.vector, emo.d_v, s_p, emo.c_f, w, breakdown,
                                 t_v, self.calc.temporal_hits(evidence))
            )
        z_e = CentroidCalculator.compute((c.vector, c.w) for c in components)

        n_s, d_a, delta = PESEBNModule.resolve(analysis.pesebn, analysis.polarity)
        delta_raw = PESEBNModule.calculate_delta_raw(n_s, d_a, analysis.polarity)
        z_amplified = z_e * delta
        z_final = z_amplified.clamp()
        distance = z_final.magnitude()

        s_p_max = max((c.s_p for c in components), default=WeightCalculator.SP_BASE)
        fse = FSEModule.evaluate(z_final, s_p_max, self.calc.has_deadline(text))
        if fse.triggered:
            status = STATUS_FSE
        elif distance < self.STABILITY_RADIUS:
            status = STATUS_STABLE
        else:
            status = STATUS_ACTIVE
        return EFCResult(text, tuple(components), z_e, analysis.pesebn, n_s, d_a, delta,
                         z_amplified, z_final, distance, status, flow, fse, analysis.polarity,
                         delta_raw=delta_raw)


def format_result(result: EFCResult) -> str:
    if not result.components and result.fse_triggered:
        lines = [
            "-" * 90,
            f"LUCHTSLUIS DICHT   triggers = {', '.join(result.fse.triggers)}",
        ]
        if result.preflight_hits:
            lines.append(f"Pre-Flight RegEx   = {', '.join(result.preflight_hits)}")
        lines.append(f"LLM aangeroepen    = {'ja' if result.llm_called else 'NEE (payload geblokkeerd)'}")
        lines.append(f"status   = {result.status}")
        lines.append(f"flow     = {result.flow_direction}   ui_action = {result.ui_action}")
        return "\n".join(lines)

    lines = [
        f"{'Emotie':<11} {'Vector':<22} {'D_v':>5} {'S_p':>5} {'C_f':>5} {'T_v':>5} {'W_i':>5}  RegEx(caps/punct/abs/tijd)",
        "-" * 90,
    ]
    for c in result.components:
        b = c.sp_breakdown
        t_v = f"{c.t_v:.2f}" if c.temporal_pressure else "-"
        lines.append(
            f"{c.name:<11} {str(c.vector):<22} {c.d_v:5.2f} {c.s_p:5.2f} {c.c_f:5.2f} {t_v:>5} {c.w:5.2f}"
            f"  {b.get('caps', 0)}/{b.get('punct', 0)}/{b.get('absolute', 0)}/{c.t_v_hits}"
        )
    lines.append("-" * 90)
    p = result.pesebn
    lines.append(
        f"PESEBN   need={p.need} (N_s={result.n_s:.2f})   directness={p.directness} "
        f"(D_a={result.d_a:.2f})   P={result.polarity:+d}"
    )
    floor_note = f"  -> ondergrens {PESEBNModule.DELTA_FLOOR}" if result.delta_floored else ""
    lines.append(
        f"Δ        = max({PESEBNModule.DELTA_FLOOR}, 1.0 + P·N_s·D_a) = max({PESEBNModule.DELTA_FLOOR}, "
        f"{result.delta_raw:.2f}) = {result.delta:.2f}{floor_note}"
    )
    lines.append(f"Z_e      = {result.z_e}   |·| = {result.z_e.magnitude():.3f}   (basis)")
    lines.append(f"Z_e × Δ  = {result.z_amplified}   |·| = {result.z_amplified.magnitude():.3f}")
    clamp_note = "geclamped naar |v|=1.0" if result.was_clamped else "geen clamping nodig"
    lines.append(
        f"Z_final  = {result.z_final}   |·| = {result.distance:.3f}   ({clamp_note}, "
        f"hoek {math.degrees(result.z_final.angle()):.1f}°)"
    )
    fse = ", ".join(result.fse.triggers) if result.fse.triggered else "geen trigger"
    lines.append(f"FSE      = {fse}")
    lines.append(f"status   = {result.status}")
    lines.append(f"flow     = {result.flow_direction}   ui_action = {result.ui_action}")
    return "\n".join(lines)
