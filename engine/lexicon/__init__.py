"""Lexicons per taal. Alleen Nederlands (nl) bestaat; Engels staat op de roadmap (M5)."""

from .nl import (LEXICON, PESEBN_LEXICON, RE_SEMANTIC_INJECTION, MockLLM, certainty_factor,  # noqa: F401
                 detect_pesebn, detect_polarity, split_sentences)
