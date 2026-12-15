import base64, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from data import DATA
HERE = os.path.dirname(os.path.abspath(__file__))
F = os.path.join(HERE, '..', 'fonts')
def face(fam, file, weight='normal', style='normal'):
    b = base64.b64encode(open(os.path.join(F, file), 'rb').read()).decode()
    return f"@font-face{{font-family:'{fam}';src:url(data:font/woff2;base64,{b}) format('woff2');font-weight:{weight};font-style:{style};font-display:block}}"
css = '\n'.join([face('MM Sans', 'Carlito-Regular.woff2'), face('MM Sans', 'Carlito-Bold.woff2', 'bold'),
                 face('MM Sans', 'Carlito-Italic.woff2', 'normal', 'italic'), face('MM Serif', 'Caladea-Regular.woff2'),
                 face('MM Serif', 'Caladea-Bold.woff2', 'bold'), face('MM Mono', 'JBMono.woff2'), face('MM Glyphs', 'Glyphs.woff2')])
t = open(os.path.join(HERE, 'template.html')).read()
data = json.dumps(DATA, ensure_ascii=False).replace('</', '<\\/')
out = t.replace('__FONTCSS__', css).replace('__DATA__', data)
dst = sys.argv[1]
open(dst, 'w').write(out)
print(dst, len(out))
