#!/usr/bin/env python3
"""Build the interactive memory-map picker v2: checkbox tree -> runtime-composed Mermaid chart.

This module holds JS_GENERATOR, the Mermaid block generator (compose()): it decides which
nodes, groups and edges appear. The TEXT of every node, edge, group title and hint lives in
data/model.json and reaches the generator as a `const MODEL = ...;` that model_js() builds.
generate_suite.py extracts JS_GENERATOR and prepends model_js() to build the static suite.
"""
import json
from pathlib import Path

MODEL_PATH = Path(__file__).resolve().parent.parent / 'data' / 'model.json'


def model_js() -> str:
    """`const MODEL = <data/model.json>;` for injection into a script block.

    "</" is escaped so no model text can close the surrounding <script> tag.
    """
    model = json.loads(MODEL_PATH.read_text(encoding='utf-8'))
    return 'const MODEL = ' + json.dumps(model, ensure_ascii=False).replace('</', '<\\/') + ';\n'


JS_GENERATOR = r'''
// ---------- text lookups (the text itself lives in data/model.json, injected as MODEL) ----------
const NODE_CLASS = MODEL.nodeClass;
const nodeText = id => {
  const t = MODEL.nodes[id];
  if (t === undefined) throw new Error('model.json has no node ' + id);
  return t;
};
const sgTitle = id => MODEL.subgraphs[id].title;
// an edge's mermaid line; {placeholders} in it are filled from vars
const edge = (id, vars = {}) => {
  const e = MODEL.edges[id];
  if (e === undefined) throw new Error('model.json has no edge ' + id);
  return e.text.replace(/\{(\w+)\}/g, (m, k) => {
    if (!(k in vars)) throw new Error('edge ' + id + ' needs ' + k);
    return vars[k];
  });
};
const hint = id => MODEL.hints[id];

// which chat-side edges exist when both ends are drawn: [from, to, edge id]
const CHAT_FLOWS_ALL = [
  ['C1','S2', 'chat_saves'],
  ['S2','C1', 'chat_uses'],
  ['C1','CH', 'chat_search'],
  ['C2','CH', 'proj_search'],
  ['C2','S3', 'proj_saves'],
  ['C2','PKN', 'proj_knowledge'],
  ['S2','C2', 'acct_in_proj'],
  ['S3','C1', 'proj_to_chat'],
  ['SET','S2','settings_manage'],
];

// ---------- composition ----------
function compose(sel){
  const hints = [];
  const has = id => !!sel[id];

  // implications
  const kw  = has('win_cli_wsl') || has('win_app_rc_wsl');
  if (has('win_app_rc_wsl') && !has('win_cli_wsl'))
    hints.push(hint('rc_implies_wsl_cli'));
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
  const node = id => { present.add(id); return nodeText(id); };

  // chat
  if (chatAny){
    const inner = [];
    if (has('ch_standalone')) inner.push('  '+node('C1'));
    if (has('ch_project'))    inner.push('  '+node('C2'));
    sgs.add('CHAT');
    blocks.push('subgraph CHAT["'+sgTitle('CHAT')+'"]\ndirection TB\n'+inner.join('\n')+'\nend');
    if (has('ch_standalone')) blocks.push(node('SET'));
  }
  if (duet){ blocks.push(node('DU')); blocks.push(node('DN')); }
  if (pjAny){
    const inner = [];
    if (pjCoord) inner.push('  '+node('PJC'));
    if (pjCloud) inner.push('  '+node('PTC'));
    if (pjLocal) inner.push('  '+node('PTL'));
    sgs.add('PROJ');
    blocks.push('subgraph PROJ["'+sgTitle('PROJ')+'"]\ndirection TB\n'+inner.join('\n')+'\nend');
    const kept = ['  '+node('PJI'), '  '+node('PJM')];
    if (pjCloud) kept.push('  '+node('PJF'));
    sgs.add('PROJST');
    blocks.push('subgraph PROJST["'+sgTitle('PROJST')+'"]\ndirection TB\n'+kept.join('\n')+'\nend');
  }
  {
    const acct = [];
    if (acctMem) acct.push('  '+node('S2'));
    // observed: tasks in the cloud search past chats too
    if (has('ch_standalone') || has('ch_project') || duet || cwRemote) acct.push('  '+node('CH'));
    if (projMem) acct.push('  '+node('S3'));
    if (has('ch_project')) acct.push('  '+node('PKN'));
    if (chatAny || cwSession || pjCoord || pjCloud) acct.push('  '+node('PRF'));
    if (cwRemote) acct.push('  '+node('S8'));
    if (acct.length){
      sgs.add('ACCT');
      blocks.push('subgraph ACCT["'+sgTitle('ACCT')+'"]\ndirection TB\n'+acct.join('\n')+'\nend');
    }
  }

  // code sides
  function side(id, ids){
    const inner = ids.filter(Boolean).map(n => '  '+node(n));
    sgs.add(id);
    blocks.push(`subgraph ${id}["${sgTitle(id)}"]\ndirection TB\n`+inner.join('\n')+'\nend');
  }
  if (macSide) side('MACSIDE',
      [has('mac_app_local')?'MAPP':null, k6?'K6':null, has('mac_vscode')?'K7':null]);
  if (winSide) side('WINSIDE',
      [has('win_app_local')?'WAPP':null, has('win_cli_native')?'K4':null, has('win_vscode_local')?'K5':null]);
  // desktop app as client only (web launcher / remote control): standalone node outside the side groups
  if (mapp && !has('mac_app_local')) blocks.push(node('MAPP'));
  if (wapp && !has('win_app_local')) blocks.push(node('WAPP'));
  if (wslSide) side('WSLSIDE',
      [kw?'KW':null, has('win_vscode_wsl')?'KV':null]);
  if (c5) blocks.push(node('C5'));

  // stores
  const localCode = winSide || wslSide || macSide;
  const s4 = localCode || c5 || pjCloud;
  if (s4){
    present.add('S4'); sgs.add('REPO');
    blocks.push('subgraph REPO["'+sgTitle('REPO')+'"]\n  '+nodeText('S4')+'\nend');
  }
  function fs(id, a, b){
    sgs.add(id);
    blocks.push(`subgraph ${id}["${sgTitle(id)}"]\ndirection TB\n  `+node(a)+'\n  '+node(b)+'\nend');
  }
  if (macSide) fs('MACFS','M1','M2');
  if (winSide) fs('WINFS','N1','N2');
  if (wslSide) fs('WSLFS','W1','W2');

  // cowork
  if (cwSession){
    const groups = [];
    if (cwRemote){
      const rInner = [];
      if (cwRemoteProject) rInner.push('    '+node('C6R'));
      if (cwRemoteNoproj)  rInner.push('    '+node('C7R'));
      sgs.add('CWR');
      groups.push(`  subgraph CWR["${sgTitle('CWR')}"]\n  direction TB\n`+rInner.join('\n')+'\n  end');
    }
    if (cwLocal){
      const lInner = [];
      if (cwLocalProject) lInner.push('    '+node('C6L'));
      if (cwLocalNoproj)  lInner.push('    '+node('C7L'));
      sgs.add('CWL');
      groups.push('  subgraph CWL["'+sgTitle('CWL')+'"]\n  direction TB\n'+lInner.join('\n')+'\n  end');
    }
    sgs.add('CW');
    blocks.push('subgraph CW["'+sgTitle('CW')+'"]\ndirection TB\n'+groups.join('\n\n')+'\nend');

    if (cwLocal || cwRemote) blocks.push(node('FI'));

    if (cwLocalProject){
      present.add('S7');
      sgs.add('CWLOC');
      blocks.push('subgraph CWLOC["'+sgTitle('CWLOC')+'"]\n  '+nodeText('S7')+'\nend');
    }
  }

  // flows
  const flows = [];
  for (const [a,b,id] of CHAT_FLOWS_ALL)
    if (present.has(a) && present.has(b)) flows.push(edge(id));

  for (const [on, side, fsId] of [[macSide,'MACSIDE','MACFS'], [winSide,'WINSIDE','WINFS'], [wslSide,'WSLSIDE','WSLFS']])
    if (on){
      flows.push(edge('side_fs', {side, target: fsId}));
      if (s4) flows.push(edge('side_repo', {side}));
    }
  if (c5 && present.has('S4')){
    flows.push(edge('repo_to_web'));
    flows.push(edge('web_to_repo'));
  }
  if (has('mac_app_web')) flows.push(edge('mac_opens_web'));
  if (has('win_app_web')) flows.push(edge('win_opens_web'));
  if (has('win_app_rc_wsl'))
    flows.push(edge('rc_wsl'));

  if (present.has('PRF')){
    if (chatAny) flows.push(edge('prf_chat'));
    if (cwSession) flows.push(edge('prf_tasks'));
    if (pjCoord) flows.push(edge('prf_coord'));
    if (pjCloud) flows.push(edge('prf_cloud_thread'));
  }
  if (cwSession){
    if (cwLocalProject && present.has('S7'))
      flows.push(edge('local_task_mem'));
    if (cwRemoteProject && present.has('S3'))
      flows.push(edge('remote_task_proj'));
    if (cwLocal)
      flows.push(edge('folder_instr'));
    if (cwRemote)
      flows.push(edge('folder_to_cloud'));
    if (cwRemote)
      flows.push(edge('delivered'));
  }

  // "no flow" edges (drawn in rust): places where memory visibly does NOT reach
  const noFlow = [];
  const noFlowEdge = e => { noFlow.push(flows.length); flows.push(e); };
  if (cwRemote && present.has('S2'))
    flows.push(edge('cwr_shared'));
  if (cwRemote && present.has('CH'))
    flows.push(edge('cwr_search'));
  if (cwLocal && present.has('S2'))
    noFlowEdge(edge('cwl_not_shared'));
  if (duet){
    flows.push(edge('duet_memory'));
    flows.push(edge('duet_notes'));
    flows.push(edge('duet_search'));
    // observed on this account: Duet sessions run as project sessions over the project's memory
    if (pjAny) flows.push(edge('duet_project_memory'));
    // observed: Duet starts with no working folder, so a repository's CLAUDE.md never loads into it
    if (present.has('S4')) noFlowEdge(edge('duet_no_claude_md'));
  }
  if (pjAny){
    flows.push(edge('pji_to_proj'));
    if (pjCoord) flows.push(edge('pjc_memory'));
    if (pjCloud){
      flows.push(edge('ptc_memory'));
      flows.push(edge('ptc_files'));
      if (present.has('S4')) flows.push(edge('repo_to_ptc'));
    }
    if (pjCoord && (pjCloud || pjLocal))
      flows.push(edge('pjc_threads', {to: pjCloud ? 'PTC' : 'PTL'}));
    if (pjLocal){
      noFlowEdge(edge('pjm_not_loaded'));
      const sides = [macSide && 'MACSIDE', winSide && 'WINSIDE', wslSide && 'WSLSIDE'].filter(Boolean);
      for (const sg of sides)
        flows.push(edge('ptl_side', {side: sg}));
      if (!sides.length)
        hints.push(hint('local_thread_check'));
    }
  }

  // node text suffixes for desktop-app nodes
  let body = blocks.join('\n\n') + '\n\n' + flows.join('\n');
  body = body.replace('__MAPP_SUFFIX__', has('mac_app_local') ? MODEL.nodeSuffixes.MAPP_local : '');
  body = body.replace('__WAPP_SUFFIX__', has('win_app_local') ? MODEL.nodeSuffixes.WAPP_local : '');

  // styles
  const styleLines = [MODEL.classDefs];
  for (const [cls, ids] of Object.entries(NODE_CLASS)){
    const here = ids.filter(n => present.has(n));
    if (here.length) styleLines.push('class '+here.join(',')+' '+cls);
  }
  for (const [sg, def] of Object.entries(MODEL.subgraphs))
    if (sgs.has(sg)) styleLines.push('style '+sg+' '+def.style);
  if (noFlow.length) styleLines.push(`linkStyle ${noFlow.join(',')} stroke:#B06A4F,color:#B06A4F`);

  const code = 'flowchart LR\n\n' + body + '\n\n' + styleLines.join('\n');
  return { code, hints, empty: present.size === 0 };
}
'''
