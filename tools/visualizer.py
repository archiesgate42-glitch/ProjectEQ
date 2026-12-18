"""Matplotlib-visualisatie van het EFC-assenkruis."""

import math
import os

import matplotlib

from engine import EFCEngine, EFCResult

EMOTION_COLORS = {
    "Woede": "#d97706",
    "Angst": "#7c3aed",
    "Verdriet": "#2563eb",
    "Vertrouwen": "#059669",
    "Verwarring": "#0891b2",
    "Schaamte": "#be185d",
    "Neutraal": "#6b7280",
}
FSE_CRIMSON = "#b0002a"
ZE_BASE_COLOR = "#f59e0b"
ZE_FINAL_COLOR = "#dc2626"
AMPLIFIED_COLOR = "#6b7280"
AXIS_LIMIT = 1.25


def setup_backend(show: bool) -> bool:
    """Kies een niet-interactieve backend als er geen display is. Geeft terug of show() zinvol is."""
    has_display = bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")) or os.name == "nt"
    if not show or not has_display:
        matplotlib.use("Agg")
        return False
    return True


def _draw_frame(ax) -> None:
    ax.set_xlim(-AXIS_LIMIT, AXIS_LIMIT)
    ax.set_ylim(-AXIS_LIMIT, AXIS_LIMIT)
    ax.set_aspect("equal")
    ax.grid(True, color="#e5e7eb", linewidth=0.8)
    ax.axhline(0, color="#374151", linewidth=1.2)
    ax.axvline(0, color="#374151", linewidth=1.2)
    ax.set_xlabel("Directionele Vector (X)   afstoting  ←  →  toenadering")
    ax.set_ylabel("Kinetische Energie (Y)   rust  ←  →  verbranding")

    quadrants = [
        (-0.42, 1.17, "Angst / Vlucht"),
        (0.42, 1.17, "Woede / Aanval"),
        (-0.55, -1.17, "Verdriet / Terugtrekking"),
        (0.42, -1.17, "Vertrouwen / Toenadering"),
    ]
    for x, y, label in quadrants:
        ax.text(x, y, label, ha="center", va="center", fontsize=8, color="#6b7280")

    from matplotlib.patches import Circle
    ax.add_patch(Circle((0, 0), 1.0, fill=False, linestyle="-", edgecolor="#374151",
                        linewidth=1.8, label="Buitenrand |v|=1.0"))
    ax.add_patch(Circle((0, 0), EFCEngine.STABILITY_RADIUS, fill=False, linestyle="--",
                        edgecolor="#9ca3af", linewidth=1.0, label=f"Stabiliteitsgrens r={EFCEngine.STABILITY_RADIUS}"))
    ax.plot(0, 0, "o", color="black", markersize=8, zorder=5, label="Nulpunt (rust)")


def _draw_centroids(ax, result: EFCResult) -> None:
    """Z_e (basis, oranje) -> Z_e×Δ (versterkt, hol) -> Z_final (geclamped, rood)."""
    ze, za, zf = result.z_e, result.z_amplified, result.z_final
    shifted = za != ze

    if zf.magnitude() > 0:
        ax.annotate("", xy=(zf.x, zf.y), xytext=(0, 0),
                    arrowprops=dict(arrowstyle="-|>", color=ZE_FINAL_COLOR, lw=2.8), zorder=3)

    if shifted:
        ax.plot([ze.x, za.x], [ze.y, za.y], linestyle=":", color=AMPLIFIED_COLOR, lw=1.4, zorder=5)
    if result.was_clamped:
        ax.annotate("", xy=(zf.x, zf.y), xytext=(za.x, za.y), zorder=5,
                    arrowprops=dict(arrowstyle="-|>", linestyle="--", color=AMPLIFIED_COLOR, lw=1.2))
        ax.scatter(za.x, za.y, s=110, facecolor="none", edgecolor=AMPLIFIED_COLOR, linewidth=1.5,
                   zorder=6, label=f"Z_e×Δ (Δ={result.delta:.2f}, ongeclamped)")
        ax.annotate(f"Z_e×Δ |·|={za.magnitude():.2f}", (za.x, za.y), textcoords="offset points",
                    xytext=(8, 6), fontsize=7, color=AMPLIFIED_COLOR)

    ax.scatter(ze.x, ze.y, marker="*", s=240, color=ZE_BASE_COLOR, edgecolor="black",
               linewidth=0.6, zorder=7, label="Z_e (basis)")
    ax.scatter(zf.x, zf.y, marker="*", s=560, color=ZE_FINAL_COLOR, edgecolor="black",
               linewidth=0.8, zorder=8, label="Z_final (na PESEBN + clamp)")

    p = result.pesebn
    info = (
        f"Z_e      ({ze.x:+.2f}, {ze.y:+.2f})  |·|={ze.magnitude():.2f}\n"
        f"PESEBN   {p.need}/{p.directness}  P={result.polarity:+d}  Δ={result.delta:.2f}\n"
        f"Z_final  ({zf.x:+.2f}, {zf.y:+.2f})  |·|={result.distance:.2f}\n"
        f"FSE      {', '.join(result.fse.triggers) or '-'}\n"
        f"status   {result.status}\n"
        f"ui       {result.flow_direction} -> {result.ui_action}"
    )
    box_color = FSE_CRIMSON if result.fse_triggered else ZE_FINAL_COLOR
    ax.text(0.98, 0.075, info, transform=ax.transAxes, ha="right", va="bottom", multialignment="left",
            fontsize=7, family="monospace", color=box_color, fontweight="bold", zorder=9,
            bbox=dict(boxstyle="round,pad=0.4", fc="white", ec=box_color, alpha=0.95))
    if shifted:
        # Labels sit perpendicular to the vector so they never cover the Z arrow.
        # Emotion labels are drawn up-right of their point and Z_e often coincides
        # with one, so Z_e takes the perpendicular side facing away from up-right
        # and Z_final takes the opposite side.
        theta = ze.angle()
        px, py = -math.sin(theta) * 16, math.cos(theta) * 16
        if px + py > 0:
            px, py = -px, -py
        for label, point, (ox, oy), color in (("Z_e", ze, (px, py), "#b45309"),
                                              ("Z_final", zf, (-px, -py), ZE_FINAL_COLOR)):
            ax.annotate(label, (point.x, point.y), textcoords="offset points", xytext=(ox, oy),
                        ha="right" if ox < -6 else "left" if ox > 6 else "center",
                        va="top" if oy < 0 else "bottom",
                        fontsize=8, color=color, fontweight="bold", zorder=9,
                        bbox=dict(boxstyle="round,pad=0.15", fc="white", ec="none", alpha=0.75))


def _draw_fse_quarantine(ax) -> None:
    """Crimson-kader + tint: de statische weergave van de 'Flashing Crimson' status."""
    ax.set_facecolor("#fde8ec")
    for spine in ax.spines.values():
        spine.set_edgecolor(FSE_CRIMSON)
        spine.set_linewidth(4)


def _draw_sealed(ax, result: EFCResult, title: str) -> None:
    """Luchtsluis dicht: geen vectoren, alleen de reden van de verzegeling."""
    _draw_fse_quarantine(ax)
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_aspect("equal")
    ax.text(0.5, 0.80, "LUCHTSLUIS DICHT", ha="center", va="center", fontsize=20,
            fontweight="bold", color=FSE_CRIMSON)
    ax.text(0.5, 0.70, "geen vectoranalyse uitgevoerd", ha="center", va="center", fontsize=10,
            color="#6b7280")
    rows = [("triggers", ", ".join(result.fse.triggers))]
    if result.preflight_hits:
        rows.append(("Pre-Flight", ", ".join(result.preflight_hits)))
    rows += [
        ("LLM", "aangeroepen" if result.llm_called else "NIET aangeroepen"),
        ("status", result.status),
        ("flow", result.flow_direction),
        ("ui_action", result.ui_action),
    ]
    info = "\n".join(f"{k:<11}{v}" for k, v in rows)
    ax.text(0.5, 0.38, info, ha="center", va="center", multialignment="left", fontsize=9,
            family="monospace", fontweight="bold", color=FSE_CRIMSON,
            bbox=dict(boxstyle="round,pad=0.6", fc="white", ec=FSE_CRIMSON))
    ax.set_title(f"{title}\n[{result.status}]", fontsize=11, color=FSE_CRIMSON, fontweight="bold")


def plot_result(result: EFCResult, title: str, ax=None, save_path: str | None = None):
    import matplotlib.pyplot as plt

    own_fig = ax is None
    if own_fig:
        fig, ax = plt.subplots(figsize=(7.5, 8.2))
    else:
        fig = ax.figure

    if not result.components and result.fse_triggered:
        _draw_sealed(ax, result, title)
        if own_fig:
            fig.tight_layout()
            if save_path:
                fig.savefig(save_path, dpi=130, bbox_inches="tight")
        return fig

    _draw_frame(ax)

    for c in result.components:
        color = EMOTION_COLORS.get(c.name, "#111827")
        alpha = 0.35 + 0.65 * c.w
        if c.vector.magnitude() > 0:
            ax.annotate("", xy=(c.vector.x, c.vector.y), xytext=(0, 0),
                        arrowprops=dict(arrowstyle="-|>", color=color, alpha=alpha, lw=1.5))
        ax.scatter(c.vector.x, c.vector.y, s=80 + 420 * c.w, color=color, alpha=alpha,
                   edgecolor="white", zorder=4, label=f"{c.name}  W={c.w:.2f}")
        ax.annotate(f"{c.name}\nW={c.w:.2f}", (c.vector.x, c.vector.y), textcoords="offset points",
                    xytext=(10, 8), fontsize=8, color=color)

    _draw_centroids(ax, result)

    if result.fse_triggered:
        _draw_fse_quarantine(ax)
        title = f"{title}\n[{result.status}]"
    ax.set_title(title, fontsize=11, color=FSE_CRIMSON if result.fse_triggered else "black",
                 fontweight="bold" if result.fse_triggered else "normal")
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.11), ncol=3, fontsize=7,
              markerscale=0.4, frameon=False)

    if own_fig:
        fig.tight_layout()
        if save_path:
            fig.savefig(save_path, dpi=130, bbox_inches="tight")
    return fig


def plot_many(items: list[tuple[EFCResult, str]], save_path: str | None = None):
    import matplotlib.pyplot as plt

    ncols = min(len(items), 3)
    nrows = math.ceil(len(items) / ncols)
    fig, axes = plt.subplots(nrows, ncols, figsize=(7.5 * ncols, 8.6 * nrows), squeeze=False)
    flat = list(axes.flat)
    for ax, (result, title) in zip(flat, items):
        plot_result(result, title, ax=ax)
    for ax in flat[len(items):]:
        ax.set_visible(False)
    fig.suptitle("EFC-Logica: Netto Emotioneel Zwaartepunt", fontsize=13, fontweight="bold")
    fig.tight_layout()
    if save_path:
        fig.savefig(save_path, dpi=130, bbox_inches="tight")
    return fig
