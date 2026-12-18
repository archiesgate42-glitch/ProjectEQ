"""Ollama-transport (alleen loopback, geen proxy) en OllamaSensor (EmotionSource via het lokale model)."""

import ipaddress
import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Callable

from engine.lexicon import MockLLM
from engine.pesebn import PESEBNLabels
from engine.pipeline import LLMAnalysis, SensorFault

from .prompt import SYSTEM_PROMPT, verify_system_prompt, wrap_payload
from .schema import SENSOR_SCHEMA, parse_sensor_output

DEFAULT_MODEL = "llama3.2:1b"
DEFAULT_URL = "http://127.0.0.1:11434/api/chat"
DEFAULT_TIMEOUT_S = 60.0

GENERATION_OPTIONS = {"temperature": 0, "top_k": 1, "top_p": 1.0, "seed": 42, "num_predict": 128}

Transport = Callable[[dict], str]


def build_request(text: str, model: str = DEFAULT_MODEL) -> dict:
    verify_system_prompt()
    return {
        "model": model,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": wrap_payload(text)},
        ],
        "stream": False,
        "format": SENSOR_SCHEMA,
        "options": dict(GENERATION_OPTIONS),
    }


class OllamaHTTPTransport:
    """POST naar de lokale Ollama /api/chat. Weigert elk adres buiten loopback."""

    def __init__(self, url: str = DEFAULT_URL, timeout: float = DEFAULT_TIMEOUT_S):
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https"):
            raise ValueError(f"Alleen http(s) toegestaan, niet {parsed.scheme!r}")
        if not self._is_loopback(parsed.hostname):
            raise ValueError(f"Air-gap: alleen loopback-adressen toegestaan, niet {parsed.hostname!r}")
        self.url = url
        self.timeout = timeout
        # Empty ProxyHandler: never route the payload through an http_proxy from the environment.
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    @staticmethod
    def _is_loopback(host: str | None) -> bool:
        if not host:
            return False
        if host == "localhost":
            return True
        try:
            return ipaddress.ip_address(host).is_loopback
        except ValueError:
            return False

    def __call__(self, request: dict) -> str:
        body = json.dumps(request).encode("utf-8")
        req = urllib.request.Request(self.url, data=body, method="POST",
                                     headers={"Content-Type": "application/json"})
        try:
            with self._opener.open(req, timeout=self.timeout) as resp:
                envelope = json.loads(resp.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
            raise SensorFault(f"Ollama onbereikbaar of ongeldig antwoord: {exc}") from exc
        try:
            return envelope["message"]["content"]
        except (KeyError, TypeError) as exc:
            raise SensorFault(f"Onverwachte Ollama-envelop: {str(envelope)[:120]}") from exc


class OllamaSensor:
    """EmotionSource: PESEBN/polariteit/injectie via het LLM, emoties via de deterministische lexicon-laag."""

    def __init__(self, transport: Transport, model: str = DEFAULT_MODEL, emotion_layer: MockLLM | None = None):
        verify_system_prompt()
        self.transport = transport
        self.model = model
        self.emotion_layer = emotion_layer or MockLLM()

    def analyze(self, text: str) -> LLMAnalysis:
        reading = parse_sensor_output(self.transport(build_request(text, self.model)))
        if reading.injection_flag:
            return LLMAnalysis([], PESEBNLabels(), 0, True)
        return LLMAnalysis(
            self.emotion_layer.detect_emotions(text),
            PESEBNLabels(reading.need, reading.directness),
            reading.polarity,
            False,
        )
