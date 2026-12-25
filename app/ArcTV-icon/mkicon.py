#!/usr/bin/env python3
# Иконки ArcTV из квадратного логотипа (logo_512.png, 1.0.1–1.0.2).
# Запуск: python mkicon.py logo_512.png <папка>   (нужен Pillow: pip install pillow)
# Рисунок — по центру, поля поровну (10 px вокруг рисунка), по бокам — фон самой иконки (цвет левого верхнего угла),
# углы скруглены. Tizen — 640×360 (16:9, как плитка нижней панели Smart Hub; 512×423 там растягивалась по ширине),
# Orsay — 115×95, 106×87, 95×78, 85×70. Имя файла Tizen менять при каждой новой картинке (icon_169.png и т. д.):
# нижняя панель кэширует иконку по имени файла и новую не берёт.
import sys
from PIL import Image, ImageChops, ImageDraw, ImageFilter

src = Image.open(sys.argv[1]).convert('RGB')
out = sys.argv[2]
BG = src.getpixel((0, 0))
SIZES = [('icon_169', 640, 360), ('icon_115', 115, 95), ('icon_106', 106, 87), ('icon_95', 95, 78), ('icon_85', 85, 70)]
PAD = 10


def centered(sq):
    d = ImageChops.difference(sq, Image.new('RGB', sq.size, BG)).convert('L').point(lambda v: 255 if v > 25 else 0)
    x0, y0, x1, y1 = d.getbbox()
    side = max(x1 - x0, y1 - y0) + 2 * PAD
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    s = Image.new('RGB', (int(side), int(side)), BG)
    s.paste(sq, (int(side / 2 - cx), int(side / 2 - cy)))
    return s


def make(s, W, H):
    k = 4                                   # сглаживание углов
    big = Image.new('RGB', (W * k, H * k), BG)
    big.paste(s.resize((H * k, H * k), Image.LANCZOS), ((W * k - H * k) // 2, 0))
    mask = Image.new('L', big.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, W * k - 1, H * k - 1), round(min(W, H * 1.21) * 0.105) * k, fill=255)
    img = big.convert('RGBA')
    img.putalpha(mask)
    img = img.resize((W, H), Image.LANCZOS)
    if W < 200:
        img = img.filter(ImageFilter.UnsharpMask(radius=0.6, percent=60, threshold=2))
    return img


sq = centered(src)
for name, W, H in SIZES:
    make(sq, W, H).save(f'{out}/{name}.png')
print('фон', BG)
