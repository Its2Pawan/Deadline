#!/usr/bin/env python3
"""Generate original Leafy button emoji PNGs (128x128, transparent).

Every icon is drawn from primitives here — no copied artwork.
Run: python3 assets/generate_emojis.py   (needs Pillow)
Output: assets/emojis/<name>.png
"""
import math
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(__file__), "emojis")
os.makedirs(OUT, exist_ok=True)
S = 512  # supersample, downscale to 128
W = (255, 255, 255, 255)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

COLORS = {
    "lock": (237, 66, 69), "unlock": (87, 242, 135), "hide": (149, 165, 166),
    "unhide": (88, 101, 242), "kick": (237, 66, 69), "ban": (192, 57, 43),
    "permit": (46, 204, 113), "transfer": (88, 101, 242), "rename": (155, 89, 182),
    "status": (52, 152, 219), "bitrate": (26, 188, 156), "limit": (241, 196, 15),
    "claim": (230, 126, 34), "banlist": (127, 140, 141), "info": (52, 152, 219),
    "refresh": (149, 165, 166), "leaf": (87, 242, 135), "shop": (241, 196, 15),
    "trophy": (243, 156, 18), "afk": (254, 231, 92), "games": (235, 69, 158),
    "help": (88, 101, 242), "drag": (230, 126, 34), "appeal": (237, 66, 69),
    "balance": (46, 204, 113), "panel": (87, 242, 135), "setup": (155, 89, 182),
    "join": (46, 204, 113), "leave": (149, 165, 166), "start": (88, 101, 242),
    "eliminate": (192, 57, 43), "end": (237, 66, 69), "reason": (52, 152, 219),
    "unmute": (87, 242, 135), "denydrag": (237, 66, 69), "home": (149, 165, 166),
}


def canvas(color):
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # rounded tile with a darker bottom band for depth
    d.rounded_rectangle([28, 28, S - 28, S - 28], radius=110, fill=color + (255,))
    d.rounded_rectangle([28, S - 150, S - 28, S - 28], radius=60,
                        fill=tuple(max(0, c - 45) for c in color) + (120,))
    d.rounded_rectangle([28, 28, S - 28, S - 28], radius=110, outline=(255, 255, 255, 90), width=8)
    return img, d


def line(d, pts, w=34, fill=W):
    d.line(pts, fill=fill, width=w, joint="curve")
    for x, y in (pts[0], pts[-1]):
        d.ellipse([x - w // 2, y - w // 2, x + w // 2, y + w // 2], fill=fill)


def text(d, s, size=300, xy=(S // 2, S // 2)):
    f = ImageFont.truetype(FONT, size)
    d.text(xy, s, font=f, fill=W, anchor="mm")


def draw(name, d):
    c = S // 2
    if name in ("lock", "unlock"):
        # shackle
        if name == "lock":
            d.arc([c - 95, 95, c + 95, 300], 180, 360, fill=W, width=42)
            line(d, [(c - 95, 200), (c - 95, 275)]); line(d, [(c + 95, 200), (c + 95, 275)])
        else:
            d.arc([c - 60, 80, c + 130, 285], 180, 330, fill=W, width=42)
            line(d, [(c - 60, 185), (c - 60, 275)])
        d.rounded_rectangle([c - 125, 265, c + 125, 445], radius=36, fill=W)
        d.ellipse([c - 30, 320, c + 30, 380], fill=(60, 60, 60, 255))
        line(d, [(c, 365), (c, 410)], 26, (60, 60, 60, 255))
    elif name in ("hide", "unhide"):
        # eye
        d.polygon([(80, c), (190, c - 105), (322, c - 105), (432, c), (322, c + 105), (190, c + 105)], fill=W)
        d.ellipse([c - 62, c - 62, c + 62, c + 62], fill=(60, 60, 60, 255))
        d.ellipse([c - 24, c - 24, c + 24, c + 24], fill=W)
        if name == "hide":
            line(d, [(105, 405), (407, 107)], 44, (237, 66, 69, 255))
    elif name == "kick":
        # boot kicking right + motion lines
        d.polygon([(150, 110), (255, 110), (255, 300), (400, 345), (400, 420), (150, 420)], fill=W)
        line(d, [(330, 150), (420, 150)], 30); line(d, [(330, 225), (445, 225)], 30)
    elif name == "ban":
        d.ellipse([95, 95, S - 95, S - 95], outline=W, width=52)
        line(d, [(155, 357), (357, 155)], 52)
    elif name == "permit":
        d.polygon([(c, 80), (405, 140), (405, 280), (c, 445), (107, 280), (107, 140)], fill=W)
        line(d, [(180, 260), (238, 325), (340, 195)], 46, (46, 204, 113, 255))
    elif name == "transfer":
        # crown
        d.polygon([(105, 380), (105, 190), (195, 285), (c, 140), (317, 285), (407, 190), (407, 380)], fill=W)
        d.rounded_rectangle([105, 395, 407, 440], radius=20, fill=W)
        for x in (105, c, 407):
            d.ellipse([x - 34, 105 if x == c else 150, x + 34, 173 if x == c else 218], fill=W)
    elif name == "rename":
        line(d, [(140, 375), (350, 165)], 78)
        d.polygon([(330, 95), (420, 185), (355, 215), (300, 160)], fill=W)
        line(d, [(115, 420), (300, 420)], 34)
    elif name == "status":
        d.rounded_rectangle([90, 120, 422, 350], radius=55, fill=W)
        d.polygon([(170, 345), (170, 440), (275, 345)], fill=W)
        for x in (170, c, 342):
            d.ellipse([x - 27, 208, x + 27, 262], fill=(52, 152, 219, 255))
    elif name == "bitrate":
        for i, (y, x) in enumerate([(150, 330), (256, 180), (362, 300)]):
            line(d, [(110, y), (402, y)], 30)
            d.ellipse([x - 42, y - 42, x + 42, y + 42], fill=W)
            d.ellipse([x - 18, y - 18, x + 18, y + 18], fill=(26, 188, 156, 255))
    elif name == "limit":
        for cx, cy, r in [(190, 200, 68), (330, 200, 68)]:
            d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=W)
        d.pieslice([85, 285, 295, 495], 180, 360, fill=W)
        d.pieslice([225, 285, 435, 495], 180, 360, fill=W)
    elif name == "claim":
        line(d, [(165, 440), (165, 90)], 36)
        d.polygon([(165, 95), (400, 155), (165, 235)], fill=W)
    elif name in ("banlist", "reason"):
        for i, y in enumerate([150, 256, 362]):
            d.ellipse([105, y - 20, 145, y + 20], fill=W)
            line(d, [(185, y), (405, y)], 36)
        if name == "banlist":
            line(d, [(360, 105), (430, 175)], 30, (237, 66, 69, 255))
            line(d, [(430, 105), (360, 175)], 30, (237, 66, 69, 255))
    elif name == "info":
        text(d, "i", 340)
    elif name == "refresh":
        d.arc([120, 120, 392, 392], 300, 210, fill=W, width=46)
        d.polygon([(392, 130), (430, 235), (320, 215)], fill=W)
    elif name in ("leaf", "balance"):
        # leaf: parametric pointed-oval, tip top-right, stem bottom-left
        pts = []
        for i in range(41):
            t = i / 40
            x = 130 + 285 * t
            y = 390 - 285 * t - 120 * math.sin(math.pi * t)
            pts.append((x, y))
        for i in range(40, -1, -1):
            t = i / 40
            x = 130 + 285 * t + 120 * math.sin(math.pi * t)
            y = 390 - 285 * t
            pts.append((x, y))
        d.polygon(pts, fill=W)
        line(d, [(145, 380), (400, 125)], 24, (46, 160, 90, 255))
        line(d, [(145, 380), (100, 435)], 30)
    elif name == "shop":
        d.polygon([(95, 140), (160, 140), (205, 330), (395, 330), (430, 190), (175, 190)], fill=W)
        for x in (215, 380):
            d.ellipse([x - 36, 365, x + 36, 437], fill=W)
    elif name == "trophy":
        d.pieslice([140, 85, 372, 330], 0, 180, fill=W)
        d.rectangle([140, 85, 372, 175], fill=W)
        d.arc([70, 110, 185, 260], 90, 270, fill=W, width=36)
        d.arc([327, 110, 442, 260], 270, 90, fill=W, width=36)
        line(d, [(c, 300), (c, 385)], 44)
        d.rounded_rectangle([165, 385, 347, 435], radius=18, fill=W)
    elif name == "afk":
        d.ellipse([120, 85, 420, 425], fill=W)
        d.ellipse([225, 60, 480, 360], fill=COLORS["afk"] + (255,))
        text(d, "z", 150, (385, 130))
    elif name == "games":
        d.rounded_rectangle([70, 165, 442, 375], radius=95, fill=W)
        line(d, [(165, 235), (165, 310)], 34, (235, 69, 158, 255))
        line(d, [(128, 272), (202, 272)], 34, (235, 69, 158, 255))
        for x, y in [(345, 232), (392, 282)]:
            d.ellipse([x - 26, y - 26, x + 26, y + 26], fill=(235, 69, 158, 255))
    elif name == "help":
        text(d, "?", 330)
    elif name == "drag":
        # magnet
        d.arc([140, 90, 372, 330], 180, 360, fill=W, width=86)
        line(d, [(183, 210), (183, 420)], 86); line(d, [(329, 210), (329, 420)], 86)
        d.rectangle([140, 360, 226, 425], fill=(200, 200, 200, 255))
        d.rectangle([286, 360, 372, 425], fill=(200, 200, 200, 255))
    elif name in ("appeal", "unmute"):
        d.polygon([(110, 215), (185, 215), (300, 130), (300, 382), (185, 297), (110, 297)], fill=W)
        if name == "appeal":
            line(d, [(335, 200), (425, 312)], 40, (255, 220, 220, 255))
            line(d, [(425, 200), (335, 312)], 40, (255, 220, 220, 255))
        else:
            d.arc([300, 175, 440, 337], 300, 60, fill=W, width=36)
            d.arc([330, 135, 480, 377], 300, 60, fill=W, width=30)
    elif name == "panel":
        for x in (115, 275):
            for y in (115, 275):
                d.rounded_rectangle([x, y, x + 125, y + 125], radius=30, fill=W)
    elif name == "setup":
        for a in range(0, 360, 45):
            x = c + 150 * math.cos(math.radians(a)); y = c + 150 * math.sin(math.radians(a))
            line(d, [(c, c), (x, y)], 58)
        d.ellipse([c - 115, c - 115, c + 115, c + 115], fill=W)
        d.ellipse([c - 48, c - 48, c + 48, c + 48], fill=(155, 89, 182, 255))
    elif name == "join":
        line(d, [(c, 120), (c, 392)], 62); line(d, [(120, c), (392, c)], 62)
    elif name == "leave":
        line(d, [(120, c), (392, c)], 62)
    elif name == "start":
        d.polygon([(175, 110), (175, 402), (415, c)], fill=W)
    elif name == "eliminate":
        d.ellipse([130, 95, 382, 345], fill=W)
        d.rectangle([195, 320, 317, 415], fill=W)
        for x in (200, 312):
            d.ellipse([x - 38, 195, x + 38, 271], fill=(60, 60, 60, 255))
        line(d, [(225, 360), (225, 410)], 18, (60, 60, 60, 255))
        line(d, [(287, 360), (287, 410)], 18, (60, 60, 60, 255))
    elif name == "end":
        d.rounded_rectangle([125, 125, 387, 387], radius=45, fill=W)
    elif name == "denydrag":
        d.ellipse([95, 95, S - 95, S - 95], outline=W, width=46)
        d.polygon([(190, 215), (250, 215), (335, 150), (335, 362), (250, 297), (190, 297)], fill=W)
        line(d, [(150, 362), (362, 150)], 46)
    elif name == "home":
        d.polygon([(c, 85), (430, 270), (360, 270), (360, 430), (152, 430), (152, 270), (82, 270)], fill=W)
        d.rectangle([222, 320, 290, 430], fill=(149, 165, 166, 255))


def main():
    for name, color in COLORS.items():
        img, d = canvas(color)
        draw(name, d)
        img.resize((128, 128), Image.LANCZOS).save(os.path.join(OUT, f"{name}.png"))
    print(f"generated {len(COLORS)} emojis -> {OUT}")


if __name__ == "__main__":
    main()
