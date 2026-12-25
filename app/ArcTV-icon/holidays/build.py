# Сборка значков праздников: ArcTV-icon/holidays/src_*.png → 112×112 PNG → ArcTV-server/app/lib/holiday_png.js
# Запуск: python3 ArcTV-icon/holidays/build.py  (из корня архива; нужен Pillow)
import os, io, base64
from PIL import Image
H = os.path.dirname(os.path.abspath(__file__))
# в архиве сервер — ArcTV-server/app, в репозитории arctv-ha — arctv/app
SRV = [d for d in (os.path.join(H, '..', '..', 'ArcTV-server', 'app'), os.path.join(H, '..', '..', '..', 'arctv', 'app')) if os.path.isdir(d)][0]
OUT = os.path.join(SRV, 'lib', 'holiday_png.js')
SRC = {'tree': '03_christmas_tree', 'snowflake': '01_snowflake', 'star': '02_eight_pointed_star', 'heart': '06_heart',
       'flower': '09_flowers', 'egg': '03_easter_egg', 'kulich': '04_easter_cake_kulich', 'cake': '07_birthday_cake',
       'balloons': '08_balloons', 'gift': '04_gift_box', 'candle': '05_candle', 'pumpkin': '05_pumpkin',
       'trident': '01_trident', 'flag': '02_ukraine_flag', 'palm': '06_palm_tree'}
lines = []
for k, f in SRC.items():
    im = Image.open(os.path.join(H, 'src_' + f + '.png')).convert('RGBA')
    im = im.crop(im.getchannel('A').getbbox()); w, h = im.size; s = max(w, h)
    sq = Image.new('RGBA', (s, s), (0, 0, 0, 0)); sq.paste(im, ((s - w) // 2, (s - h) // 2))
    t = sq.resize((112, 112), Image.LANCZOS)
    t.save(os.path.join(H, k + '.png'))
    b = io.BytesIO(); t.quantize(256, method=Image.FASTOCTREE, dither=Image.FLOYDSTEINBERG).save(b, 'PNG', optimize=True)
    lines.append("  %s: '%s'" % (k, base64.b64encode(b.getvalue()).decode()))
open(OUT, 'w').write("'use strict';\n// Значки праздников PNG 112×112 в base64 (собрано ArcTV-icon/holidays/build.py, 1.0.10). Не править руками.\nmodule.exports = {\n" + ',\n'.join(lines) + "\n};\n")
print('Готово:', OUT, os.path.getsize(OUT), 'байт')
