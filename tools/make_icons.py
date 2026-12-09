"""Generate WordPunch icons (16/48/128) with PIL."""
from PIL import Image, ImageDraw, ImageFont
import os

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "ext", "icons")
S = 512

def gradient(size, top, bottom, diagonal=True):
    img = Image.new("RGBA", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size - 2) if diagonal else y / (size - 1)
            px[x, y] = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
    return img

def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m

def font(size):
    for name in ("ariblk.ttf", "ARIBLK.TTF", "bahnschrift.ttf", "seguibl.ttf", "arialbd.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()

base = gradient(S, (255, 214, 0), (255, 110, 40))
mask = rounded_mask(S, int(S * 0.23))
icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
icon.paste(base, (0, 0), mask)

d = ImageDraw.Draw(icon)
f = font(int(S * 0.62))
text = "W"
bbox = d.textbbox((0, 0), text, font=f)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
pos = ((S - tw) / 2 - bbox[0], (S - th) / 2 - bbox[1] - S * 0.02)
d.text(pos, text, font=f, fill=(26, 18, 6, 255))

# punch spark: three speed dashes on the left edge
for i, (yy, w) in enumerate([(0.30, 0.10), (0.50, 0.14), (0.70, 0.10)]):
    y0 = int(S * yy)
    d.rounded_rectangle([int(S * 0.10), y0, int(S * (0.10 + w)), y0 + int(S * 0.035)],
                        radius=int(S * 0.02), fill=(26, 18, 6, 190))

os.makedirs(OUT, exist_ok=True)
for size in (16, 48, 128):
    icon.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, f"icon{size}.png"))
    print("wrote", os.path.join(OUT, f"icon{size}.png"))
