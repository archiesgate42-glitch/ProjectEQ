"""Tekent de extensie-iconen: edge_ui/icons/icon-{16,32,48,128}.png.

    python3 tools/make_icons.py

Motief: het schild van de HUD (FSE//INBOUND) met het vizier van de luchtsluis, limoengroen op een donkere tegel.
Elk formaat wordt op 8x resolutie getekend en met LANCZOS verkleind, zodat de randen ook op 16 px scherp blijven.
Voor 128 px volgt het de Chrome Web Store-richtlijn: 96x96 beeld met 16 px transparante rand.

Staat bewust buiten edge_ui/, zodat het niet in de upload-zip belandt. Vereist Pillow (alleen voor dit script).
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "edge_ui" / "icons"
SIZES = (16, 32, 48, 128)
SCALE = 8

TILE = (11, 15, 16, 255)      # HUD surface (dark)
LIME = (166, 242, 58, 255)    # HUD STABIEL accent
EDGE = (52, 62, 58, 255)      # subtle tile border, so the tile reads on dark toolbars too


def shield_points(cx: float, top: float, w: float, h: float) -> list[tuple[float, float]]:
    """Schild als veelhoek: vlakke bovenkant met schouders, zijkanten, en een punt onderaan."""
    half = w / 2
    pts = [(cx - half, top + h * 0.12), (cx, top), (cx + half, top + h * 0.12), (cx + half, top + h * 0.5)]
    # right flank down to the tip, as a gentle curve
    steps = 12
    for i in range(1, steps + 1):
        t = i / steps
        x = cx + half * (1 - t ** 1.7)
        y = top + h * 0.5 + (h * 0.5) * t
        pts.append((x, y))
    for i in range(steps - 1, -1, -1):
        t = i / steps
        x = cx - half * (1 - t ** 1.7)
        y = top + h * 0.5 + (h * 0.5) * t
        pts.append((x, y))
    return pts


def draw_icon(size: int) -> Image.Image:
    big = size * SCALE
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # The artwork box: full size for toolbar icons, 96/128 with a 16 px margin for the 128 store icon.
    pad = big * (16 / 128) if size == 128 else big * 0.02
    box = big - 2 * pad
    radius = box * 0.18
    d.rounded_rectangle((pad, pad, pad + box, pad + box), radius=radius, fill=TILE, outline=EDGE,
                        width=max(1, round(box * 0.02)))

    # Thicker strokes on small sizes, so the shield survives 16 px.
    stroke = box * (0.11 if size <= 16 else 0.085 if size <= 32 else 0.07)
    cx = pad + box / 2
    sh_w, sh_h = box * 0.6, box * 0.68
    top = pad + (box - sh_h) / 2
    pts = shield_points(cx, top, sh_w, sh_h)
    d.line(pts + [pts[0]], fill=LIME, width=round(stroke), joint="curve")

    if size >= 32:
        # Airlock reticle inside the shield: a ring and a centre dot.
        cy = top + sh_h * 0.46
        r = sh_w * 0.2
        ring = round(stroke * 0.8)
        d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=LIME, width=ring)
        dot = r * 0.38
        d.ellipse((cx - dot, cy - dot, cx + dot, cy + dot), fill=LIME)
    else:
        # 16 px: only a solid centre dot; a ring would blur into the shield.
        cy = top + sh_h * 0.46
        dot = sh_w * 0.17
        d.ellipse((cx - dot, cy - dot, cx + dot, cy + dot), fill=LIME)

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        path = OUT / f"icon-{size}.png"
        draw_icon(size).save(path, optimize=True)
        print(f"{path.relative_to(ROOT)}  {size}x{size}")


if __name__ == "__main__":
    main()
