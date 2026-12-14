#!/usr/bin/env python3
"""Generate Coach's PNG icons with Pillow.

Usage:  python3 tools/make_icons.py          (run from the coach/ folder or anywhere)

Writes into coach/icons/:
  icon-192.png, icon-512.png        purpose "any"  (rounded square, transparent corners)
  icon-maskable-512.png             purpose "maskable" (full bleed, glyph inside the 80% safe zone)
  apple-touch-icon.png              180 x 180, opaque square (iOS rounds the corners itself)
  favicon-32.png, favicon-16.png
The mark is a bold dumbbell in white on the app's accent blue (#1F5FD1).
"""
import os
from PIL import Image, ImageDraw

ACCENT = (31, 95, 209, 255)      # --accent / --pull  #1F5FD1
WHITE = (255, 255, 255, 255)
SS = 4                           # supersampling factor for smooth edges

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "icons")


def dumbbell(draw, cx, cy, scale):
    """Draw a horizontal dumbbell centred on (cx, cy). scale = total width in px."""
    u = scale / 100.0  # design grid: the glyph is 100 units wide

    def rr(x0, y0, x1, y1, r):
        draw.rounded_rectangle(
            [cx + x0 * u, cy + y0 * u, cx + x1 * u, cy + y1 * u], radius=r * u, fill=WHITE)

    rr(-30, -5.5, 30, 5.5, 2)        # bar
    rr(-42, -27, -29, 27, 4.5)       # inner plates
    rr(29, -27, 42, 27, 4.5)
    rr(-50, -18, -40, 18, 4)         # outer plates
    rr(40, -18, 50, 18, 4)


def make(size, *, rounded, glyph_frac):
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 0.22), fill=ACCENT)
    else:
        d.rectangle([0, 0, big, big], fill=ACCENT)
    dumbbell(d, big / 2, big / 2, big * glyph_frac)
    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    make(192, rounded=True, glyph_frac=0.70).save(os.path.join(OUT, "icon-192.png"))
    make(512, rounded=True, glyph_frac=0.70).save(os.path.join(OUT, "icon-512.png"))
    # Maskable: the glyph (100 units wide, 54 tall) must sit inside a circle of radius 40%.
    # Width 0.62 of the icon -> half-diagonal ~0.35, well inside 0.40.
    make(512, rounded=False, glyph_frac=0.62).save(os.path.join(OUT, "icon-maskable-512.png"))
    make(180, rounded=False, glyph_frac=0.68).convert("RGB").save(os.path.join(OUT, "apple-touch-icon.png"))
    make(32, rounded=True, glyph_frac=0.80).save(os.path.join(OUT, "favicon-32.png"))
    make(16, rounded=True, glyph_frac=0.84).save(os.path.join(OUT, "favicon-16.png"))
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
