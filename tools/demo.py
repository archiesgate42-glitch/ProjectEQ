"""EFC-Logica testrun: analyseert de testcases, print de berekening en plot het assenkruis.

Pijplijn: Pre-Flight RegEx -> LLM-sensor (delimiters + JSON-schema) -> W_i (× T_v) -> Z_e
          -> PESEBN Δ -> Z_final = (Z_e × Δ).clamp() -> FSE

Gebruik:  python3 -m tools.demo                         gateway met mock-transport (volledig offline)
          python3 -m tools.demo --no-show               alleen PNG's in output/ (niet in git)
          python3 -m tools.demo --ollama                live lokale Ollama op 127.0.0.1:11434
          python3 -m tools.demo --ollama --model llama3:8b
"""

import argparse
import sys
from pathlib import Path

if __package__ in (None, ""):
    # Allows `python3 tools/demo.py` as well as `python3 -m tools.demo`.
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from engine import EFCEngine, EFCResult, format_result  # noqa: E402
from gateway import DEFAULT_MODEL, DEFAULT_URL, MockSensorTransport, OllamaHTTPTransport, OllamaSensor  # noqa: E402
from tests.fixtures.cases import TEST_CASES  # noqa: E402
from tools import visualizer  # noqa: E402


def format_summary(rows: list[tuple[str, EFCResult]]) -> str:
    header = (f"{'Test':<40} {'Flow':<4} {'LLM':<4} {'Δ':>5} {'|Z_final|':>9}  {'Status':<29} "
              f"{'Triggers':<44} ui_action")
    lines = [header, "=" * len(header)]
    for title, r in rows:
        triggers = ", ".join(r.fse.triggers) or "-"
        llm = "ja" if r.llm_called else "NEE"
        lines.append(
            f"{title:<40} {r.flow_direction:<4} {llm:<4} {r.delta:5.2f} {r.distance:9.3f}  {r.status:<29} "
            f"{triggers:<44} {r.ui_action}"
        )
    return "\n".join(lines)


def build_source(args: argparse.Namespace) -> OllamaSensor:
    if args.ollama:
        return OllamaSensor(OllamaHTTPTransport(args.url), model=args.model)
    return OllamaSensor(MockSensorTransport(), model=args.model)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="EFC-Logica testrun")
    parser.add_argument("--no-show", action="store_true", help="geen plotvenster, alleen PNG's")
    parser.add_argument("--ollama", action="store_true", help="gebruik de live lokale Ollama-sensor")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Ollama-model (standaard {DEFAULT_MODEL})")
    parser.add_argument("--url", default=DEFAULT_URL, help="Ollama /api/chat endpoint (alleen loopback)")
    args = parser.parse_args(argv)

    show = visualizer.setup_backend(show=not args.no_show)
    import matplotlib.pyplot as plt

    out_dir = Path(__file__).resolve().parent.parent / "output"
    out_dir.mkdir(exist_ok=True)

    sensor = "live Ollama " + args.url if args.ollama else "mock-transport (offline)"
    print(f"Sensor: {sensor}, model={args.model}")

    engine = EFCEngine(build_source(args))
    plotted = []
    for key, title, text, flow in TEST_CASES:
        result = engine.analyze(text, flow_direction=flow)
        print(f"\n=== {title} [flow={flow}] ===\n\"{text}\"\n")
        print(format_result(result))
        visualizer.plot_result(result, title, save_path=str(out_dir / f"{key}.png"))
        plotted.append((result, title))

    print("\n" + format_summary([(title, r) for r, title in plotted]))

    visualizer.plot_many(plotted, save_path=str(out_dir / "efc_overview.png"))
    print(f"\nPlots opgeslagen in {out_dir}")

    if show:
        plt.show()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
