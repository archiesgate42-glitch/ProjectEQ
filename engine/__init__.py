"""R.T.T. TrustLayer engine: de pure, deterministische EFC-kern (geen netwerk- of bestands-I/O),
plus engine.server, de loopback-API voor de extensie.

    vector     Vector, magnitude-clamp, EMOTION_COORDS
    weights    WeightCalculator (S_p, T_v, W_i), CentroidCalculator (Z_e)
    pesebn     PESEBNModule (N_s, D_a, polariteit, Δ-ondergrens)
    fse        FSEModule, statussen, ui_action-tabel
    preflight  PreFlightScanner (RegEx-injectie, VISUAL_SPOOFING)
    pipeline   EFCEngine, EFCResult, het sensorcontract
    lexicon    deterministische emotie- en PESEBN-lexicons per taal
    server     loopback-HTTP-API (doet wel I/O; importeer hem expliciet)
"""

from .fse import (FLOW_DIRECTIONS, FLOW_IN, FLOW_OUT, STATUS_ACTIVE, STATUS_FSE, STATUS_INJECTION,  # noqa: F401
                  STATUS_STABLE, FSEModule, FSEVerdict)
from .pesebn import PESEBNLabels, PESEBNModule  # noqa: F401
from .pipeline import (DATA_END, DATA_START, DetectedEmotion, EFCEngine, EFCResult, EmotionSource,  # noqa: F401
                       LLMAnalysis, SensorFault, format_result)
from .preflight import PreFlightScanner, SpoofHit  # noqa: F401
from .vector import EMOTION_COORDS, NULPUNT, Vector, clamp  # noqa: F401
from .weights import CentroidCalculator, WeightCalculator  # noqa: F401
