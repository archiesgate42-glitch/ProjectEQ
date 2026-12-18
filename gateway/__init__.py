"""Ollama-gateway: de luchtsluis tussen ruwe payload en het lokale model.

Lagen (van buiten naar binnen):
    1. PreFlightScanner (engine.preflight) - RegEx, payload bereikt het LLM niet
    2. prompt.wrap_payload                 - delimiters, weigert payloads die ze vervalsen
    3. prompt.SYSTEM_PROMPT                - SHA-256 gepind, gemanipuleerde prompt = SensorFault
    4. schema.parse_sensor_output          - strikte JSON-schemacontrole, alles anders = SensorFault
    5. ollama.OllamaHTTPTransport          - alleen loopback, geen proxy

mock_transport.MockSensorTransport spreekt hetzelfde JSON-contract, volledig offline.
"""

from .mock_transport import MockSensorTransport  # noqa: F401
from .ollama import (DEFAULT_MODEL, DEFAULT_TIMEOUT_S, DEFAULT_URL, GENERATION_OPTIONS,  # noqa: F401
                     OllamaHTTPTransport, OllamaSensor, Transport, build_request)
from .prompt import SYSTEM_PROMPT, SYSTEM_PROMPT_SHA256, prompt_digest, verify_system_prompt, wrap_payload  # noqa: F401
from .schema import POLARITIES, REQUIRED_KEYS, SENSOR_SCHEMA, SensorReading, parse_sensor_output  # noqa: F401
