"""Build the issue 138 mockup page: inline the repo's fonts and the mockup data into template.html."""
import base64
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from data import DATA

FONTS = HERE.parents[2] / 'src' / 'fonts'


def face(fam: str, file: str, weight: str = 'normal', style: str = 'normal') -> str:
    b = base64.b64encode((FONTS / file).read_bytes()).decode()
    return (f"@font-face{{font-family:'{fam}';src:url(data:font/woff2;base64,{b}) format('woff2');"
            f"font-weight:{weight};font-style:{style};font-display:block}}")


css = '\n'.join([face('MM Sans', 'Carlito-Regular.woff2'), face('MM Sans', 'Carlito-Bold.woff2', 'bold'),
                 face('MM Sans', 'Carlito-Italic.woff2', 'normal', 'italic'), face('MM Serif', 'Caladea-Regular.woff2'),
                 face('MM Serif', 'Caladea-Bold.woff2', 'bold'), face('MM Mono', 'JetBrainsMono-Regular.woff2'),
                 face('MM Glyphs', 'Glyphs.woff2')])
t = (HERE / 'template.html').read_text(encoding='utf-8')
data = json.dumps(DATA, ensure_ascii=False).replace('</', '<\\/')
out = t.replace('__FONTCSS__', css).replace('__DATA__', data)
dst = Path(sys.argv[1])
dst.write_text(out, encoding='utf-8')
print(dst, len(out))
