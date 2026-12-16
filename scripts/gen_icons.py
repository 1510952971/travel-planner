"""Generate Fluid Travel PWA, iOS apple-touch, and Android launcher icons."""
from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "assets" / "icons"


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    """Render soft-glass sky-blue Fluid Travel compass/plane emblem at 4x supersampling."""
    scale = 4
    w = size * scale
    img = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Background rounded square (or full bleed for Android maskable)
    pad = 0 if maskable else int(w * 0.04)
    radius = 0 if maskable else int(w * 0.23)

    # Vertical sky-blue gradient background
    grad = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(grad)
    top_rgb = (56, 189, 248)   # #38BDF8 sky cyan
    bot_rgb = (37, 99, 235)    # #2563EB azure blue
    for y in range(w):
        t = y / max(1, w - 1)
        r = int(top_rgb[0] * (1 - t) + bot_rgb[0] * t)
        g = int(top_rgb[1] * (1 - t) + bot_rgb[1] * t)
        b = int(top_rgb[2] * (1 - t) + bot_rgb[2] * t)
        gdraw.line([(0, y), (w, y)], fill=(r, g, b, 255))

    mask = Image.new("L", (w, w), 0)
    mdraw = ImageDraw.Draw(mask)
    if radius > 0:
        mdraw.rounded_rectangle([pad, pad, w - pad, w - pad], radius=radius, fill=255)
    else:
        mdraw.rectangle([0, 0, w, w], fill=255)
    img = Image.composite(grad, img, mask)
    draw = ImageDraw.Draw(img)

    # Subtle glass highlight orb in upper-left
    orb = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(orb)
    odraw.ellipse([int(w * 0.05), int(-w * 0.1), int(w * 0.78), int(w * 0.62)], fill=(255, 255, 255, 58))
    orb = Image.composite(orb, Image.new("RGBA", (w, w), (0, 0, 0, 0)), mask)
    img = Image.alpha_composite(img, orb)
    draw = ImageDraw.Draw(img)

    # Glass inner ring (kept inside maskable 66% safe zone when maskable=True)
    ring_margin = int(w * (0.24 if maskable else 0.19))
    ring_w = max(2, int(w * 0.032))
    draw.ellipse(
        [ring_margin, ring_margin, w - ring_margin, w - ring_margin],
        outline=(255, 255, 255, 225),
        width=ring_w,
    )

    # Stylized paper-plane / compass needle pointing top-right
    cx, cy = w * 0.5, w * 0.5
    s = w * (0.23 if maskable else 0.27)
    tip = (cx + s * 0.92, cy - s * 0.92)
    left_wing = (cx - s * 0.95, cy - s * 0.12)
    tail = (cx - s * 0.18, cy + s * 0.18)
    bot_wing = (cx + s * 0.12, cy + s * 0.95)
    draw.polygon([tip, left_wing, tail, bot_wing], fill=(255, 255, 255, 245))
    # Subtle fold shadow on lower half of emblem
    draw.polygon([tip, tail, bot_wing], fill=(219, 234, 254, 245))

    return img.resize((size, size), Image.Resampling.LANCZOS)


def draw_foreground(size: int) -> Image.Image:
    """Transparent-background foreground layer centered inside Android adaptive safe zone."""
    scale = 4
    w = size * scale
    img = Image.new("RGBA", (w, w), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    ring_margin = int(w * 0.27)
    ring_w = max(2, int(w * 0.028))
    draw.ellipse(
        [ring_margin, ring_margin, w - ring_margin, w - ring_margin],
        outline=(255, 255, 255, 230),
        width=ring_w,
    )
    cx, cy = w * 0.5, w * 0.5
    s = w * 0.21
    tip = (cx + s * 0.92, cy - s * 0.92)
    left_wing = (cx - s * 0.95, cy - s * 0.12)
    tail = (cx - s * 0.18, cy + s * 0.18)
    bot_wing = (cx + s * 0.12, cy + s * 0.95)
    draw.polygon([tip, left_wing, tail, bot_wing], fill=(255, 255, 255, 245))
    draw.polygon([tip, tail, bot_wing], fill=(219, 234, 254, 245))
    return img.resize((size, size), Image.Resampling.LANCZOS)


def draw_round_icon(size: int) -> Image.Image:
    base = draw_icon(size, maskable=True).convert("RGBA")
    circle = Image.new("L", (size, size), 0)
    ImageDraw.Draw(circle).ellipse([0, 0, size - 1, size - 1], fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(base, (0, 0), circle)
    return out


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    draw_icon(192, maskable=False).save(OUT_DIR / "icon-192.png", format="PNG")
    draw_icon(512, maskable=False).save(OUT_DIR / "icon-512.png", format="PNG")
    draw_icon(512, maskable=True).save(OUT_DIR / "icon-maskable-512.png", format="PNG")
    draw_icon(180, maskable=False).save(OUT_DIR / "apple-touch-icon.png", format="PNG")
    # Refresh multi-size app-icon.ico cleanly with the same emblem
    ico_base = draw_icon(256, maskable=False)
    ico_base.save(
        ROOT / "assets" / "app-icon.ico",
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
    )

    # Populate Android mipmap icons if Capacitor android/ directory exists
    res_dir = ROOT / "android" / "app" / "src" / "main" / "res"
    if res_dir.is_dir():
        densities = {
            "mipmap-mdpi": (48, 108),
            "mipmap-hdpi": (72, 162),
            "mipmap-xhdpi": (96, 216),
            "mipmap-xxhdpi": (144, 324),
            "mipmap-xxxhdpi": (192, 432),
        }
        for folder, (icon_px, fg_px) in densities.items():
            d = res_dir / folder
            if d.is_dir():
                draw_icon(icon_px, maskable=False).save(d / "ic_launcher.png", format="PNG")
                draw_round_icon(icon_px).save(d / "ic_launcher_round.png", format="PNG")
                draw_foreground(fg_px).save(d / "ic_launcher_foreground.png", format="PNG")

    print(f"Icons generated in {OUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
