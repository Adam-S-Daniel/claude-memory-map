# Builds the mockup's data from gen_layout.py (layout truth) and the repo's data files.
import contextlib
import io
import json
import os
import runpy
from pathlib import Path

SCR = Path(__file__).resolve().parent
GEN = SCR.parent / 'gen_layout.py'
REPO = SCR.parents[2] / 'data'

def gen(setup: bool) -> dict:
    os.environ['SETUP'] = '1' if setup else '0'
    os.environ['OUT'] = os.devnull  # only the layout lists are needed, not the SVG
    with contextlib.redirect_stdout(io.StringIO()):
        return runpy.run_path(str(GEN))
G0, G1 = gen(False), gen(True)

COL_IDS = ['chat', 'proj', 'cloud', 'wsl', 'win', 'mac']
SIDE = {'chat':'cloud','proj':'cloud','cloud':'cloud','wsl':'computer','win':'computer','mac':'computer'}
TINT = {'chat':'acct','proj':'plum','cloud':'web','wsl':'wsl','win':'win','mac':'mac'}

def card_list(raw):
    out = []
    for c in raw:
        if isinstance(c, tuple):
            out.append({'label': c[0], 'new': bool(c[1]), 'sub': c[2] if len(c) > 2 else None})
        else:
            out.append({'label': c, 'new': False, 'sub': None})
    return out

COLS = []
for cid, (x, w, cls, title, subs, cards) in zip(COL_IDS, G0['COLS']):
    COLS.append({'id': cid, 'side': SIDE[cid], 'tint': TINT[cid], 'title': title, 'subs': subs, 'cards': card_list(cards)})

KIND = {1: 'seen', 0: 'doc', 2: 'setup'}
def strips(G):
    res = {}
    for cid, (x, w, b) in zip(COL_IDS, G['STRIPS']):
        res[cid] = {}
        for band in ('start', 'during', 'after'):
            items = []
            for it in b[band]:
                lab, obs = it[0], it[1]
                glyph = it[2] if len(it) > 2 else G['GLYPH'].get(lab, '')
                items.append({'label': lab, 'kind': KIND[obs], 'writes': bool(glyph)})
            res[cid][band] = items
    return res
STRIPS = {'stock': strips(G0), 'setup': strips(G1)}
BANDS = [{'key': k, 'label': l} for k, l in G0['BANDS']]

# ---- which picker boxes light which card ----
CARD_PICKS = {
 'chat': {'Chats (standalone)': ['ch_standalone'], 'Classic project chats': ['ch_project'],
          'Tasks in the cloud': ['cw_remote_project', 'cw_remote_noproj']},
 'proj': {'Project conversation': ['pj_coord'], 'Duet: your chat with it': ['duet_chat'], 'Duet: work on its own': ['duet_own']},
 'cloud': {'Code on the web': ['code_web', 'mac_app_web', 'win_app_web'], 'Scheduled tasks (routines)': ['routines'],
           'Project threads (cloud)': ['pj_thread_cloud']},
 'wsl': {'CLI · VS Code': ['win_cli_wsl', 'win_vscode_wsl'], 'Desktop app (Code)': ['win_app_rc_wsl'],
         'scripted CLI': ['wsl_scripted'], 'Project thread on device': ['pj_thread_local_wsl'], '↳ subagents': ['subagents']},
 'win': {'CLI · VS Code': ['win_cli_native', 'win_vscode_local'], 'Desktop app (Code)': ['win_app_local'],
         'Tasks on your computer': ['cw_local_project', 'cw_local_noproj'], 'Project thread on device': ['pj_thread_local_win'],
         '↳ subagents': ['subagents']},
 'mac': {'CLI · VS Code': ['mac_cli', 'mac_vscode'], 'Desktop app': ['mac_app_local']},
}
# ---- which observed surface@side backs which card ----
CARD_OBS = {
 'chat': {'Chats (standalone)': ['claude-ai-chat@claude-ai'], 'Classic project chats': ['claude-ai-chat@claude-ai'],
          'Tasks in the cloud': ['claude-ai-task@claude-ai', 'cowork-remote@cloud-sandbox']},
 'proj': {'Project conversation': ['project-coordinator@cloud-ccs', 'project-coordinator@cloud-sandbox'],
          'Duet: your chat with it': ['duet-own-chat@cloud-ccs', 'duet-own-chat@cloud-sandbox'],
          'Duet: work on its own': ['duet@cloud-ccs', 'duet@cloud-sandbox']},
 'cloud': {'Code on the web': ['cloud-from-web@cloud-sandbox', 'cloud-from-ios@cloud-sandbox', 'cloud-from-desktop@cloud-sandbox',
                               'cloud-from-cli@cloud-sandbox', 'cloud-other@cloud-sandbox'],
           'Scheduled tasks (routines)': ['routine@cloud-sandbox'],
           'Project threads (cloud)': ['project-thread@cloud-ccs', 'project-thread@cloud-sandbox']},
 'wsl': {'CLI · VS Code': ['cli@wsl', 'no-entrypoint@wsl'], 'Desktop app (Code)': ['desktop-code@wsl'],
         'scripted CLI': ['entrypoint:sdk-cli@wsl'], 'Project thread on device': ['project-session-on-device@wsl'],
         '↳ subagents': ['subagent@wsl']},
 'win': {'CLI · VS Code': ['cli@windows', 'no-entrypoint@windows'], 'Desktop app (Code)': ['desktop-code@windows'],
         'Tasks on your computer': ['cowork@desktop-app'], 'Project thread on device': ['project-session-on-device@windows'],
         '↳ subagents': ['subagent@windows']},
 'mac': {'CLI · VS Code': [], 'Desktop app': []},
}
RC_OBS = ['cloud-from-cli@remote-control-device', 'cloud-from-desktop@remote-control-device',
          'cloud-from-ios@remote-control-device', 'cloud-from-web@remote-control-device', 'cloud-other@remote-control-device']

KEYS = {
 'your memory': ['chat_memory_snapshot'], 'Instructions for Claude': ['flag:snapshot_preferences', 'user_preferences_block'],
 'MCP instructions': ['att:mcp_instructions_delta'], 'startup hook output': ['session_start_hook_context'],
 'memory read/edit tool': ['chat_memory_edits', 'chat_memory_files'], 'search of your past chats': ['past_chat_search'],
 'search of project files': ['chat_project_knowledge'], 'repo AGENTS.md': ['project_agents_md'],
 'post-turn memory': ['flag:post_turn_memory'], 'session context': ['session_context'],
 'project instructions': ['project_instructions_block'], 'project memory': ['project_memory_block'],
 'memory path prefixes': ['flag:memory_path_prefixes'], 'skills listing': ['skills_listing'],
 'recent chat (routines)': ['flag:routine_reads_recent_conversation'],
 'memory MCP server': ['memory_tool_channel_private', 'memory_tool_account', 'project_memory_tool'],
 'project files': ['project_files'], 'repo CLAUDE.md': ['project_claude_md'], 'AGENTS.md *': ['project_agents_md'],
 'AGENTS.md (imported)': ['project_agents_md'], 'nested CLAUDE.md': ['nested_claude_md'],
 'auto memory files': ['auto_memory_files'], 'auto memory index': ['auto_memory_index'],
 'team memory folder': ['sandbox_team_memory'], 'user CLAUDE.md': ['user_claude_md'], 'CLAUDE.local.md': ['claude_local_md'],
 'task memory rules': ['cowork_memory_rules'], 'fleet guidance': ['session_start_hook_names_claude_md'],
 'your skills': [], 'git hook messages': [], 'Stop hook checks': [],
}
KEY_WORDS = {  # plain words for a store key, shown in the evidence list
}
# Sessions a quoted Anthropic sentence covers even where no transcript shows it: (col, chip) -> [(card, quote id)]
DOC_REACH = {
 ('proj', 'project instructions'): [('Project conversation', 'instructions-to-threads')],
 ('cloud', 'project instructions'): [('Project threads (cloud)', 'instructions-to-threads')],
 ('cloud', 'project memory'): [('Project threads (cloud)', 'thread-reads-memory-index')],
 ('proj', 'project memory'): [('Project conversation', 'coordinator-working-set')],
 ('cloud', 'repo CLAUDE.md'): [('Project threads (cloud)', 'thread-reads-repo-claude-md')],
 ('chat', 'search of your past chats'): [('Classic project chats', 'project-search-scope')],
}
# A chip that belongs to fewer cards than its surface group covers
ONLY = {('chat', 'search of project files'): ['Classic project chats']}
QUOTES = {
 'your memory': ['memory-as-topics', 'cowork-cloud-shared-memory'],
 'Instructions for Claude': ['instructions-every-conversation'],
 'search of your past chats': ['search-reference-toggle', 'project-search-scope'],
 'project memory': ['thread-reads-memory-index', 'coordinator-working-set'],
 'project instructions': ['instructions-to-threads'],
 'repo CLAUDE.md': ['you-write-claude-reads', 'thread-reads-repo-claude-md'],
 'user CLAUDE.md': ['you-write-claude-reads', 'cloud-threads-no-local-setup'],
 'AGENTS.md *': ['agents-md-only-without-claude-md'],
 'AGENTS.md (imported)': ['claude-md-imports-agents-md'],
 'repo AGENTS.md': ['claude-md-imports-agents-md'],
 'auto memory index': ['cloud-threads-no-local-setup'],
 'session context': ['coordinator-working-set'],
 'project files': ['context-tab-files'],
 'memory read/edit tool': ['memory-as-topics'],
 'post-turn memory': ['duet-uses-memory'],
}
WHERE = {
 'your memory': 'your account', 'Instructions for Claude': 'your account', 'search of your past chats': 'your account (past chats)',
 'memory read/edit tool': 'your account', 'post-turn memory': 'your account',
 'project instructions': 'the project on claude.ai', 'project memory': 'the project on claude.ai',
 'project files': 'the project on claude.ai', 'search of project files': 'the project on claude.ai',
 'memory MCP server': 'the project on claude.ai',
 'user CLAUDE.md': '~/.claude on that computer', 'auto memory index': '~/.claude on that computer',
 'auto memory files': '~/.claude on that computer',
 'repo CLAUDE.md': 'the project’s files (git)', 'AGENTS.md *': 'the project’s files (git)',
 'AGENTS.md (imported)': 'the project’s files (git)', 'repo AGENTS.md': 'the project’s files (git)',
 'nested CLAUDE.md': 'the project’s files (git)', 'CLAUDE.local.md': 'the project folder, not committed',
}

obs = json.loads((REPO / 'observed-memory.json').read_text(encoding='utf-8'))
GROUPS = {}
for g in obs['groups']:
    keys = {}
    for k, m in g['stores'].items():
        keys[k] = [x for x in ('loaded', 'read', 'wrote') if m.get(x)]
    for k, v in g['attachment_types'].items():
        if v: keys['att:' + k] = ['loaded']
    for k, v in g['flags'].items():
        if v: keys['flag:' + k] = ['seen']
    GROUPS[g['surface'] + '@' + g['side']] = keys

src = json.loads((REPO / 'sources.json').read_text(encoding='utf-8'))
QUOTE = {}
for s in src['sources']:
    for q in s['quotes']:
        QUOTE[q['id']] = {'text': q['text'], 'url': s['url'], 'backs': q['backs']}
for ids in list(QUOTES.values()) + [[q for _, q in v] for v in DOC_REACH.values()]:
    for q in ids: assert q in QUOTE, q

def reach(cid, label):
    col = next(c for c in COLS if c['id'] == cid)
    keys = KEYS[label]
    out = []
    for card in col['cards']:
        cl = card['label']
        if (cid, label) in ONLY and cl not in ONLY[(cid, label)]: continue
        seen = []
        for gid in CARD_OBS[cid][cl]:
            modes = sorted({m for k in keys for m in GROUPS.get(gid, {}).get(k, [])}, key=['loaded','read','wrote','seen'].index)
            if modes: seen.append({'where': gid, 'modes': modes})
        doc = [q for c2, q in DOC_REACH.get((cid, label), []) if c2 == cl]
        if seen or doc:
            out.append({'card': cl, 'seen': seen, 'quote': doc})
    basis = 'data'
    if not out:
        basis = 'all'
        out = [{'card': c['label'], 'seen': [], 'quote': []} for c in col['cards']
               if not ((cid, label) in ONLY and c['label'] not in ONLY[(cid, label)])]
    return out, basis

REACH = {}
for view in ('stock', 'setup'):
    for cid in COL_IDS:
        for band in STRIPS[view][cid]:
            for ch in STRIPS[view][cid][band]:
                k = cid + '|' + ch['label']
                if k not in REACH:
                    r, basis = reach(cid, ch['label'])
                    REACH[k] = {'cards': r, 'basis': basis}
# seen elsewhere (any group) for a chip with no card in its column
ELSEWHERE = {}
for lab, keys in KEYS.items():
    ELSEWHERE[lab] = sorted(g for g, ks in GROUPS.items() if any(k in ks for k in keys))

model = json.loads((REPO / 'model.json').read_text(encoding='utf-8'))
DATA = {
 'cols': COLS, 'strips': STRIPS, 'bands': BANDS, 'cardPicks': CARD_PICKS, 'cardObs': CARD_OBS, 'rcObs': RC_OBS,
 'reach': REACH, 'quotes': {k: QUOTE[k] for k in sorted({q for v in QUOTES.values() for q in v} | {q for v in DOC_REACH.values() for _, q in v} | {'local-thread-is-claude-code', 'local-thread-no-memory', 'duet-working-notes'})},
 'chipQuotes': QUOTES, 'where': WHERE, 'elsewhere': ELSEWHERE,
 'sessions': model['sessions'], 'storeBrief': model['storeBrief'], 'storeFull': model['storeFull'], 'scopeOf': model['scope'],
}
if __name__ == '__main__':
    for k, v in REACH.items():
        print(f"{k:45s} {v['basis']:4s} " + '; '.join(c['card'] + ('' if c['seen'] else '(q)' if c['quote'] else '(-)') for c in v['cards']))
