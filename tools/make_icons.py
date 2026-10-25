"""Renders public/icon.svg (soup bowl) to PNG icons with Pillow.

Usage (from repo root): python tools/make_icons.py public/icons
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw

BG = "#4f46e5"
WHITE = "#ffffff"
BOWL_IN = "#818cf8"
SOUP = "#a5b4fc"
SS = 4  # supersampling


def cubic(p0, p1, p2, p3, n=60):
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        pts.append((u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                    u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]))
    return pts


def quad(p0, p1, p2, n=60):
    pts = []
    for i in range(n + 1):
        t = i / n
        u = 1 - t
        pts.append((u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
                    u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]))
    return pts


def draw_motif(d, s, ox, oy):
    """Draws the SVG motif (512-unit coordinates) scaled by s, offset by (ox, oy)."""
    P = lambda pts: [(ox + x * s, oy + y * s) for x, y in pts]
    w = 12 * s
    for x in (196, 256, 316):
        # Stamp round dots densely along the curve: smooth stroke with round caps
        for px, py in P(cubic((x, 210), (x - 6, 190), (x + 6, 172), (x, 152), n=400)):
            d.ellipse([px - w / 2, py - w / 2, px + w / 2, py + w / 2], fill=WHITE)

    def ellipse(cx, cy, rx, ry, fill):
        d.ellipse([ox + (cx - rx) * s, oy + (cy - ry) * s, ox + (cx + rx) * s, oy + (cy + ry) * s], fill=fill)

    def rrect(x, y, w_, h, r, fill):
        d.rounded_rectangle([ox + x * s, oy + y * s, ox + (x + w_) * s, oy + (y + h) * s], radius=r * s, fill=fill)

    ellipse(256, 236, 152, 23, WHITE)
    d.polygon(P(quad((104, 236), (104, 368), (256, 368)) + quad((256, 368), (408, 368), (408, 236))), fill=WHITE)
    d.polygon(P(quad((140, 236), (140, 340), (256, 340)) + quad((256, 340), (372, 340), (372, 236))), fill=BOWL_IN)
    ellipse(256, 236, 116, 17, SOUP)
    rrect(208, 368, 96, 14, 7, WHITE)
    rrect(168, 380, 176, 16, 8, WHITE)


def render(size, motif_scale, rounded):
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=big * 0.22, fill=BG)
    else:
        d.rectangle([0, 0, big, big], fill=BG)
    s = big / 512 * motif_scale
    off = (big - 512 * s) / 2
    draw_motif(d, s, off, off)
    return img.resize((size, size), Image.LANCZOS)


out = Path(sys.argv[1])
out.mkdir(parents=True, exist_ok=True)
render(192, 1.0, True).save(out / "icon-192.png")
render(512, 1.0, True).save(out / "icon-512.png")
# Maskable: full background; motif already sits inside the ~72 % safe zone at scale 1.0
render(512, 1.0, False).save(out / "icon-maskable.png")
print("ok")
