"""Derive WordPunch brand assets from the generated logo source.

Source stays untouched. Derivatives:
  assets/logo/wordpunch-mark-256.png   trimmed + padded square, for in-UI use
  assets/logo/wordpunch-mark-64.png    favicon scale
  ext/icons/icon{16,48,128}.png        extension icons (replaces the PIL placeholder)
"""
from PIL import Image
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "assets", "logo", "wordpunch-logo.png")
ICON_SRC = os.path.join(ROOT, "assets", "logo", "wordpunch-icon.png")
LOGO_DIR = os.path.join(ROOT, "assets", "logo")
ICON_DIR = os.path.join(ROOT, "ext", "icons")


def trimmed_square(img: Image.Image, pad_ratio: float = 0.06) -> Image.Image:
    alpha = img.getchannel("A")
    mask = alpha.point(lambda v: 255 if v > 8 else 0)
    bbox = mask.getbbox()
    if not bbox:
        raise SystemExit("logo has no visible pixels")
    crop = img.crop(bbox)
    side = int(max(crop.width, crop.height) * (1 + pad_ratio * 2))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2), crop)
    return canvas


def save(img: Image.Image, path: str) -> None:
    img.save(path)
    a = img.getchannel("A")
    print(f"{path}  {img.size[0]}x{img.size[1]} alpha={a.getextrema()} bbox={a.point(lambda v: 255 if v > 8 else 0).getbbox()}")


def main() -> None:
    src = Image.open(SRC).convert("RGBA")
    square = trimmed_square(src)

    save(square.resize((256, 256), Image.LANCZOS), os.path.join(LOGO_DIR, "wordpunch-mark-256.png"))
    save(square.resize((64, 64), Image.LANCZOS), os.path.join(LOGO_DIR, "wordpunch-mark-64.png"))

    # the app icon comes from its own 1:1 generation so nothing is letterboxed at 16 px
    icon_square = trimmed_square(Image.open(ICON_SRC).convert("RGBA"), pad_ratio=0.02)
    save(icon_square.resize((256, 256), Image.LANCZOS), os.path.join(LOGO_DIR, "wordpunch-icon-256.png"))
    for size in (16, 48, 128):
        save(icon_square.resize((size, size), Image.LANCZOS), os.path.join(ICON_DIR, f"icon{size}.png"))


if __name__ == "__main__":
    main()
