#!/usr/bin/env python3
"""Build the interactive memory-map picker v2: checkbox tree -> runtime-composed Mermaid chart.

This module now exists solely to hold JS_GENERATOR — the single canonical source of the
Mermaid block generator (compose()). build_picker3.py extracts the JS_GENERATOR string at
build time; nothing executes this file directly.
"""

JS_GENERATOR = r'''
// ---------- canonical text blocks (single source of truth) ----------
const Q = '&quot;';
const NODES = {
  C1:  `C1["Chats not inside a Project\n  (${Q}standalone${Q} chats)"]`,
  C2:  `C2["Chats inside a Project"]`,
  S2:  `S2["Your memory — topics Claude saves as you chat\n  (Settings → Your Claude → Manage ·\n  the ${Q}Generate memory from chats${Q} toggle)"]`,
  CH:  `CH["Your past chats — searched when you ask\n  (the ${Q}Search and reference chats${Q} toggle ·\n  it also controls Claude Duet's search)"]`,
  S3:  `S3["Project memory — one per project\n  (a classic project is the same project\n  in chat and in tasks · on your account)"]`,
  PRF: `PRF["Instructions for Claude — Settings → Your Claude\n  (older layout: Settings → Account)\n  (preferences that apply to every conversation ·\n  Cowork's Global instructions setting is now part of it)"]`,
  SET: `SET["Settings → Your Claude — ${Q}Your memory${Q}\n(${Q}Manage${Q} lists your topics · Pause or Reset memory ·\nolder layout: Settings → Memory)"]`,
  DU:  `DU["Claude Duet"]`,
  DN:  `DN["Duet's working notes\n  (kept by Duet · they don't appear in Settings)"]`,
  PJC: `PJC["The project conversation\n  (the Project coordinator)"]`,
  PTC: `PTC["Threads in the cloud\n  (each a separate cloud session)"]`,
  PTL: `PTL["Threads on your computer\n  (a Claude Code session in a folder there,\n  connected through Remote Control)"]`,
  PJM: `PJM["Project memory — notes Claude keeps\n  about the project, stored as files\n  (a MEMORY.md index + files opened when needed ·\n  Project settings → Memory)"]`,
  PJI: `PJI["Project instructions\n  (Project settings → General ·\n  up to 16,000 characters)"]`,
  PJF: `PJF["Project files — the Context tab\n  (files you add + files threads produce)"]`,
  MAPP:`MAPP["Claude Desktop app__MAPP_SUFFIX__"]`,
  K6:  `K6["CLI on Mac — Terminal"]`,
  K7:  `K7["VS Code with the\nClaude Code extension — Mac"]`,
  WAPP:`WAPP["Claude Desktop app__WAPP_SUFFIX__"]`,
  K4:  `K4["CLI in Windows — native"]`,
  K5:  `K5["VS Code with the\nClaude Code extension —\nlocal (not WSL)"]`,
  KW:  `KW["CLI in WSL"]`,
  KV:  `KV["VS Code on Windows,\nconnected to WSL\n(the ${Q}WSL${Q} extension,\nformerly ${Q}Remote - WSL${Q})"]`,
  C5:  `C5["Claude Code on the web (cloud sessions)\n(fresh cloud sandbox per task)"]`,
  C6R: `C6R["Task inside a project"]`,
  C7R: `C7R["Task outside a project\n  (your memory only, no project memory)"]`,
  C6L: `C6L["Task inside a project"]`,
  C7L: `C7L["Task outside a project\n  (no memory carries forward)"]`,
  FI:  `FI["Folder instructions — with a local folder\n  (project-specific context · Claude can\n  update them during a session)"]`,
  S8:  `S8["Tasks & files Claude delivers\n  (saved to your account · reopen on any surface ·\n  older Cowork tasks: found by name in Recents\n  or Library, not by search)"]`,
  W1:  `W1["User CLAUDE.md — WSL\n  (${Q}user instructions${Q})\n  (all projects on this side)"]`,
  W2:  `W2["Claude's own notes — WSL\n  (${Q}auto memory${Q})\n  (one set per project, on this side only)"]`,
  N1:  `N1["User CLAUDE.md — Windows\n  (${Q}user instructions${Q})\n  (all projects on this side)"]`,
  N2:  `N2["Claude's own notes — Windows\n  (${Q}auto memory${Q})\n  (one set per project, on this side only)"]`,
  M1:  `M1["User CLAUDE.md — Mac\n  (${Q}user instructions${Q})\n  (all projects on this Mac)"]`,
  M2:  `M2["Claude's own notes — Mac\n  (${Q}auto memory${Q})\n  (one set per project, on this Mac only)"]`,
};

function s4Node(){
  return `S4["Project notes file — CLAUDE.md\n  (or AGENTS.md when no CLAUDE.md,\n  Claude Code v2.1.277+)\n  (${Q}project instructions${Q})\n  (one per repo,\n  read by whatever opens it)"]`;
}

function s7Node(){
  return `S7["Memory from tasks on this computer
  (stays with those tasks · when a project
  made from a local folder moved to your account,
  a copy of its memory went with it)"]`;
}

const BUNDLED = `you write the user file · it jots notes, incl. “remember this” · all read at session start`;
const WRITE_READ = `you write it · read at session start`;

const CHAT_FLOWS_ALL = [
  ['C1','S2', 'C1 -- "saved as you chat, one topic at a time · or when you say “remember this”" --> S2'],
  ['S2','C1', 'S2 -- "relevant topics used in your next chats" --> C1'],
  ['C1','CH', 'C1 -. "searched when you ask about earlier chats" .-> CH'],
  ['C2','CH', 'C2 -. "searches only that project’s chats" .-> CH'],
  ['C2','S3', 'C2 <-- "saved to the project as you chat · used in that project’s chats" --> S3'],
  ['S2','C2', 'S2 -- "used alongside the project’s memory, unless “Use account memory” is off" --> C2'],
  ['S3','C1', 'S3 -. "with memory on, Claude can reference it in chats outside of projects too" .-> C1'],
  ['SET','S2','SET -. "read, edit or delete a topic · Pause · Reset (also deletes project memories)" .-> S2'],
];

const CLASSDEFS = `classDef ctx fill:#FFFFFF,stroke:#8A8478,stroke-width:1.2px,color:#3D3A34
classDef quiet fill:#FDFBF7,stroke:#B7B1A4,stroke-width:1px,color:#6B675E
classDef acct fill:#EEF3F8,stroke:#4A6B8F,stroke-width:1.2px,color:#3D3A34
classDef repo fill:#F7F3E8,stroke:#9A6F33,stroke-width:1.2px,color:#3D3A34
classDef wsl fill:#EFF5F0,stroke:#54805C,stroke-width:1.2px,color:#3D3A34
classDef win fill:#FBF0EC,stroke:#B06A4F,stroke-width:1.2px,color:#3D3A34
classDef mac fill:#EDF1F5,stroke:#5B6B7F,stroke-width:1.2px,color:#3D3A34
classDef cwloc fill:#F6EFF4,stroke:#8F5C82,stroke-width:1.2px,color:#3D3A34`;

const NODE_CLASS = {
  ctx: ['C1','C2','MAPP','K6','K7','WAPP','K4','K5','KW','KV','C5','C6R','C6L','SET','DU','PJC','PTC','PTL'],
  quiet: ['C7R','C7L','S8','DN','PJF','CH'],
  acct: ['S2','S3','PRF','PJM','PJI'], repo: ['S4'],
  wsl: ['W1','W2'], win: ['N1','N2'], mac: ['M1','M2'], cwloc: ['S7','FI'],
};
const SG_STYLE = {
  CHAT:'fill:#FDFBF7,stroke:#C9C3B6,stroke-width:1px,color:#6B675E',
  PROJ:'fill:#FDFBF7,stroke:#C9C3B6,stroke-width:1px,color:#6B675E',
  PROJST:'fill:#FBFDFF,stroke:#A8BBD1,stroke-width:1px,color:#4A6B8F',
  CW:'fill:#FDFBF7,stroke:#C9C3B6,stroke-width:1px,color:#6B675E',
  CWR:'fill:#FDFBF7,stroke:#C9C3B6,stroke-width:1px,color:#6B675E',
  CWL:'fill:#FDFBF7,stroke:#C9C3B6,stroke-width:1px,color:#6B675E',
  WSLSIDE:'fill:#FCFEFC,stroke:#A9C2AF,stroke-width:1px,color:#54805C',
  WINSIDE:'fill:#FFFBF9,stroke:#D6A893,stroke-width:1px,color:#B06A4F',
  MACSIDE:'fill:#FBFCFE,stroke:#9FAEBE,stroke-width:1px,color:#5B6B7F',
  ACCT:'fill:#FBFDFF,stroke:#A8BBD1,stroke-width:1px,color:#4A6B8F',
  REPO:'fill:#FFFEF9,stroke:#C9A36B,stroke-width:1px,color:#9A6F33',
  WSLFS:'fill:#FCFEFC,stroke:#A9C2AF,stroke-width:1px,color:#54805C',
  WINFS:'fill:#FFFBF9,stroke:#D6A893,stroke-width:1px,color:#B06A4F',
  MACFS:'fill:#FBFCFE,stroke:#9FAEBE,stroke-width:1px,color:#5B6B7F',
  CWLOC:'fill:#FEFCFE,stroke:#C2A9BB,stroke-width:1px,color:#8F5C82',
};

// ---------- composition ----------
function compose(sel){
  const hints = [];
  const has = id => !!sel[id];

  // implications
  const kw  = has('win_cli_wsl') || has('win_app_rc_wsl');
  if (has('win_app_rc_wsl') && !has('win_cli_wsl'))
    hints.push('Remote-controlling a WSL CLI session implies a CLI session in WSL — added to the map.');
  const k6  = has('mac_cli');

  const wapp = has('win_app_local') || has('win_app_web') || has('win_app_rc_wsl');
  const mapp = has('mac_app_local') || has('mac_app_web');
  // side = an actual session running on that side (client-only desktop-app use doesn't count)
  const winSide = has('win_app_local') || has('win_cli_native') || has('win_vscode_local');
  const wslSide = kw || has('win_vscode_wsl');
  const macSide = has('mac_app_local') || k6 || has('mac_vscode');
  const c5 = has('code_web') || has('mac_app_web') || has('win_app_web');
  const cwRemoteProject = has('cw_remote_project');
  const cwRemoteNoproj  = has('cw_remote_noproj');
  const cwLocalProject  = has('cw_local_project');
  const cwLocalNoproj   = has('cw_local_noproj');
  const cwRemote  = cwRemoteProject || cwRemoteNoproj;
  const cwLocal   = cwLocalProject || cwLocalNoproj;
  const cwSession = cwRemote || cwLocal;
  const chatAny = has('ch_standalone') || has('ch_project');
  const duet = has('duet');
  const pjCoord = has('pj_coord'), pjCloud = has('pj_thread_cloud'), pjLocal = has('pj_thread_local');
  const pjAny = pjCoord || pjCloud || pjLocal;
  // account memory is one store across chat, Claude Duet and tasks in the cloud (not tasks on your computer)
  const acctMem = chatAny || duet || cwRemote;
  // a classic project is one project in chat and in tasks, with one memory on your account
  const projMem = has('ch_project') || cwRemoteProject;

  const blocks = [];
  const present = new Set();
  const sgs = new Set();
  const node = id => { present.add(id); return NODES[id]; };

  // chat
  if (chatAny){
    const inner = [];
    if (has('ch_standalone')) inner.push('  '+node('C1'));
    if (has('ch_project'))    inner.push('  '+node('C2'));
    sgs.add('CHAT');
    blocks.push('subgraph CHAT["Claude chat — claude.ai, mobile and desktop apps"]\ndirection TB\n'+inner.join('\n')+'\nend');
    if (has('ch_standalone')) blocks.push(node('SET'));
  }
  if (duet){ blocks.push(node('DU')); blocks.push(node('DN')); }
  if (pjAny){
    const inner = [];
    if (pjCoord) inner.push('  '+node('PJC'));
    if (pjCloud) inner.push('  '+node('PTC'));
    if (pjLocal) inner.push('  '+node('PTL'));
    sgs.add('PROJ');
    blocks.push('subgraph PROJ["Claude Projects — a coordinator and threads (public beta)"]\ndirection TB\n'+inner.join('\n')+'\nend');
    const kept = ['  '+node('PJI'), '  '+node('PJM')];
    if (pjCloud) kept.push('  '+node('PJF'));
    sgs.add('PROJST');
    blocks.push('subgraph PROJST["Kept with the project — on claude.ai"]\ndirection TB\n'+kept.join('\n')+'\nend');
  }
  {
    const acct = [];
    if (acctMem) acct.push('  '+node('S2'));
    if (has('ch_standalone') || has('ch_project') || duet) acct.push('  '+node('CH'));
    if (projMem) acct.push('  '+node('S3'));
    if (chatAny || cwSession || pjCoord || pjCloud) acct.push('  '+node('PRF'));
    if (cwRemote) acct.push('  '+node('S8'));
    if (acct.length){
      sgs.add('ACCT');
      blocks.push('subgraph ACCT["On your account — online, any device"]\ndirection TB\n'+acct.join('\n')+'\nend');
    }
  }

  // code sides
  function side(id, title, ids){
    const inner = ids.filter(Boolean).map(n => '  '+node(n));
    sgs.add(id);
    blocks.push(`subgraph ${id}["${title}"]\ndirection TB\n`+inner.join('\n')+'\nend');
  }
  if (macSide) side('MACSIDE','runs on your Mac',
      [has('mac_app_local')?'MAPP':null, k6?'K6':null, has('mac_vscode')?'K7':null]);
  if (winSide) side('WINSIDE','runs on the Windows side',
      [has('win_app_local')?'WAPP':null, has('win_cli_native')?'K4':null, has('win_vscode_local')?'K5':null]);
  // desktop app as client only (web launcher / remote control): standalone node outside the side groups
  if (mapp && !has('mac_app_local')) blocks.push(node('MAPP'));
  if (wapp && !has('win_app_local')) blocks.push(node('WAPP'));
  if (wslSide) side('WSLSIDE','runs on the WSL (Linux) side',
      [kw?'KW':null, has('win_vscode_wsl')?'KV':null]);
  if (c5) blocks.push(node('C5'));

  // stores
  const localCode = winSide || wslSide || macSide;
  const s4 = localCode || c5 || pjCloud;
  if (s4){
    present.add('S4'); sgs.add('REPO');
    blocks.push('subgraph REPO["Saved with the project’s files"]\n  '+s4Node()+'\nend');
  }
  function fs(id, title, a, b){
    sgs.add(id);
    blocks.push(`subgraph ${id}["${title}"]\ndirection TB\n  `+node(a)+'\n  '+node(b)+'\nend');
  }
  if (macSide) fs('MACFS','Mac file system — ~/.claude','M1','M2');
  if (winSide) fs('WINFS','Windows file system — C:\\Users\\you\\.claude','N1','N2');
  if (wslSide) fs('WSLFS','WSL file system — ~/.claude','W1','W2');

  // cowork
  if (cwSession){
    const groups = [];
    if (cwRemote){
      const rInner = [];
      if (cwRemoteProject) rInner.push('    '+node('C6R'));
      if (cwRemoteNoproj)  rInner.push('    '+node('C7R'));
      sgs.add('CWR');
      groups.push(`  subgraph CWR["Tasks in the cloud — on Anthropic's servers"]\n  direction TB\n`+rInner.join('\n')+'\n  end');
    }
    if (cwLocal){
      const lInner = [];
      if (cwLocalProject) lInner.push('    '+node('C6L'));
      if (cwLocalNoproj)  lInner.push('    '+node('C7L'));
      sgs.add('CWL');
      groups.push('  subgraph CWL["Tasks on your computer — they run only there (Claude Desktop app)"]\n  direction TB\n'+lInner.join('\n')+'\n  end');
    }
    sgs.add('CW');
    blocks.push('subgraph CW["Tasks — what was Claude Cowork, now in any conversation (claude.ai · mobile · desktop)"]\ndirection TB\n'+groups.join('\n\n')+'\nend');

    if (cwLocal || cwRemote) blocks.push(node('FI'));

    if (cwLocalProject){
      present.add('S7');
      sgs.add('CWLOC');
      blocks.push('subgraph CWLOC["On one computer — tasks there"]\n  '+s7Node()+'\nend');
    }
  }

  // flows
  const flows = [];
  for (const [a,b,edge] of CHAT_FLOWS_ALL)
    if (present.has(a) && present.has(b)) flows.push(edge);

  if (macSide){ flows.push(`MACSIDE <-- "${BUNDLED}" --> MACFS`); if (s4) flows.push(`MACSIDE <-- "${WRITE_READ}" --> S4`); }
  if (winSide){ flows.push(`WINSIDE <-- "${BUNDLED}" --> WINFS`); if (s4) flows.push(`WINSIDE <-- "${WRITE_READ}" --> S4`); }
  if (wslSide){ flows.push(`WSLSIDE <-- "${BUNDLED}" --> WSLFS`); if (s4) flows.push(`WSLSIDE <-- "${WRITE_READ}" --> S4`); }
  if (c5 && present.has('S4')){
    flows.push('S4 -- "read at session start" --> C5');
    flows.push('C5 -. "can update it by saving changes to the project" .-> S4');
  }
  if (has('mac_app_web')) flows.push('MAPP -. "opens Claude Code on the web (cloud sessions)" .-> C5');
  if (has('win_app_web')) flows.push('WAPP -. "opens Claude Code on the web (cloud sessions)" .-> C5');
  if (has('win_app_rc_wsl'))
    flows.push('WAPP -. "remote-controls it (Remote Control, /rc) · session + memory stay in WSL (observed)" .-> KW');

  if (present.has('PRF')){
    if (chatAny) flows.push('PRF -- "applied to every chat" --> CHAT');
    if (cwSession) flows.push('PRF -- "applied to every conversation, tasks included" --> CW');
    if (pjCoord) flows.push('PRF -- "preferences that apply to every conversation" --> PJC');
    if (pjCloud) flows.push('PRF -- "applied in cloud threads (observed)" --> PTC');
  }
  if (cwSession){
    if (cwLocalProject && present.has('S7'))
      flows.push('C6L <-- "stays with those tasks" --> S7');
    if (cwRemoteProject && present.has('S3'))
      flows.push('C6R <-- "learns from tasks in the project · used in its future tasks and chats" --> S3');
    if (cwLocal)
      flows.push('CWL <-- "you or Claude writes them · added when a session uses that folder" --> FI');
    if (cwRemote)
      flows.push(`FI -. "via the Claude Desktop app — only while it's open & the folder is connected" .-> CWR`);
    if (cwRemote)
      flows.push(`CWR -- "the task + files Claude delivers are saved to your account" --> S8`);
  }

  // "no flow" edges (drawn in rust): places where memory visibly does NOT reach
  const noFlow = [];
  const noFlowEdge = e => { noFlow.push(flows.length); flows.push(e); };
  if (cwRemote && present.has('S2'))
    flows.push('CWR <-- "one memory across chat and tasks in the cloud · what chat remembers is there for a task · what comes up in a task carries back" --> S2');
  if (cwLocal && present.has('S2'))
    noFlowEdge(`S2 x-. "✕ NOT SHARED — memory from tasks that ran only on your computer stays with those tasks" .-x CWL`);
  if (duet){
    flows.push('DU <-- "uses and adds to your memory — there from your first message" --> S2');
    flows.push('DU <-- "keeps some working notes" --> DN');
    flows.push('DU -. "searches your past chats (same toggle)" .-> CH');
  }
  if (pjAny){
    flows.push('PJI -- "sent to each new thread and to the project conversation" --> PROJ');
    if (pjCoord) flows.push('PJC <-- "works from recent messages, recent threads and project memory · saves what you ask it to remember" --> PJM');
    if (pjCloud){
      flows.push('PTC <-- "reads MEMORY.md at start, other files when needed · saves notes on its own or when asked" --> PJM');
      flows.push('PTC <-- "reads the files you added · files it produces land here" --> PJF');
      if (present.has('S4')) flows.push('S4 -- "each repository’s CLAUDE.md, read at start" --> PTC');
    }
    if (pjCoord && (pjCloud || pjLocal))
      flows.push(`PJC -. "starts threads · sees what they report back, not every step" .-> ${pjCloud ? 'PTC' : 'PTL'}`);
    if (pjLocal){
      noFlowEdge('PJM x-. "✕ NOT LOADED — starts with the project’s instructions, but not with its memory files" .-x PTL');
      const sides = [macSide && 'MACSIDE', winSide && 'WINSIDE', wslSide && 'WSLSIDE'].filter(Boolean);
      for (const sg of sides)
        flows.push(`PTL -. "when it runs here: a Claude Code session with this side’s Claude Code setup" .-> ${sg}`);
      if (!sides.length)
        hints.push('A thread on your computer is a Claude Code session in a folder there — also check how you run Claude Code on that computer to see the memory it uses.');
    }
  }

  // node text suffixes for desktop-app nodes
  let body = blocks.join('\n\n') + '\n\n' + flows.join('\n');
  body = body.replace('__MAPP_SUFFIX__', has('mac_app_local') ? ' —\nlocal sessions' : '');
  body = body.replace('__WAPP_SUFFIX__', has('win_app_local') ? ' —\nlocal sessions (Windows side)' : '');

  // styles
  const styleLines = [CLASSDEFS];
  for (const [cls, ids] of Object.entries(NODE_CLASS)){
    const here = ids.filter(n => present.has(n));
    if (here.length) styleLines.push('class '+here.join(',')+' '+cls);
  }
  for (const [sg, st] of Object.entries(SG_STYLE))
    if (sgs.has(sg)) styleLines.push('style '+sg+' '+st);
  if (noFlow.length) styleLines.push(`linkStyle ${noFlow.join(',')} stroke:#B06A4F,color:#B06A4F`);

  const code = 'flowchart LR\n\n' + body + '\n\n' + styleLines.join('\n');
  return { code, hints, empty: present.size === 0 };
}
'''
