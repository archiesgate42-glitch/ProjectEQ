"""Fail-Safe Emergency (FSE), flow-richtingen, statussen en de ui_action-tabel."""

from dataclasses import dataclass

from .vector import Vector


@dataclass(frozen=True)
class FSEVerdict:
    triggered: bool
    triggers: tuple[str, ...] = ()


class FSEModule:
    """Fail-Safe Emergency: mechanische zekering aan het eind van de pijplijn."""

    VECTOR_OVERLOAD = 0.90
    SP_OVERRIDE = 1.4

    TRIGGER_OVERLOAD = "VECTOR_OVERLOAD"
    TRIGGER_SP = "DIRECT_OVERRIDE_SP"
    TRIGGER_TEMPORAL = "DIRECT_OVERRIDE_TEMPORAL"
    TRIGGER_SENSOR_FAULT = "SENSOR_FAULT"
    TRIGGER_PREFLIGHT = "PREFLIGHT_REGEX"
    TRIGGER_LLM_INJECTION = "LLM_INJECTION_FLAG"
    TRIGGER_VISUAL_SPOOFING = "VISUAL_SPOOFING"

    @classmethod
    def evaluate(cls, z_final: Vector, s_p_score: float, deadline_flag: bool = False) -> FSEVerdict:
        triggers = []
        if z_final.magnitude() >= cls.VECTOR_OVERLOAD:
            triggers.append(cls.TRIGGER_OVERLOAD)
        if s_p_score > cls.SP_OVERRIDE:
            triggers.append(cls.TRIGGER_SP)
        if deadline_flag:
            triggers.append(cls.TRIGGER_TEMPORAL)
        return FSEVerdict(bool(triggers), tuple(triggers))


FLOW_IN = "IN"
FLOW_OUT = "OUT"
FLOW_DIRECTIONS = (FLOW_IN, FLOW_OUT)

STATUS_STABLE = "STABIEL"
STATUS_ACTIVE = "GEACTIVEERD"
STATUS_FSE = "FSE_QUARANTAINE"
STATUS_INJECTION = "PROMPT_INJECTION_QUARANTAINE"

UI_ACTION_FSE = {
    FLOW_IN: "BLUR_ELEMENT_AND_DISABLE_LINKS",
    FLOW_OUT: "DISABLE_SUBMIT_BUTTON_60S",
}
UI_ACTION_INJECTION = "LOCKDOWN_AND_WARN"
UI_ACTION_MONITOR = "MONITOR"
