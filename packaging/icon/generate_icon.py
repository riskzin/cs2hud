#!/usr/bin/env python3
"""Procedurally generate the ChudHUD app icon (original art, MIT).

Outputs (next to this script):
  chudhud-512.png  512x512 RGBA master for docs / store listings
  chudhud-256.png  256x256 RGBA
  chudhud.ico      multi-size Windows icon (16, 24, 32, 48, 64, 128, 256)
  preview-sizes.png  contact sheet for eyeballing small sizes

Design: near-black navy tile (#07090d), CT blue / T yellow side bars like the
HUD's left/right team strips, a white reticle (ring + four cardinal ticks), and
a bold geometric "C" monogram in the middle. Hard edges, flat colors, no
gradients. Regenerate with:

  python packaging/icon/generate_icon.py

Requires Pillow (pip install pillow). The committed PNG/ICO files are the
source of truth for packaging; this script only rebuilds them.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
S = 1024  # logical canvas
SS = 4  # supersampling factor used for anti-aliasing
C = S * SS

PANEL = (7, 9, 13, 255)  # --panel #07090d
LINE = (33, 46, 58, 255)  # --line-strong over panel
TEXT = (238, 244, 250, 255)  # --text-1 #eef4fa
TEAM_A = (11, 116, 200, 255)  # --team-a #0b74c8
TEAM_B = (201, 146, 22, 255)  # --team-b #c99216

ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512]


def px(v: float) -> int:
    return int(round(v * SS))


def box(x0: float, y0: float, x1: float, y1: float) -> list[int]:
    return [px(x0), px(y0), px(x1), px(y1)]


def render_master(compact: bool = False) -> Image.Image:
    """Draw the 1024px master at 4x and downsample.

    compact=True thickens the strokes and drops the hairline frame so 16-48px
    renders stay legible.
    """
    img = Image.new("RGBA", (C, C), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Tile: rounded square, transparent corners.
    d.rounded_rectangle(box(0, 0, S, S), radius=px(224), fill=PANEL)

    # Inner hairline frame, echoing the HUD's panel borders.
    if not compact:
        d.rounded_rectangle(
            box(42, 42, S - 42, S - 42),
            radius=px(184),
            outline=LINE,
            width=px(14),
        )

    # Left/right team bars (CT blue / T yellow), like the team strips.
    d.rounded_rectangle(box(108, 316, 164, 708), radius=px(12), fill=TEAM_A)
    d.rounded_rectangle(
        box(S - 164, 316, S - 108, 708), radius=px(12), fill=TEAM_B
    )

    cx = cy = S / 2

    # Reticle ring.
    ring_outer = 310.0 if compact else 306.0
    ring_width = 68.0 if compact else 54.0
    d.ellipse(
        box(
            cx - ring_outer,
            cy - ring_outer,
            cx + ring_outer,
            cy + ring_outer,
        ),
        outline=TEXT,
        width=px(ring_width),
    )

    # Four cardinal ticks crossing the ring.
    tick_half_w = 35.0 if compact else 29.0
    tick_inner = 248.0 if compact else 240.0
    tick_outer = 400.0 if compact else 398.0
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        x0 = cx + dx * tick_inner
        y0 = cy + dy * tick_inner
        x1 = cx + dx * tick_outer
        y1 = cy + dy * tick_outer
        d.rectangle(
            box(
                min(x0, x1) - (tick_half_w if dx == 0 else 0),
                min(y0, y1) - (tick_half_w if dy == 0 else 0),
                max(x0, x1) + (tick_half_w if dx == 0 else 0),
                max(y0, y1) + (tick_half_w if dy == 0 else 0),
            ),
            fill=TEXT,
        )

    # "C" monogram: thick arc, open to the right.
    c_outer = 204.0
    c_width = 110.0 if compact else 92.0
    d.arc(
        box(cx - c_outer, cy - c_outer, cx + c_outer, cy + c_outer),
        start=42,
        end=318,
        fill=TEXT,
        width=px(c_width),
    )

    # Center dot (blue accent), like a crosshair center.
    dot = 34.0 if compact else 30.0
    d.ellipse(box(cx - dot, cy - dot, cx + dot, cy + dot), fill=TEAM_A)

    return img.resize((S, S), Image.Resampling.LANCZOS)


def render_sizes(
    master: Image.Image, compact: Image.Image
) -> dict[int, Image.Image]:
    out: dict[int, Image.Image] = {}
    for size in PNG_SIZES:
        source = compact if size <= 32 else master
        frame = source.resize((size, size), Image.Resampling.LANCZOS)
        if size <= 32:
            # A light unsharp pass keeps the tiny strokes from going muddy.
            frame = frame.filter(
                ImageFilter.UnsharpMask(radius=0.6, percent=60, threshold=1)
            )
        out[size] = frame
    return out


def build_preview(sizes: dict[int, Image.Image]) -> Image.Image:
    """Contact sheet: every size at 1x on dark and light rows, plus 4x zooms."""
    pad = 24
    dark = (12, 16, 22, 255)
    light = (226, 232, 238, 255)
    small = [16, 24, 32, 48, 64]
    big = [128, 256]
    zoom = 4

    row_small_w = sum(s * zoom for s in small) + pad * (len(small) + 1)
    row_big_w = sum(big) + pad * (len(big) + 1)
    width = max(row_small_w, row_big_w, 900)

    def small_row(y: int, bg: tuple[int, int, int, int]) -> int:
        h = max(small) * zoom
        d.rectangle([0, y, width, y + h + pad * 2 - 8], fill=bg)
        x = pad
        for s in small:
            icon = sizes[s].resize((s * zoom, s * zoom), Image.Resampling.NEAREST)
            img.alpha_composite(icon, (x, y + pad))
            x += s * zoom + pad
        return y + h + pad * 2 - 8

    def big_row(y: int, bg: tuple[int, int, int, int]) -> int:
        h = max(big)
        d.rectangle([0, y, width, y + h + pad * 2 - 8], fill=bg)
        x = pad
        for s in big:
            img.alpha_composite(sizes[s], (x, y + pad))
            x += s + pad
        return y + h + pad * 2 - 8

    height = 2 * 256 + 2 * (64 * zoom) + 4 * pad + 40
    img = Image.new("RGBA", (width, height), dark)
    d = ImageDraw.Draw(img)
    y = 0
    y = big_row(y, dark)
    y = big_row(y, light)
    y = small_row(y, dark)
    y = small_row(y, light)
    return img.crop((0, 0, width, y))


def main() -> None:
    master = render_master(compact=False)
    compact = render_master(compact=True)
    sizes = render_sizes(master, compact)

    sizes[512].save(HERE / "chudhud-512.png", "PNG", optimize=True)
    sizes[256].save(HERE / "chudhud-256.png", "PNG", optimize=True)

    ico_frames = [sizes[s] for s in ICO_SIZES]
    sizes[256].save(
        HERE / "chudhud.ico",
        format="ICO",
        sizes=[(s, s) for s in ICO_SIZES],
        append_images=ico_frames[:-1],
    )

    build_preview(sizes).save(HERE / "preview-sizes.png", "PNG", optimize=True)

    for name in ("chudhud-512.png", "chudhud-256.png", "chudhud.ico", "preview-sizes.png"):
        path = HERE / name
        print(f"wrote {path.name}: {path.stat().st_size} bytes")


if __name__ == "__main__":
    main()
