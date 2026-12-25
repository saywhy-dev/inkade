#!/usr/bin/env python3
"""Derive Inkade's monochrome macOS menu-bar template icon directly from apps/web/public/icon.svg.

Keeps 100% of the canonical 64x64 pixel-art cat + fountain pen nib proportions with zero
hand-redrawn distortion and zero pre-blur:
  - Strips the purple background and floating outer sparkles
  - Keeps only the cat silhouette + angled fountain pen nib (pure black #000000 + binary alpha)
  - Scales 2x nearest-neighbor (114x114) centered inside a 128x128 transparent canvas so
    Tauri's macOS 22pt MAX_ICON_HEIGHT renders it at ~19.6pt optical height with crisp edges.
"""
from __future__ import annotations

import os
import re
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[3]
SVG_SOURCE = REPO_ROOT / "apps/web/public/icon.svg"
TRAY_PNG_OUT = REPO_ROOT / "apps/desktop/src-tauri/icons/tray-icon-template.png"
TRAY_SVG_OUT = REPO_ROOT / "docs/assets/brand-icons/tray-icon-template.svg"

COLOR_ORDER = [
    "#7c30f4",  # 0: royal violet background
    "#060312",  # 1: pixel outline & pupils
    "#242031",  # 2: charcoal cat fur
    "#4e3c6b",  # 3: shadow accent
    "#cf8de3",  # 4: lavender inner ears
    "#fff8ef",  # 5: eyes, nib face, fang
    "#fa6c9c",  # 6: pink blush & blep tongue
    "#6bf2d6",  # 7: mint nib band & sparkles
    "#c9f8ea",  # 8: ice highlight
]


def load_svg_grid(svg_path: Path) -> np.ndarray:
    svg_txt = svg_path.read_text(encoding="utf-8")
    grid = np.zeros((64, 64), dtype=int)
    col_idx = {c: i for i, c in enumerate(COLOR_ORDER)}
    for m in re.finditer(r'<path fill="([^"]+)" d="([^"]+)"', svg_txt):
        ci = col_idx.get(m.group(1).lower())
        if ci is None:
            continue
        for seg in re.finditer(r"M(\d+) (\d+)h(\d+)v1h-\d+z", m.group(2)):
            x, y, w = int(seg.group(1)), int(seg.group(2)), int(seg.group(3))
            grid[y, x : x + w] = ci
    return grid


def keep_largest_components(mask: np.ndarray, count: int = 2) -> np.ndarray:
    """Keep the N largest 8-connected components (cat + fountain pen nib), dropping stray sparkles."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=bool)
    components: list[list[tuple[int, int]]] = []
    for y in range(h):
        for x in range(w):
            if mask[y, x] and not visited[y, x]:
                q: deque[tuple[int, int]] = deque([(y, x)])
                visited[y, x] = True
                comp: list[tuple[int, int]] = []
                while q:
                    cy, cx = q.popleft()
                    comp.append((cy, cx))
                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            if dy == 0 and dx == 0:
                                continue
                            ny, nx = cy + dy, cx + dx
                            if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not visited[ny, nx]:
                                visited[ny, nx] = True
                                q.append((ny, nx))
                components.append(comp)
    components.sort(key=len, reverse=True)
    kept = np.zeros_like(mask)
    for comp in components[:count]:
        for y, x in comp:
            kept[y, x] = True
    return kept


def build_binary_template_grid(grid: np.ndarray) -> np.ndarray:
    # Foreground presence mask (includes nib white face & cat inner cutouts so nib stays 1 connected body)
    any_fg = grid != 0
    main_objects = keep_largest_components(any_fg, count=2)  # 1: cat, 2: fountain pen nib

    # Map semantic layers inside main objects to crisp binary silhouette:
    # Solid ink (255): outline/pupils (1), fur (2), shadow (3), nib collar mint band (7)
    # Transparent cutout (0): bg (0), inner ears (4), eyes/nib face/fang (5), blush/tongue (6), ice (8)
    solid_mask = main_objects & np.isin(grid, [1, 2, 3, 7])

    ys, xs = np.where(solid_mask)
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())
    w, h = x1 - x0 + 1, y1 - y0 + 1
    side = max(w, h)
    sq = np.zeros((side, side), dtype=np.uint8)
    ox = (side - w) // 2
    oy = side - h
    sq[oy : oy + h, ox : ox + w] = (solid_mask[y0 : y1 + 1, x0 : x1 + 1] * 255).astype(np.uint8)
    return sq


def write_tray_svg(sq: np.ndarray, out_path: Path) -> None:
    side = sq.shape[0]
    pad = 3
    vb = side + pad * 2
    segs: list[str] = []
    for y in range(side):
        x = 0
        while x < side:
            if sq[y, x] > 128:
                x0 = x
                while x < side and sq[y, x] > 128:
                    x += 1
                segs.append(f"M{x0 + pad} {y + pad}h{x - x0}v1h-{x - x0}z")
            else:
                x += 1
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" '
        f'width="128" height="128" fill="none" shape-rendering="crispEdges">\n'
        f'  <path fill="#000000" d="{"".join(segs)}" />\n'
        f"</svg>\n"
    )
    out_path.write_text(svg, encoding="utf-8")


def write_tray_png(sq: np.ndarray, out_path: Path) -> None:
    side = sq.shape[0]
    scale = 2
    inner = side * scale
    canvas_size = 128
    assert inner <= canvas_size, f"Expected {inner} <= {canvas_size}"
    rgba = np.zeros((side, side, 4), dtype=np.uint8)
    rgba[:, :, 3] = sq  # pure black RGB (0,0,0) + binary alpha (0 or 255)
    scaled = Image.fromarray(rgba, "RGBA").resize((inner, inner), Image.Resampling.NEAREST)
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    ox = (canvas_size - inner) // 2
    oy = (canvas_size - inner) // 2
    canvas.paste(scaled, (ox, oy))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, optimize=True)


def main() -> None:
    grid = load_svg_grid(SVG_SOURCE)
    sq = build_binary_template_grid(grid)
    write_tray_png(sq, TRAY_PNG_OUT)
    write_tray_svg(sq, TRAY_SVG_OUT)
    print(
        f"Generated {TRAY_PNG_OUT.relative_to(REPO_ROOT)} (128x128, inner {sq.shape[0]*2}x{sq.shape[0]*2}, "
        f"{os.path.getsize(TRAY_PNG_OUT)} bytes) and {TRAY_SVG_OUT.relative_to(REPO_ROOT)} "
        f"({os.path.getsize(TRAY_SVG_OUT)} bytes)"
    )


if __name__ == "__main__":
    main()
