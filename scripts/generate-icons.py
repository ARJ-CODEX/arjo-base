#!/usr/bin/env python3
"""Generate ARJO Base icons: glossy black/red with gold, no white anywhere.
Motif: three stacked encoding layers with binary dots and a gold 64."""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.join(os.path.dirname(__file__), "..")
ASSETS = os.path.join(ROOT, "assets")
SIZES = [48, 64, 128, 256, 512]

BLACK = (18, 8, 7, 255)
RED_DARK = (110, 10, 18, 255)
RED = (214, 31, 44, 255)
RED_LIGHT = (240, 80, 70, 255)
GOLD = (232, 176, 40, 255)
GOLD_LIGHT = (250, 205, 90, 255)
GOLD_DARK = (150, 105, 18, 255)


def font(size):
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def draw_icon(size):
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Rounded-square body, vertical black-to-red gradient.
    body = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    bd = ImageDraw.Draw(body)
    for y in range(s):
        t = y / max(1, s - 1)
        if t < 0.55:
            k = t / 0.55
            color = tuple(int(BLACK[i] + (RED_DARK[i] - BLACK[i]) * k) for i in range(3)) + (255,)
        else:
            k = (t - 0.55) / 0.45
            color = tuple(int(RED_DARK[i] + (RED[i] - RED_DARK[i]) * k) for i in range(3)) + (255,)
        bd.line([(0, y), (s, y)], fill=color)
    mask = Image.new("L", (s, s), 0)
    md = ImageDraw.Draw(mask)
    md.rounded_rectangle([s * 0.04, s * 0.04, s * 0.96, s * 0.96], radius=s * 0.20, fill=255)
    img.paste(body, (0, 0), mask)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([s * 0.04, s * 0.04, s * 0.96, s * 0.96],
                        radius=s * 0.20, outline=GOLD_DARK, width=max(2, int(s * 0.012)))
    # Gloss highlight (red-tinted, never white).
    gloss = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    gd = ImageDraw.Draw(gloss)
    gd.ellipse([-s * 0.25, -s * 0.55, s * 0.85, s * 0.30], fill=RED_LIGHT[:3] + (70,))
    gloss.putalpha(Image.composite(gloss.split()[3], Image.new("L", (s, s), 0), mask))
    img.alpha_composite(gloss)
    d = ImageDraw.Draw(img)

    # Three stacked layers (chevron plates), gold outline, dark fill.
    cx = s / 2
    layer_w = s * 0.62
    layer_h = s * 0.15
    for i, top in enumerate((0.20, 0.335, 0.47)):
        y = s * top
        plate = [(cx - layer_w / 2, y + layer_h / 2), (cx, y),
                 (cx + layer_w / 2, y + layer_h / 2), (cx, y + layer_h)]
        d.polygon(plate, fill=(30, 12, 10, 255), outline=GOLD if i == 0 else GOLD_DARK)
        # Binary dots on each plate.
        dots = 4 - i
        for j in range(dots):
            dx = cx + (j - (dots - 1) / 2) * s * 0.11
            r = s * 0.021
            d.ellipse([dx - r, y + layer_h / 2 - r, dx + r, y + layer_h / 2 + r],
                      fill=GOLD_LIGHT if (j + i) % 2 == 0 else RED_LIGHT)

    # Gold 64 beneath the layers.
    f = font(int(s * 0.30))
    text = "64"
    bbox = d.textbbox((0, 0), text, font=f)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    tx, ty = cx - tw / 2 - bbox[0], s * 0.66 - bbox[1]
    d.text((tx + s * 0.008, ty + s * 0.008), text, font=f, fill=(60, 5, 8, 255))
    d.text((tx, ty), text, font=f, fill=GOLD)

    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(ASSETS, exist_ok=True)
    for size in SIZES:
        icon = draw_icon(size)
        # Hard rule: no white / near-white pixels anywhere in the icon.
        for r, g, b, a in icon.getdata():
            if a > 0 and r > 245 and g > 245 and b > 245:
                raise SystemExit(f"icon-{size}.png contains a near-white pixel")
        path = os.path.join(ASSETS, f"icon-{size}.png")
        icon.save(path)
        print("wrote", path)


if __name__ == "__main__":
    main()
