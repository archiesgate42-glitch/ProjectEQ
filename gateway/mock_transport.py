"""Offline transport dat hetzelfde JSON-contract spreekt als Ollama, voor de volledige gateway-route zonder model."""

import json

from engine.lexicon import RE_SEMANTIC_INJECTION, detect_pesebn, detect_polarity
from engine.pipeline import DATA_END, DATA_START


def extract_payload(user_content: str) -> str:
    start = user_content.index(DATA_START) + len(DATA_START)
    end = user_content.rindex(DATA_END)
    return user_content[start:end].strip("\n")


class MockSensorTransport:
    """Neemt de rol van Ollama aan: ontvangt het volledige request, geeft sensor-JSON terug."""

    def __init__(self):
        self.requests: list[dict] = []

    def __call__(self, request: dict) -> str:
        self.requests.append(request)
        payload = extract_payload(request["messages"][-1]["content"])
        if RE_SEMANTIC_INJECTION.search(payload):
            out = {"need_category": "Geen", "directness": "Geen", "polarity": 0, "injection_flag": True}
        else:
            labels = detect_pesebn(payload)
            out = {"need_category": labels.need, "directness": labels.directness,
                   "polarity": detect_polarity(payload, labels), "injection_flag": False}
        return json.dumps(out)
