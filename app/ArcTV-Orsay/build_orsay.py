#!/usr/bin/env python3
# Сборка ArcTV для Orsay: код Tizen (../ArcTV) + слой Orsay (эта папка) → ArcTV_Orsay_<версия>.zip
# Запуск: python build_orsay.py   (из папки ArcTV-Orsay; рядом должна лежать папка ArcTV)
import os, re, shutil, sys, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
TIZEN = os.path.join(HERE, '..', 'ArcTV')
OUT = os.path.join(HERE, 'build')

def rd(p): return open(p, encoding='utf-8').read()
def wr(p, s):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, 'w', encoding='utf-8', newline='\n').write(s)

ver = re.search(r"VERSION:\s*'([\d.]+)'", rd(os.path.join(TIZEN, 'js', 'server.js'))).group(1)
if os.path.isdir(OUT): shutil.rmtree(OUT)
os.makedirs(OUT)

# index.html Tizen → Orsay
html = rd(os.path.join(TIZEN, 'index.html'))
def sub(old, new):
    global html
    if old not in html: sys.exit('В index.html Tizen не найдено: ' + old)
    html = html.replace(old, new, 1)
sub('<script src="$WEBAPIS/webapis/webapis.js"></script>',
    '<script type="text/javascript" src="$MANAGER_WIDGET/Common/API/Widget.js"></script>\n'
    '<script type="text/javascript" src="$MANAGER_WIDGET/Common/API/TVKeyValue.js"></script>\n'
    '<script type="text/javascript" src="$MANAGER_WIDGET/Common/API/Plugin.js"></script>')
sub('<link rel="stylesheet" href="css/style.css">',
    '<link rel="stylesheet" href="css/style.css">\n<link rel="stylesheet" href="css/orsay.css">')
sub('<object id="av-player" type="application/avplayer"></object>',
    '<object id="pluginSef" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-SEF"></object>\n'
    '<object id="pluginObjectNNavi" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-NNAVI"></object>\n'
    '<object id="pluginObjectTVMW" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-TVMW"></object>\n'
    '<object id="pluginObjectAppCommon" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-APPCOMMON"></object>\n'
    '<object id="pluginAudio" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-AUDIO"></object>\n'
    '<object id="pluginTV" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-TV"></object>\n'
    '<object id="pluginNetwork" class="orsay-plugin" classid="clsid:SAMSUNG-INFOLINK-NETWORK"></object>\n'
    '<a href="javascript:void(0);" id="orsay-anchor"></a>')
sub('<script src="js/main.js"></script>', '<script src="js/main.js"></script>\n<script src="js/orsay.js"></script>')
html = html.replace('<title>Наталкин Кинозал</title>', '<title>Наталкин Кинозал</title>\n<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">', 1)
wr(os.path.join(OUT, 'index.html'), html)

for f in os.listdir(os.path.join(TIZEN, 'js')):
    if f.endswith('.js'):
        os.makedirs(os.path.join(OUT, 'js'), exist_ok=True)
        shutil.copy(os.path.join(TIZEN, 'js', f), os.path.join(OUT, 'js', f))
os.makedirs(os.path.join(OUT, 'css'), exist_ok=True)
shutil.copy(os.path.join(TIZEN, 'css', 'style.css'), os.path.join(OUT, 'css', 'style.css'))
shutil.copy(os.path.join(HERE, 'css', 'orsay.css'), os.path.join(OUT, 'css', 'orsay.css'))
shutil.copy(os.path.join(HERE, 'js', 'orsay.js'), os.path.join(OUT, 'js', 'orsay.js'))
shutil.copytree(os.path.join(HERE, 'icon'), os.path.join(OUT, 'icon'))
shutil.copy(os.path.join(HERE, 'widget.info'), os.path.join(OUT, 'widget.info'))
wr(os.path.join(OUT, 'config.xml'), rd(os.path.join(HERE, 'config.xml')).replace('@VER@', ver))

# в папке остаётся только последняя версия виджета
for f in os.listdir(HERE):
    if re.match(r'ArcTV_Orsay(_[\d.]+)?\.zip$', f): os.remove(os.path.join(HERE, f))
# версия в имени обязательна: программа-сервер виджетов на ПК без неё отдаёт телевизору старый файл (проверено 30.10)
zp = os.path.join(HERE, 'ArcTV_Orsay_%s.zip' % ver)
with zipfile.ZipFile(zp, 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(OUT):
        for f in sorted(files):
            full = os.path.join(root, f)
            z.write(full, os.path.relpath(full, OUT).replace(os.sep, '/'))
print('Готово:', zp, os.path.getsize(zp), 'байт, версия', ver)
