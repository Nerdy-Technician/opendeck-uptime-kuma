"""Regenerates the plugin icons (gradient tile with a glowing heartbeat line)."""
import os
from PIL import Image, ImageDraw, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "dev.nerdytech.uptimekuma.sdPlugin", "icons")

# heartbeat polyline in unit coordinates (0..1)
PTS = [(0.10, 0.56), (0.30, 0.56), (0.40, 0.30), (0.52, 0.80), (0.62, 0.42), (0.68, 0.56), (0.90, 0.56)]
GREEN = (61, 220, 132, 255)
WHITE = (255, 255, 255, 255)


def line_layer(S, color, width):
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    pts = [(x * S, y * S) for x, y in PTS]
    w = max(2, int(S * width))
    d.line(pts, fill=color, width=w, joint="curve")
    r = w // 2
    for x, y in (pts[0], pts[-1]):
        d.ellipse([x - r, y - r, x + r, y + r], fill=color)
    return layer


def tile(size, fg, width, glow=True, bg=True):
    S = size * 4
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    if bg:
        grad = Image.new("RGBA", (S, S))
        gp = grad.load()
        for y in range(S):
            t = y / (S - 1)
            c = (int(44 - 28 * t), int(51 - 31 * t), int(61 - 36 * t), 255)
            for x in range(S):
                gp[x, y] = c
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=255)
        img.paste(grad, (0, 0), mask)
    if glow:
        halo = line_layer(S, fg, width * 1.6).filter(ImageFilter.GaussianBlur(S * 0.035))
        img = Image.alpha_composite(img, halo)
    img = Image.alpha_composite(img, line_layer(S, fg, width))
    return img.resize((size, size), Image.LANCZOS)


def save(name, size, **kw):
    tile(size, **kw).save(os.path.join(OUT, name + ".png"))
    tile(size * 2, **kw).save(os.path.join(OUT, name + "@2x.png"))


save("plugin", 256, fg=GREEN, width=0.075)
save("category", 28, fg=WHITE, width=0.11, glow=False, bg=False)
save("action", 20, fg=WHITE, width=0.12, glow=False, bg=False)
save("key", 72, fg=GREEN, width=0.08)
