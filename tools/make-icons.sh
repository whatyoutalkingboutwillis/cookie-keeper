#!/usr/bin/env bash
# A cookie: a disc, a bite out of it, and two chips. One colour, so it is white
# on a dark toolbar and black on a light one.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p icons
python3 - <<'PY'
from PIL import Image, ImageDraw
VARIANTS = {"white": (255, 255, 255, 255), "black": (26, 28, 33, 255)}

def cookie(size, colour):
    s = size * 10
    im = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    pad = s / 7
    # the disc, with a bite taken out of the upper right
    d.ellipse([pad, pad, s - pad, s - pad], fill=colour)
    bite = s / 3.1
    bx, by = s - pad * 0.8, pad * 1.1
    d.ellipse([bx - bite / 2, by - bite / 2, bx + bite / 2, by + bite / 2], fill=(0, 0, 0, 0))
    # chips: holes in the cookie, so punch them out of the disc
    for (cx, cy, r) in ((0.42, 0.4, 0.075), (0.34, 0.66, 0.062), (0.64, 0.62, 0.055)):
        rr = s * r
        d.ellipse([s * cx - rr, s * cy - rr, s * cx + rr, s * cy + rr], fill=(0, 0, 0, 0))
    return im.resize((size, size), Image.LANCZOS)

for name, colour in VARIANTS.items():
    for size in (16, 48, 128):
        cookie(size, colour).save(f"icons/{name}-{size}.png")
print("icons written")
PY
