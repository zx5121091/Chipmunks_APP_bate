from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter


ROOT = Path(__file__).resolve().parents[1]
ASSET_DIR = ROOT / "client" / "assets" / "images" / "ui-redesign"
BG_DIR = ASSET_DIR / "backgrounds"

COLORS = {
    "primary": "#173A5E",
    "accent": "#2F6FDD",
    "success": "#168A67",
    "warning": "#C7862E",
    "error": "#D34B4B",
    "cyan": "#198CA8",
    "muted": "#5F7187",
    "bg_root": "#EEF3F8",
    "bg_card": "#FBFCFE",
    "bg_inset": "#F5F8FB",
    "dark_root": "#07111D",
    "dark_card": "#14283F",
    "dark_inset": "#17314C",
    "border": "#D7E0EA",
}


def hex_to_rgba(value: str, alpha: int = 255) -> tuple[int, int, int, int]:
    value = value.lstrip("#")
    return int(value[0:2], 16), int(value[2:4], 16), int(value[4:6], 16), alpha


def create_background(name: str, size: tuple[int, int], dark: bool = False) -> dict[str, object]:
    width, height = size
    base = COLORS["dark_root"] if dark else COLORS["bg_root"]
    card = COLORS["dark_card"] if dark else COLORS["bg_card"]
    inset = COLORS["dark_inset"] if dark else COLORS["bg_inset"]
    line_color = "#28445F" if dark else "#D7E0EA"

    image = Image.new("RGBA", size, hex_to_rgba(base))
    draw = ImageDraw.Draw(image)

    for y in range(-80, height + 80, 96):
        draw.line([(0, y), (width, y + 160)], fill=hex_to_rgba(line_color, 42 if dark else 70), width=2)

    for x in range(-80, width + 80, 128):
        draw.line([(x, 0), (x + 180, height)], fill=hex_to_rgba(line_color, 28 if dark else 52), width=1)

    for i, (x, y, w, h) in enumerate([
        (72, 140, width - 144, 300),
        (96, 520, width - 192, 220),
        (72, height - 420, width - 144, 280),
    ]):
        overlay = Image.new("RGBA", size, (0, 0, 0, 0))
        overlay_draw = ImageDraw.Draw(overlay)
        overlay_draw.rounded_rectangle(
            (x, y, x + w, y + h),
            radius=40,
            fill=hex_to_rgba(card if i != 1 else inset, 58 if dark else 118),
            outline=hex_to_rgba(line_color, 70 if dark else 120),
            width=2,
        )
        overlay = overlay.filter(ImageFilter.GaussianBlur(radius=0.2))
        image.alpha_composite(overlay)

    path = BG_DIR / f"{name}.png"
    image.convert("RGB").save(path)
    return {
        "name": name,
        "file": str(path.relative_to(ROOT)).replace("\\", "/"),
        "size": list(size),
        "background": "opaque",
        "mode": "dark" if dark else "light",
    }


def main() -> None:
    BG_DIR.mkdir(parents=True, exist_ok=True)

    backgrounds = [
        create_background("bg_workbench_light", (1440, 2560), dark=False),
        create_background("bg_workbench_dark", (1440, 2560), dark=True),
        create_background("bg_scan_panel_light", (1080, 720), dark=False),
        create_background("bg_scan_panel_dark", (1080, 720), dark=True),
    ]

    manifest = {
        "assetSet": "ui-redesign",
        "generatedBy": "scripts/generate_ui_assets.py",
        "designLanguage": "reliable, clear, fast warehouse operations UI",
        "backgrounds": backgrounds,
        "tokens": {
            "primary": COLORS["primary"],
            "accent": COLORS["accent"],
            "success": COLORS["success"],
            "warning": COLORS["warning"],
            "error": COLORS["error"],
            "cyan": COLORS["cyan"],
            "backgroundRoot": COLORS["bg_root"],
            "backgroundCard": COLORS["bg_card"],
        },
    }

    (ASSET_DIR / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(f"Generated {len(icons)} icons and {len(backgrounds)} backgrounds in {ASSET_DIR}")


if __name__ == "__main__":
    main()
