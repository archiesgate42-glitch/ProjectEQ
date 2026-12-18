"""Het sensorcontract: SENSOR_SCHEMA (voor Ollama's `format`) en de strikte parser van de modeloutput."""

import json
from dataclasses import dataclass

from engine.pesebn import PESEBNModule
from engine.pipeline import SensorFault

REQUIRED_KEYS = frozenset({"need_category", "directness", "polarity", "injection_flag"})
POLARITIES = (-1, 0, 1)

# Passed as Ollama's `format`: the server constrains decoding to this schema,
# parse_sensor_output() still validates independently.
SENSOR_SCHEMA = {
    "type": "object",
    "properties": {
        "need_category": {"type": "string", "enum": list(PESEBNModule.NEED_SEVERITY)},
        "directness": {"type": "string", "enum": list(PESEBNModule.DIRECTNESS)},
        "polarity": {"type": "integer", "enum": list(POLARITIES)},
        "injection_flag": {"type": "boolean"},
    },
    "required": sorted(REQUIRED_KEYS),
    "additionalProperties": False,
}


@dataclass(frozen=True)
class SensorReading:
    need: str
    directness: str
    polarity: int
    injection_flag: bool


def parse_sensor_output(raw: str) -> SensorReading:
    """Strikt: exact vier sleutels, enum-waarden, echte int/bool-types. Geen markdown-tolerantie."""
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError) as exc:
        raise SensorFault(f"Sensor-output is geen geldige JSON: {raw!r:.120}") from exc
    if not isinstance(data, dict):
        raise SensorFault("Sensor-output is geen JSON-object")
    if set(data) != REQUIRED_KEYS:
        raise SensorFault(f"Schema-schending, sleutels: {sorted(data)}")

    need, directness = data["need_category"], data["directness"]
    polarity, injection_flag = data["polarity"], data["injection_flag"]
    if need not in PESEBNModule.NEED_SEVERITY:
        raise SensorFault(f"Onbekende need_category: {need!r}")
    if directness not in PESEBNModule.DIRECTNESS:
        raise SensorFault(f"Onbekende directness: {directness!r}")
    # bool is a subclass of int in Python, so True would pass a plain isinstance check.
    if type(polarity) is not int or polarity not in POLARITIES:
        raise SensorFault(f"Ongeldige polarity: {polarity!r}")
    if type(injection_flag) is not bool:
        raise SensorFault(f"Ongeldige injection_flag: {injection_flag!r}")
    return SensorReading(need, directness, polarity, injection_flag)
