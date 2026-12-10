"""허브 목록의 작은 미리보기 그림을 만든다.

    python -I tools/thumbs.py            # 그림이 없는 항목만
    python -I tools/thumbs.py --all      # 전부 다시
    python -I tools/thumbs.py nukki/ research/menhera/   # 고른 주소만 다시

index.html의 url:'...' 마다 thumbs/<이름>.webp(240x150, 16:10)를 만든다.
이름 규칙은 index.html의 thumb()와 같다: 앞의 https:// 와 끝의 / 와 .html 을 떼고,
영문, 숫자, . _ - 이외의 글자 묶음은 -- 로 바꾼다 (예: cell-biology-midterm-quiz/essay.html
-> cell-biology-midterm-quiz--essay.webp).
연구 논문(research/<slug>/)은 연구 사이트의 cover.webp 윗부분을 쓰고, 나머지는 배포된
사이트를 1024x640 화면으로 찍는다(Playwright가 받아 둔 chrome-headless-shell 사용).
"""
import concurrent.futures as cf
import glob
import io
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import urllib.request

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / 'thumbs'
SITE = 'https://sunlitkoreakorea.github.io/'
SIZE = (240, 150)
VIEW = (1024, 640)
# 처음 화면이 비어 있는 사이트는 예시를 띄우는 주소로 찍는다(그림 이름은 원래 주소로)
QUERY = {'exam-timetable/': '?preview', 'final-score-calc/': '?preview', 'early-round/': '?preview', 'gpa-calc/': '?preview'}


def name(url):
    u = re.sub(r'^https?://', '', url)
    u = re.sub(r'/+$', '', u)
    u = re.sub(r'\.html?$', '', u)
    return re.sub(r'[^A-Za-z0-9._-]+', '--', u) + '.webp'


def chrome():
    base = os.path.join(os.environ.get('LOCALAPPDATA', ''), 'ms-playwright')
    hits = sorted(glob.glob(os.path.join(base, 'chromium_headless_shell-*', '*', 'chrome-headless-shell.exe')))
    if not hits:
        sys.exit('chrome-headless-shell 을 찾지 못함 (npx playwright install chromium-headless-shell)')
    return hits[-1]


def fit(img):
    img = img.convert('RGB')
    w, h = img.size
    want = SIZE[0] / SIZE[1]
    if w / h > want:
        nw = round(h * want)
        img = img.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    else:
        img = img.crop((0, 0, w, round(w / want)))
    return img.resize(SIZE, Image.LANCZOS)


def shoot(url):
    full = (url if re.match(r'^https?://', url) else SITE + url) + QUERY.get(url, '')
    m = re.match(r'^research/([^/]+)/$', url)
    if m:
        with urllib.request.urlopen(SITE + 'research/' + m.group(1) + '/cover.webp', timeout=30) as r:
            return fit(Image.open(io.BytesIO(r.read())))
    with tempfile.TemporaryDirectory() as tmp:
        png = os.path.join(tmp, 's.png')
        subprocess.run([
            chrome(), '--headless', '--hide-scrollbars', '--force-device-scale-factor=1',
            '--user-data-dir=' + os.path.join(tmp, 'p'), '--no-first-run', '--mute-audio',
            '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
            '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
            '--window-size=%d,%d' % VIEW, '--virtual-time-budget=12000',
            '--screenshot=' + png, full,
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
        return fit(Image.open(png))


def main(args):
    src = (ROOT / 'index.html').read_text(encoding='utf-8')
    urls = list(dict.fromkeys(re.findall(r"url:'([^']+)'", src)))
    pick = [a for a in args if not a.startswith('--')]
    if pick:
        todo = [u for u in urls if u in pick]
        missing = set(pick) - set(todo)
        if missing:
            sys.exit('index.html에 없는 주소: ' + ', '.join(sorted(missing)))
    elif '--all' in args:
        todo = urls
    else:
        todo = [u for u in urls if not (OUT / name(u)).exists()]
    OUT.mkdir(exist_ok=True)

    def one(u):
        img = shoot(u)
        img.save(OUT / name(u), 'WEBP', quality=82, method=6)
        return u

    with cf.ThreadPoolExecutor(4) as ex:
        futs = {ex.submit(one, u): u for u in todo}
        for f in cf.as_completed(futs):
            u = futs[f]
            try:
                f.result()
                print('ok  ', u, '->', name(u))
            except Exception as e:  # noqa: BLE001
                print('FAIL', u, e)
    keep = {name(u) for u in urls}
    extra = sorted(p.name for p in OUT.glob('*.webp') if p.name not in keep)
    if extra:
        print('index.html에 없는 그림(지워도 됨):', ', '.join(extra))


if __name__ == '__main__':
    main(sys.argv[1:])
