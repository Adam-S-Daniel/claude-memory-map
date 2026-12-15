#!/usr/bin/env python3
"""Generate the static Mermaid suite from the picker's own compose() (single source of truth).

The JS generator lives in build_picker2.py (JS_GENERATOR); its text comes from data/model.json. Each suite file is compose()
run in Node for a fixed selection, so the suite can never drift from the interactive map.
"""
import json
import re
import subprocess
from pathlib import Path

from build_picker2 import model_js

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent

CHAT = ['ch_standalone', 'ch_project', 'duet']
PROJECTS = ['pj_coord', 'pj_thread_cloud', 'pj_thread_local']
TASKS = ['cw_remote_project', 'cw_remote_noproj', 'cw_local_project', 'cw_local_noproj']
MAC = ['mac_app_local', 'mac_app_web', 'mac_cli', 'mac_vscode']
WIN = ['win_app_local', 'win_app_web', 'win_app_rc_wsl', 'win_cli_native',
       'win_cli_wsl', 'win_vscode_wsl', 'win_vscode_local']
CODE_ALL = MAC + WIN + ['code_web']

# file name -> (title, selected ids). The file list below is the whole suite.
SUITE: dict[str, tuple[str, list[str]]] = {
    'chat': ('chat only', CHAT),
    'claude-code-all': ('Claude Code (all platforms)', CODE_ALL),
    'claude-code-mac': ('Claude Code (Mac)', MAC + ['code_web']),
    'claude-code-windows': ('Claude Code (Windows, incl. WSL)', WIN + ['code_web']),
    'complete-all': ('complete (all platforms)', CODE_ALL + CHAT + PROJECTS + TASKS),
    'complete-mac': ('complete (Mac)', MAC + ['code_web'] + CHAT + PROJECTS + TASKS),
    'complete-windows': ('complete (Windows, incl. WSL)', WIN + ['code_web'] + CHAT + PROJECTS + TASKS),
    'except-claude-code': ('everything except Claude Code', CHAT + PROJECTS + TASKS),
}

FRONT_MATTER = '''---
title: "Claude memory map — {title}"
config:
  flowchart:
    nodeSpacing: 70
    rankSpacing: 120
---
'''


def extract_generator() -> str:
    source = (HERE / 'build_picker2.py').read_text(encoding='utf-8')
    match = re.search(r"JS_GENERATOR = r'''(.*?)'''", source, re.DOTALL)
    if match is None:
        raise RuntimeError('JS_GENERATOR not found in build_picker2.py')
    return match.group(1)


def compose_all(generator: str) -> dict[str, str]:
    """Run compose() once per suite file in a single Node process."""
    selections = {name: {i: True for i in ids} for name, (_, ids) in SUITE.items()}
    script = (model_js() + generator + '\nconst sels = ' + json.dumps(selections) + ';\n'
              'const out = {};\n'
              'for (const [n, s] of Object.entries(sels)) out[n] = compose(s).code;\n'
              'process.stdout.write(JSON.stringify(out));\n')
    result = subprocess.run(['node', '-'], input=script, capture_output=True,
                            text=True, check=True)
    return json.loads(result.stdout)


def main() -> None:
    out_dir = ROOT / 'suite'
    out_dir.mkdir(exist_ok=True)
    codes = compose_all(extract_generator())
    for name, (title, _) in SUITE.items():
        body = codes[name].rstrip('\n')
        (out_dir / f'{name}.mermaid').write_text(
            FRONT_MATTER.format(title=title) + body + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
