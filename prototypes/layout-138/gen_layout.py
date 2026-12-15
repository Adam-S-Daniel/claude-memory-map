# Generates the proposed-layout wireframe for issue 138 as a theme-aware SVG.
import html
import os
from pathlib import Path

SETUP = os.environ.get('SETUP') == '1'
W = 1240
out = []
def esc(s): return html.escape(s, quote=True)
def rect(x,y,w,h,cls,rx=8, extra=''):
    out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" class="{cls}" {extra}/>')
def text(x,y,s,cls='t',anchor='start', extra=''):
    out.append(f'<text x="{x}" y="{y}" class="{cls}" text-anchor="{anchor}" {extra}>{esc(s)}</text>')
def tw(s, px=6.4): return len(s)*px
def line(x1,y1,x2,y2,dash=False, arrow=True):
    d = ' stroke-dasharray="5 4"' if dash else ''
    m = ' marker-end="url(#ah)"' if arrow else ''
    out.append(f'<path d="M{x1},{y1} L{x2},{y2}" class="arr" fill="none"{d}{m}/>')

BOTH = '\u270e'; OUTG = '\u270e'
GLYPH = {'memory read/edit tool':BOTH,'memory MCP server':BOTH,'project files':BOTH,'auto memory files':BOTH,
         'team memory folder':BOTH,'repo CLAUDE.md':BOTH,'AGENTS.md *':BOTH,'AGENTS.md (imported)':BOTH,'post-turn memory':OUTG}
def chips(x, y, w, items, draw=True):
    """items: (label, observed:bool). Wraps inside width w. Returns bottom y."""
    if not items: return y
    cx, cy = x, y
    for it in items:
        lab, obs = it[0], it[1]
        g = it[2] if len(it) > 2 else GLYPH.get(lab, '')
        lab = (lab + ' ' + g) if g else lab
        if obs == 2: lab = '\u2699 ' + lab
        cw = tw(lab, 6.7) + 18
        if cx + cw > x + w and cx > x:
            cx, cy = x, cy + 26
        g_cls = {1:'c-teal',0:'c-gray',2:'c-pink'}[obs]
        if draw: out.append(f'<g class="{g_cls}"><rect x="{cx}" y="{cy}" width="{cw:.0f}" height="20" rx="10"' + ('' if obs else ' stroke-dasharray="3 3"') + '/>')
        if draw: out.append(f'<text x="{cx+cw/2:.0f}" y="{cy+14}" class="ts" text-anchor="middle">{esc(lab)}</text></g>')
        cx += cw + 6
    return cy + 20

def card(x,y,w,label,new=False, sub=None):
    h = 26 if not sub else 40
    rect(x,y,w,h,'c-gray',rx=6)
    text(x+8,y+17,label,'ts')
    if sub: text(x+8,y+32,sub,'ts')
    if new:
        nx = x + w - 40
        out.append(f'<g class="c-gray"><rect x="{nx}" y="{y+5}" width="34" height="16" rx="8"/><text x="{nx+17}" y="{y+17}" class="ts" text-anchor="middle">NEW</text></g>')
    return y + h + 6


W = 1240
O = 1
text(20, 26, 'Every box picked. Columns: what runs the session, and where. Bands: when the session reads or writes it.', 'th')
tx = 880
rect(tx, 8, 340, 26, 'c-gray', rx=13)
on = 1 if SETUP else 0
out.append(f'<g class="c-teal"><rect x="{tx+3+on*168}" y="11" width="166" height="20" rx="10"/></g>')
text(tx+86, 25, 'Claude as shipped', 'ts', anchor='middle'); text(tx+254, 25, 'With my setup', 'ts', anchor='middle')
top = 40
out.append('<g class="c-blue">'); rect(20, top, 600, 52, 'c-blue'); out.append('</g>')
text(34, top+21, 'On your account: Your memory · past chats · Instructions for Claude · Duet notes', 'th')
text(34, top+40, 'stores unchanged; their arrows to the columns as today', 'ts')
out.append('<g class="c-blue">'); rect(640, top, 580, 52, 'c-blue'); out.append('</g>')
text(654, top+21, 'Kept with a project on claude.ai: memory · instructions · files', 'th')
text(654, top+40, 'new-version projects; classic projects not yet moved keep theirs here too', 'ts')

SH = 0
if SETUP:
    SH = 104
    sy = 104
    out.append('<g class="c-pink">'); rect(20, sy, 1200, 88, 'c-pink', extra='fill-opacity="0.35"'); out.append('</g>')
    text(34, sy+20, 'Your setup: the self-improvement system', 'th')
    text(34, sy+37, 'skills-evals measures each one; keeps, edits or removes it; changes ship to every session', 'ts')
    bx = 34
    for lab, sub in [('Git hooks', 'fleet hooks in every repo'), ('Skills registry', 'adam-agentskills, skills.lock'),
                     ('Fleet guidance', '_agent-guidance base.md'), ('Repo stub', 'AGENTS.md + @AGENTS.md import'),
                     ('Startup hooks', 'install the above at start')]:
        out.append('<g class="c-pink">'); rect(bx, sy+46, 222, 36, 'c-pink', rx=6); out.append('</g>')
        text(bx+8, sy+61, lab, 'ts', extra='font-weight="600"'); text(bx+8, sy+76, sub, 'ts')
        bx += 236
gy = 118 + SH
for x, w, lab, sub in [(20, 620, 'Runs in Anthropic’s cloud', 'you reach it through claude.ai, the mobile and desktop apps, or the CLI'),
                       (654, 566, 'Runs on your computer', 'the Claude Code setup on that machine')]:
    out.append(f'<path d="M{x},{gy+8} L{x+w},{gy+8}" class="arr" fill="none" stroke-width="2"/>')
    text(x, gy, lab, 'th'); text(x + tw(lab, 7.6) + 14, gy, sub, 'ts')

colY = 140 + SH
COLS = [
  (20, 196, 'c-blue',   'Chat and tasks', ['conversations on claude.ai'],
     ['Chats (standalone)', 'Classic project chats', 'Tasks in the cloud']),
  (224, 200, 'c-purple', 'Projects and Duet', ['the coordinator and Duet', 'no repo checkout of their own'],
     ['Project conversation', ('Duet: your chat with it', True), ('Duet: work on its own', False, 'threads and scheduled runs')]),
  (432, 208, 'c-purple', 'Claude Code', ['in a fresh cloud sandbox', 'from web · iOS · desktop · CLI'],
     ['Code on the web', 'Scheduled tasks (routines)', 'Project threads (cloud)']),
  (654, 180, 'c-green', 'Claude Code', ['on WSL'],
     ['CLI · VS Code', 'Desktop app (Code)', ('scripted CLI', True), 'Project thread on device', ('↳ subagents', True)]),
  (846, 180, 'c-coral', 'Claude Code', ['on Windows'],
     ['CLI · VS Code', 'Desktop app (Code)', 'Tasks on your computer', 'Project thread on device', ('↳ subagents', True)]),
  (1038, 182, 'c-gray', 'Claude Code', ['on a Mac', 'docs only, no data yet'],
     ['CLI · VS Code', 'Desktop app']),
]
for x, w, cls, t, subs, cards in COLS:
    out.append(f'<g class="{cls}">'); rect(x, colY, w, '__COLH__', cls, rx=10, extra='fill-opacity="0.35"'); out.append('</g>')
    text(x+10, colY+20, t, 'th')
    for i, sline in enumerate(subs): text(x+10, colY+37+15*i, sline, 'ts')
    y = colY + 46 + 15*len(subs)
    for c in cards:
        if isinstance(c, tuple):
            y = card(x+8, y, w-16, c[0], new=c[1], sub=(c[2] if len(c) > 2 else None))
        else:
            y = card(x+8, y, w-16, c)

# Remote Control band across the three computer columns
ry = colY + 222
rect(664, ry, 546, 58, 'c-amber', rx=6)
text(674, ry+16, 'Remote Control: started from a Projects thread (\u201cWork locally\u201d), claude.ai/code or the phone app.', 'ts')
text(674, ry+32, 'Needs the desktop app\u2019s \u201cstart sessions here\u201d switch or claude remote-control running here.', 'ts')
text(674, ry+48, 'It runs here, with this machine\u2019s memory. Duet: not documented, not seen.', 'ts')

R = 2
def setup(*items): return list(items) if SETUP else []
STRIPS = [
 (26, 186, {'start':[('your memory',O),('Instructions for Claude',O),('MCP instructions',O)] + setup(('startup hook output',R)),
            'during':[('memory read/edit tool',O),('search of your past chats',O),('search of project files',O)] + setup(('repo AGENTS.md',R)),
            'after':[('post-turn memory',O)]}),
 (230, 190, {'start':[('session context',O),('project instructions',O),('project memory',O),('memory path prefixes',O),('skills listing',O),('MCP instructions',O),('recent chat (routines)',O)],
            'during':[('memory MCP server',O),('project files',O)],
            'after':[('post-turn memory',O)]}),
 (440, 194, {'start':[('repo CLAUDE.md',O)] + ([('AGENTS.md (imported)',R)] if SETUP else [('AGENTS.md *',0)]) + [('skills listing',O),('MCP instructions',O),('project instructions',O),('project memory',O)]
            + setup(('fleet guidance',R),('your skills',R),('startup hook output',R)),
            'during':setup(('git hook messages',R)) + [('nested CLAUDE.md',O),('auto memory files',O),('team memory folder',O),('memory MCP server',O),('project files',O)],
            'after':[]}),
 (662, 166, {'start':[('user CLAUDE.md',O,BOTH),('repo CLAUDE.md',O)] + ([('AGENTS.md (imported)',R)] if SETUP else [('AGENTS.md *',0)]) + [('CLAUDE.local.md',O),('auto memory index',O),('skills listing',O),('MCP instructions',O)]
            + setup(('fleet guidance',R),('your skills',R),('startup hook output',R)),
            'during':setup(('git hook messages',R)) + [('nested CLAUDE.md',O),('auto memory files',O),('team memory folder',O)],
            'after':setup(('Stop hook checks',R))}),
 (854, 166, {'start':[('user CLAUDE.md',O),('repo CLAUDE.md',O)] + ([('AGENTS.md (imported)',R)] if SETUP else [('AGENTS.md *',0)]) + [('CLAUDE.local.md',0),('auto memory index',O),('skills listing',O),('MCP instructions',O),('task memory rules',O)]
            + setup(('fleet guidance',R),('your skills',R),('startup hook output',R)),
            'during':setup(('git hook messages',R)) + [('nested CLAUDE.md',O),('auto memory files',O)],
            'after':setup(('Stop hook checks',R))}),
 (1046, 168, {'start':[('user CLAUDE.md',0),('repo CLAUDE.md',0),('AGENTS.md *',0),('auto memory index',0),('skills listing',0)],
            'during':[('nested CLAUDE.md',0),('auto memory files',0)], 'after':[]}),
]
BANDS = [('start','AT START — before your first message'),
         ('during','DURING THE SESSION — when needed'),
         ('after','AFTER EACH TURN')]
y = colY + 296
for key, lab in BANDS:
    out.append(f'<path d="M20,{y} L1220,{y}" class="arr" fill="none" stroke-dasharray="2 3" opacity="0.6"/>')
    text(30, y+16, lab, 'ts', extra='font-weight="600" letter-spacing="0.5"')
    cy = y + 26
    h = max(chips(x, cy, w, b[key], draw=False) - cy for x, w, b in STRIPS if b[key])
    for x, w, b in STRIPS:
        chips(x, cy, w, b[key])
    y = cy + h + 14
COLH = y - colY - 4
out[:] = [o.replace('__COLH__', str(COLH)) for o in out]
colEnd = colY + COLH

# bottom stores
def biline(x1, y1, x2, y2):
    out.append(f'<path d="M{x1},{y1} L{x2},{y2}" class="arr" fill="none" stroke-width="2"/>')
by = colEnd + 24
for x,w,cls,ug in [(654,132,'c-green',' \u270e'),(846,132,'c-coral',''),(1038,132,'c-gray','')]:
    out.append(f'<g class="{cls}">'); rect(x, by, w, 62, cls); out.append('</g>')
    text(x+8, by+18, '~/.claude', 'th')
    text(x+8, by+36, 'user CLAUDE.md' + ug, 'ts')
    text(x+8, by+52, 'auto memory \u270e', 'ts')
    biline(x+50, colEnd, x+50, by)
ry2 = by + 84
out.append('<g class="c-amber">'); rect(432, ry2, 788, 40, 'c-amber'); out.append('</g>')
text(446, ry2+25, 'Saved with the project\u2019s files (git):  CLAUDE.md \u270e   AGENTS.md * \u270e   nested CLAUDE.md', 'th')
for x in (536, 815, 1007, 1199):
    biline(x, colEnd, x, ry2)
ly = ry2 + 66
out.append(f'<g class="c-teal"><rect x="20" y="{ly}" width="70" height="20" rx="10"/><text x="55" y="{ly+14}" class="ts" text-anchor="middle">chip</text></g>')
text(98, ly+14, 'seen in a real session (data/observed-memory.json)', 'ts')
out.append(f'<g class="c-gray"><rect x="440" y="{ly}" width="70" height="20" rx="10" stroke-dasharray="3 3"/><text x="475" y="{ly+14}" class="ts" text-anchor="middle">chip</text></g>')
text(518, ly+14, 'documented, not seen yet', 'ts')
out.append(f'<g class="c-gray"><rect x="700" y="{ly+2}" width="34" height="16" rx="8"/><text x="717" y="{ly+14}" class="ts" text-anchor="middle">NEW</text></g>')
text(742, ly+14, 'not on today’s map', 'ts')
if SETUP:
    out.append(f'<g class="c-pink"><rect x="900" y="{ly}" width="70" height="20" rx="10"/><text x="935" y="{ly+14}" class="ts" text-anchor="middle">chip</text></g>')
    text(978, ly+14, '\u2699 only because of your setup', 'ts')
text(20, ly+42, '\u270e the session also writes it; no mark: only read. Lines join a column to the stores its sessions use. ' + 'Chips draw no arrows. A chip lights only for the boxes you picked; tap one to see which sessions and what source back it.', 'ts')
text(20, ly+64, '* AGENTS.md is read only when the folder and those above it have no CLAUDE.md, .claude/CLAUDE.md or CLAUDE.local.md (Claude Code v2.1.277+). With a CLAUDE.md, it is read only through an @AGENTS.md import', 'ts')
text(32, ly+82, ('in that CLAUDE.md, or when /config → Project instructions is set to read both.' + (' Your repos import it, so it loads in yours.' if SETUP else '')), 'ts')
H = ly + 96
svg = f'<svg viewBox="0 0 {W} {H}" width="100%" xmlns="http://www.w3.org/2000/svg"><defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" stroke="context-stroke" fill="context-stroke"/></marker></defs>' + ''.join(out) + '</svg>'
# OUT is required: the committed proposed-layout-v16-*.svg files carry metadata this script does not write
if not os.environ.get('OUT'):
    raise SystemExit('set OUT=<path.svg> for the drawing')
Path(os.environ['OUT']).write_text(svg, encoding='utf-8')
print(len(svg))
