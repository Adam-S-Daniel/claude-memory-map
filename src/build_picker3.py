#!/usr/bin/env python3
"""Picker v3: live-rendering memory map instrument. Reuses the tested compose() generator from v2."""
import pathlib, re

# extract the canonical generator verbatim from v2 (single source of truth)
v2 = (pathlib.Path(__file__).parent / 'build_picker2.py').read_text()
m = re.search(r"JS_GENERATOR = r'''(.*?)'''", v2, re.S)
JS_GENERATOR = m.group(1)

TREE = '''
<details open class="card" data-tint="chat">
  <summary class="cardhead"><span class="chip chip-chat"></span>Claude chat <span class="cnt" data-grp="chat"></span>
    <span class="cardsub">claude.ai &middot; the Claude mobile app &middot; the Claude Desktop app</span></summary>
  <label><input type="checkbox" id="ch_standalone"><span class="tick tick-acct"></span><span class="lbl">Chats not inside a Project (&ldquo;standalone&rdquo; chats) <span class="scopenote"></span></span></label>
  <label><input type="checkbox" id="ch_project"><span class="tick tick-acct"></span><span class="lbl">Chats inside a Project (a &ldquo;classic&rdquo; project &mdash; no threads; the same project also holds tasks)</span></label>
  <label><input type="checkbox" id="duet"><span class="tick tick-acct"></span><span class="lbl">Claude Duet</span></label>
</details>

<details open class="card" data-tint="proj">
  <summary class="cardhead"><span class="chip chip-proj"></span>Claude Projects <span class="cnt" data-grp="proj"></span>
    <span class="cardsub">a coordinator and threads &mdash; public beta</span></summary>
  <label><input type="checkbox" id="pj_coord"><span class="tick tick-acct"></span><span class="lbl">The project conversation (the Project coordinator)</span></label>
  <label><input type="checkbox" id="pj_thread_cloud"><span class="tick tick-web"></span><span class="lbl">Threads in the cloud (the default &mdash; each a separate cloud session)</span></label>
  <label><input type="checkbox" id="pj_thread_local"><span class="tick tick-quiet"></span><span class="lbl">Threads on your computer (a Claude Code session there, through Remote Control)</span></label>
</details>

<details open class="card" data-tint="cw">
  <summary class="cardhead"><span class="chip chip-cw"></span>Tasks <span class="cnt" data-grp="cw"></span>
    <span class="cardsub">work Claude does for you in any conversation &mdash; formerly Claude Cowork &middot; claude.ai &middot; mobile app &middot; desktop app</span></summary>
  <div class="subgrp">Tasks in the cloud &mdash; on Anthropic&rsquo;s servers (every new task on Pro, Max and Ultra)</div>
    <label class="i2"><input type="checkbox" id="cw_remote_project"><span class="tick tick-web"></span><span class="lbl">Inside a project</span></label>
    <label class="i2"><input type="checkbox" id="cw_remote_noproj"><span class="tick tick-web"></span><span class="lbl">Outside a project <span class="scopenote"></span></span></label>
  <div class="subgrp">Tasks on your computer &mdash; they run only there (Claude Desktop app)</div>
    <label class="i2"><input type="checkbox" id="cw_local_project"><span class="tick tick-cw"></span><span class="lbl">Inside a project</span></label>
    <label class="i2"><input type="checkbox" id="cw_local_noproj"><span class="tick tick-cw"></span><span class="lbl">Outside a project</span></label>
</details>

<details open class="card" data-tint="code">
  <summary class="cardhead"><span class="chip chip-code"></span>Claude Code <span class="cnt" data-grp="code"></span></summary>
  <details class="platd"><summary class="plat" data-grp="mac">On your Mac <span class="cnt" data-grp="mac"></span></summary>
    <div class="subgrp">In the Claude Desktop app</div>
      <label class="i2"><input type="checkbox" id="mac_app_local"><span class="tick tick-mac"></span><span class="lbl">Local sessions</span></label>
      <label class="i2"><input type="checkbox" id="mac_app_web"><span class="tick tick-web"></span><span class="lbl">Claude Code on the web (cloud sessions) <span class="scopenote"></span></span></label>
    <label class="i1"><input type="checkbox" id="mac_cli"><span class="tick tick-mac"></span><span class="lbl">In the terminal &mdash; the Claude Code CLI (command-line interface)</span></label>
    <label class="i1"><input type="checkbox" id="mac_vscode"><span class="tick tick-mac"></span><span class="lbl">In VS Code with the Claude Code extension</span></label>
  </details>
<details class="platd"><summary class="plat" data-grp="win">On your Windows computer <span class="cnt" data-grp="win"></span></summary>
    <div class="subgrp">In the Claude Desktop app</div>
      <label class="i2"><input type="checkbox" id="win_app_local"><span class="tick tick-win"></span><span class="lbl">Local sessions (run on the Windows side)</span></label>
      <label class="i2"><input type="checkbox" id="win_app_web"><span class="tick tick-web"></span><span class="lbl">Claude Code on the web (cloud sessions) <span class="scopenote"></span></span></label>
      <label class="i2"><input type="checkbox" id="win_app_rc_wsl"><span class="tick tick-wsl"></span><span class="lbl">Remote-controlling a CLI session running in WSL <span style="white-space:nowrap">(Remote Control, <code>/rc</code>)</span></span></label>
    <div class="subgrp">In the terminal &mdash; the Claude Code CLI (command-line interface)</div>
      <label class="i2"><input type="checkbox" id="win_cli_native"><span class="tick tick-win"></span><span class="lbl">Native Windows</span></label>
      <label class="i2"><input type="checkbox" id="win_cli_wsl"><span class="tick tick-wsl"></span><span class="lbl">In WSL</span></label>
    <div class="subgrp">In VS Code with the Claude Code extension</div>
      <label class="i2"><input type="checkbox" id="win_vscode_wsl"><span class="tick tick-wsl"></span><span class="lbl">Connected to WSL (with the &ldquo;WSL&rdquo; extension, formerly &ldquo;Remote&nbsp;-&nbsp;WSL&rdquo;)</span></label>
      <label class="i2"><input type="checkbox" id="win_vscode_local"><span class="tick tick-win"></span><span class="lbl">Local &mdash; not WSL</span></label>
  </details>
<label><input type="checkbox" id="code_web"><span class="tick tick-web"></span><span class="lbl">Claude Code on the web (cloud sessions) &mdash; <code>claude.ai/code</code> in any browser <span class="scopenote"></span></span></label>
</details>

<p class="fine">Cowork and chat are one Claude now. Anthropic: &ldquo;Cowork and chat are merged into a single entry point&rdquo;, and your existing Cowork tasks, connectors, skills and files carry over, along with your projects and artifacts. The rows above keep the one split that still decides memory: a task that runs in the cloud shares your memory with chat, while &ldquo;Memory from Cowork tasks that ran only on your computer stays with those tasks.&rdquo; Anthropic: &ldquo;On Pro, Max, and Ultra plans, new sessions run in the cloud on every surface.&rdquo; &ldquo;Tasks you started on your computer before October 6 stay there so you can finish them&rdquo;, so on those plans the &ldquo;on your computer&rdquo; rows are only those older tasks; on Team and Enterprise plans they are tasks where Cowork in the cloud is off. A classic project is one project in chat and in tasks: &ldquo;Projects work the same way in Cowork and in Claude.&rdquo; &ldquo;New projects you create in Cowork are saved to your Claude account&rdquo;, and a project made from a folder on your computer moves there too, with &ldquo;A copy of the project&rsquo;s memory, if memory is on for your account.&rdquo; &ldquo;Folder instructions add project-specific context to Cowork when you select a local folder on desktop.&rdquo; &ldquo;Search doesn&rsquo;t include older Cowork tasks&rdquo;, but &ldquo;you can still find older tasks by name in Recents&rdquo;. &ldquo;Each scheduled task runs as its own Cowork session&rdquo;, in the cloud, so it remembers like any task in the cloud (<a href="https://support.claude.com/en/articles/15520349-use-claude-cowork-on-web-desktop-and-mobile">Cowork surfaces</a>, <a href="https://support.claude.com/en/articles/14116274-organize-your-tasks-with-projects-in-claude-cowork">Cowork projects</a>, <a href="https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork">scheduled tasks</a>). More involved tasks keep running in the cloud with your laptop closed, and scheduled tasks in the cloud run with no device online; a task that uses files or apps on your computer needs the Claude Desktop app open, where Claude can also use your local files and browser. The merged experience is on Pro, Max and Ultra plans, and on Team and Enterprise plans where &ldquo;Chat and Cowork unified&rdquo; is turned on; it is rolling out in stages (<a href="https://support.claude.com/en/articles/16761823">one-Claude help article</a>). Not on the map: Dispatch (the persistent assign-from-anywhere thread) and its memory; Claude Code&rsquo;s nested project instruction files, <code>.claude/rules</code>, and subagent memory; managed-policy files; organization instructions (Team/Enterprise &mdash; they apply across Chat, Cowork, and Code and outrank yours).</p>
<p class="fine" id="projects-note">Claude Projects with a coordinator are in public beta: the project conversation is one long-running session, and each thread is a separate session with its own context window. A cloud thread starts with the project&rsquo;s repositories and files, its instructions and its memory, and each repository&rsquo;s <code>CLAUDE.md</code>; Anthropic: &ldquo;Cloud threads don&rsquo;t pick up anything from the Claude Code setup on your own machine.&rdquo; A thread on your computer starts with the project&rsquo;s instructions, but not with its memory files loaded. Project memory there is a set of files with a <code>MEMORY.md</code> index (Project settings &rarr; Memory), separate from the auto memory Claude Code keeps on your machine and from each repository&rsquo;s <code>CLAUDE.md</code>; with the claude.ai memory setting off, Claude can&rsquo;t read or save it. From each repository a cloud thread loads <code>CLAUDE.md</code>, <code>.claude/CLAUDE.md</code> and <code>.claude/rules/</code> at the root, plus its skills, agents and commands, but not its <code>.mcp.json</code> servers or the hooks, permission rules and <code>env</code> in <code>.claude/settings.json</code>. A cloud environment&rsquo;s setup script can still write a user <code>CLAUDE.md</code> inside the thread&rsquo;s sandbox, as for any cloud session (see the note below). When you ask for scheduled work in a project, Claude creates a cloud scheduled task that &ldquo;runs as threads in that project&rdquo;, so each run remembers like a cloud thread; outside a project, a Claude Code scheduled task runs as a cloud session like Claude Code on the web: &ldquo;Scheduled tasks run autonomously as full Claude Code cloud sessions.&rdquo; Anthropic does not say whether threads or the project conversation read your account memory (&ldquo;Your memory&rdquo;), so the map draws no link. See the <a href="https://code.claude.com/docs/en/claude-projects">Projects docs</a> and the <a href="https://code.claude.com/docs/en/routines">scheduled-task docs</a>. Memory is one store across chat, Claude Duet and tasks in the cloud (<a href="https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context">memory help article</a>); Claude Code&rsquo;s own memory stays separate.</p>
<p class="fine" id="memory-note">Your memory: Anthropic says &ldquo;Claude saves memory as a set of individual topics as you chat, rather than summarizing conversations after they end.&rdquo; You see them in Settings &rarr; Your Claude, under &ldquo;Manage&rdquo; next to Your memory, and the toggle is &ldquo;Generate memory from chats&rdquo;. Claude finding relevant memory on its own for each message is rolling out on Pro, Max and Ultra; &ldquo;It doesn&rsquo;t apply in projects, Cowork tasks, shared chats, incognito chats, or chats with memory turned off.&rdquo; &ldquo;Search and reference chats&rdquo; is a separate toggle for searching past chats when you ask: &ldquo;This setting also controls whether Claude Duet can search your past chats.&rdquo; You can turn memory off for one chat or task from the &ldquo;+&rdquo; menu before the first message; &ldquo;A chat started with memory off in a project doesn&rsquo;t use your memory or the project&rsquo;s memory.&rdquo; Turning memory off offers Pause or Reset; &ldquo;Reset memory: Permanently deletes all memories including project memories.&rdquo; A few Team and Enterprise organizations still have the older memory, a daily summary of your chats. See the <a href="https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context">memory help article</a>.</p>
<p class="fine">Settings &rarr; Your Claude also holds your name, what Claude should call you, and what best describes your work &mdash; lightweight context Claude sees account-wide. The colored tick on each row marks the memory home it touches: <span class="tick tick-mac inlinetick"></span>Mac, <span class="tick tick-win inlinetick"></span>Windows, <span class="tick tick-wsl inlinetick"></span>WSL, <span class="tick tick-web inlinetick"></span>cloud, <span class="tick tick-acct inlinetick"></span>your account, <span class="tick tick-cw inlinetick"></span>tasks on your computer.</p>
<p class="fine" id="cloud-memory-note">Claude Code on the web (cloud sessions) starts in a fresh task sandbox: it does not inherit your laptop&rsquo;s User CLAUDE.md or machine-local auto memory. A configured SessionStart hook, such as <a href="https://github.com/Adam-S-Daniel/_agent-guidance/blob/main/.claude/hooks/fleet-memory.sh">fleet-memory.sh</a>, can create <code>~/.claude/CLAUDE.md</code> before memory assembly, so that same session reads it. This user file lives only in the sandbox and is not synced to your laptop.</p>
'''

HTML = '''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Claude Memory Map — Adam Daniel</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/mermaid/11.17.2/mermaid.min.js" integrity="sha384-EOXBFmc3gx5mb+vn0vPvvGqACToJD24hhacX5Yx+8NUUQrHIle/Qi5Bg9o3zKwW2" crossorigin="anonymous"></script>
<style>
  :root { --paper:#FDFBF7; --ink:#3D3A34; --muted:#6B675E; --line:#E4DFD4;
          --blue:#4A6B8F; --amber:#9A6F33; --wsl:#54805C; --win:#B06A4F;
          --mac:#5B6B7F; --plum:#8F5C82; --web:#8A8478; }
  * { box-sizing:border-box; margin:0; padding:0; }
  html { scroll-behavior:smooth; }
  body { background:var(--paper); color:var(--ink);
         font-family:Helvetica, Arial, sans-serif; }
  code { font-family:ui-monospace, 'Cascadia Code', Menlo, Consolas, monospace;
         font-size:0.92em; background:#F3EFE6; border-radius:4px; padding:0 4px; }

  header { position:sticky; top:0; z-index:30; background:var(--paper);
           pointer-events:none; }
  header > * { pointer-events:auto; }
  header { 
           border-bottom:1px solid var(--line); padding:14px 22px;
           display:flex; align-items:baseline; gap:16px; flex-wrap:wrap; }
  h1 { font-family:Georgia, 'Times New Roman', serif; font-weight:normal;
       font-size:22px; margin-right:auto; }
  .scopewrap { font-size:13px; color:var(--muted); display:flex; align-items:center; gap:6px; }
  .scopewrap select { border:1px solid var(--line); border-radius:8px; background:#FFF;
                      color:var(--ink); font-size:12.5px; padding:4px 6px; max-width:280px; }
  #selcount { font-size:13px; color:var(--muted); }
  #clearall { font-size:13px; color:var(--blue); cursor:pointer;
              text-decoration:underline; background:none; border:none; padding:4px; }

  .layout { display:grid; grid-template-columns:430px 1fr; gap:22px;
            max-width:1500px; margin:0 auto; padding:20px 22px 60px; }
  #panel { min-width:0; }
  .lede { font-size:14px; color:var(--muted); margin:2px 2px 16px; }

  .card { background:#FFFFFF; border:1px solid var(--line); border-radius:12px;
          padding:12px 12px 10px; margin-bottom:16px; }
  .card[data-tint="chat"] { border-left:3px solid var(--blue); }
  .card[data-tint="code"] { border-left:3px solid var(--amber); }
  .card[data-tint="cw"]   { border-left:3px solid var(--plum); }
  .card[data-tint="proj"] { border-left:3px solid var(--wsl); }
  .cardhead { font-size:12px; letter-spacing:1.6px; text-transform:uppercase;
              color:var(--ink); margin:2px 4px 8px; display:flex;
              align-items:center; gap:8px; flex-wrap:wrap; }
  .cardsub { letter-spacing:0; text-transform:none; color:var(--muted);
             font-size:12px; font-weight:normal; }
  .chip { width:10px; height:10px; border-radius:3px; display:inline-block; }
  .chip-chat { background:var(--blue); } .chip-code { background:var(--amber); }
  .chip-cw { background:var(--plum); } .chip-proj { background:var(--wsl); }
  summary { cursor:pointer; list-style:none; }
  details:not([open]) > *:not(summary) { display:none !important; }
  summary::-webkit-details-marker { display:none; }
  summary:focus-visible { outline:2px solid var(--blue); outline-offset:2px; border-radius:6px; }
  summary.plat::before, summary.cardhead::before {
    content:'▸'; display:inline-block; margin-right:6px; color:var(--muted);
    transition:transform 120ms ease; }
  details[open] > summary.plat::before, details[open] > summary.cardhead::before {
    transform:rotate(90deg); }
  @media (prefers-reduced-motion: reduce){ summary.plat::before, summary.cardhead::before { transition:none; } }
  .cnt { font-size:11px; color:var(--muted); background:#F3EFE6; border-radius:9px;
         padding:1px 8px; margin-left:4px; font-weight:normal; letter-spacing:0; text-transform:none; }
  .platd { margin:6px 0; }
  .plat { font-size:13.5px; font-weight:bold; margin:12px 6px 2px; }
  .subgrp { font-size:12.5px; font-style:italic; color:var(--muted); margin:8px 6px 2px 18px; }

  label { display:flex; align-items:center; gap:9px; min-height:44px;
          scroll-margin-top:110px;
          padding:8px 10px; margin:1px 0; border-radius:9px; cursor:pointer;
          font-size:14px; line-height:1.35; }
  label:hover { background:#F7F4EC; }
  label:has(input:checked) { background:#F2F6F2; }
  label.i1 { margin-left:14px; } label.i2 { margin-left:30px; }
  input[type=checkbox] { accent-color:var(--blue); width:17px; height:17px;
                         flex:0 0 auto; cursor:pointer; scroll-margin-top:120px; }
  input[type=checkbox]:focus-visible { outline:2px solid var(--blue); outline-offset:2px; }
  .lbl { flex:1; min-width:0; }
  .tick { width:3px; align-self:stretch; border-radius:2px; flex:0 0 auto; }
  .tick-mac{background:var(--mac);} .tick-win{background:var(--win);}
  .tick-wsl{background:var(--wsl);} .tick-web{background:var(--web);}
  .tick-acct{background:var(--blue);} .tick-quiet{background:#C9C3B6;}
  .tick-cw{background:var(--plum);}
  .inlinetick { display:inline-block; width:8px; height:11px; vertical-align:-1px; margin-right:2px; }
  label.scopedim { opacity:.55; }
  .scopenote { color:var(--amber); font-size:11.5px; font-style:italic; }
  .fine { font-size:12px; color:var(--muted); font-style:italic; margin:4px 4px 0; }

  #canvas { position:sticky; top:64px; height:calc(100vh - 86px);
            display:flex; flex-direction:column; min-width:0; }
  .canvasbar { display:flex; align-items:center; gap:12px; margin-bottom:8px; }
  .canvasbar h2 { font-family:Georgia, serif; font-weight:normal; font-size:17px;
                  margin-right:auto; }
  #fitbtn { border:1px solid var(--line); background:#FFFFFF; color:var(--ink);
            font-size:12.5px; border-radius:8px; padding:6px 12px; cursor:pointer; }
  #fitbtn:hover { border-color:var(--blue); }
  #hints { font-size:12.5px; color:var(--amber); margin-bottom:6px; min-height:0; }
  #hints div { margin:2px 0; }
  #diagram { background:#FFFFFF; border:1px solid var(--line); border-radius:12px;
             padding:12px; overflow:auto; flex:1; min-height:280px;
             -webkit-overflow-scrolling:touch; transition:opacity 120ms ease; }
  #diagram.dim { opacity:0.35; }
  #diagram svg { max-width:none !important; }
  #diagram.fit svg { width:100% !important; height:auto !important; max-width:100% !important; }
  .emptystate { color:var(--muted); font-size:14px; padding:28px 18px; }
  .emptystate b { font-family:Georgia, serif; font-weight:normal; font-size:17px;
                  display:block; margin-bottom:6px; color:var(--ink); }
  .err { color:#A0552F; font-size:13.5px; }

  .syncpanel { font-size:12.5px; background:#FFFFFF; border:1px solid var(--line);
               border-radius:10px; padding:8px 12px; margin-bottom:8px; line-height:1.45; }
  .syncpanel .insync b { color:var(--wsl); font-weight:bold; }
  .syncpanel .notsync b { color:var(--win); font-weight:bold; }
  .syncpanel .syncnote { color:var(--muted); font-style:italic; font-size:11.5px; margin-top:2px; }
  .syncitem { display:block; padding:1px 0 1px 12px; }
  .syncitem .swho { color:var(--muted); font-size:11.5px; }
  .syncctl { float:right; }
  .syncctl button { border:1px solid var(--line); background:#FFF; color:var(--blue);
                    font-size:11px; border-radius:7px; padding:3px 9px; cursor:pointer; }
  .legend { margin-top:5px; font-size:11.5px; color:var(--muted); }
  .legend summary { cursor:pointer; color:var(--blue); }
  .legend dl { margin:4px 0 0 4px; }
  .legend dt { font-weight:bold; color:var(--ink); margin-top:3px; }
  .legend dd { margin:0 0 0 12px; }
  #syncmob { display:none; }

  #mobilebar { display:none; }

  @media (prefers-reduced-motion: reduce){
    html { scroll-behavior:auto; }
    #diagram { transition:none; }
  }
  @media (max-width: 900px){
    .layout { grid-template-columns:1fr; padding:16px 12px 90px; gap:14px; }
    h1 { font-size:19px; }
    #canvas { position:static; height:auto; }
    #syncdesk { display:none; }
    #syncmob { display:block; flex-basis:100%; font-size:11.5px; padding:6px 10px;
               margin:6px 0 0; max-height:96px; overflow-y:auto; }
    #diagram { min-height:240px; max-height:70vh; }
    #mobilebar.show { display:flex; position:fixed; left:0; right:0; bottom:0; z-index:40;
      background:#FFFFFF; border-top:1px solid var(--line); padding:10px 16px;
      align-items:center; gap:12px;
      padding-bottom:calc(10px + env(safe-area-inset-bottom)); }
    #mobilebar .barcount { font-size:13px; color:var(--muted); margin-right:auto; }
    #viewmap { border:1.2px solid var(--blue); background:#EEF3F8; color:var(--ink);
               font-size:14px; border-radius:9px; padding:9px 16px; cursor:pointer; }
  }
</style>
</head>
<body>
<header>
  <h1>Which ways do you use Claude?</h1>
  <label class="scopewrap">I&rsquo;m interested in
    <select id="scope">
      <option value="across" selected>remembered across projects/repos</option>
      <option value="within">remembered within one project/repo</option>
      <option value="both">both</option>
    </select>
  </label>
  <span id="selcount">0 contexts</span>
  <button id="clearall">Clear all</button>
  <div id="syncmob" class="syncpanel"></div>
</header>

<div class="layout">
  <div id="panel">
    <p class="lede">Check every way you use Claude. The map of what Claude remembers assembles as you go &mdash; what gets in, where it lives, and how it comes back out.</p>
__TREE__
  </div>

  <div id="canvas">
    <div class="canvasbar">
      <h2>What Claude remembers &mdash; your selection</h2>
      <button id="fitbtn">Fit width</button>
    </div>
    <div id="syncdesk" class="syncpanel"></div>
    <div id="hints"></div>
    <div id="diagram"></div>
  </div>
</div>

<div id="mobilebar">
  <span class="barcount" id="barcount"></span>
  <button id="viewmap">View map</button>
</div>

<script>
window.addEventListener('error', e => {
  const d = document.getElementById('diagram');
  if (d) d.insertAdjacentHTML('afterbegin', '<p class="err">Page error: '+(e.message||'unknown')+'</p>');
});
__GENERATOR__
const MERMAID_OK = typeof mermaid !== 'undefined';
if (MERMAID_OK) mermaid.initialize({ startOnLoad:false, securityLevel:'loose', theme:'neutral',
                                     flowchart:{ useMaxWidth:false } });
const $ = id => document.getElementById(id);
const IDS = ['ch_standalone','ch_project','duet',
  'pj_coord','pj_thread_cloud','pj_thread_local',
  'mac_app_local','mac_app_web','mac_cli','mac_vscode',
  'win_app_local','win_app_web','win_app_rc_wsl','win_cli_native','win_cli_wsl',
  'win_vscode_wsl','win_vscode_local','code_web',
  'cw_remote_project','cw_remote_noproj','cw_local_project','cw_local_noproj'];

const EMPTY_HTML = '<div class="emptystate"><b>Nothing mapped yet.</b>Check a context on the left to see what Claude remembers there. Add more and watch the stores and flows connect.</div>';

let renderCount = 0, timer = null, renderSeq = 0;

function selection(){ const s = {}; IDS.forEach(i => s[i] = $(i).checked); return s; }
function countChecked(){ return IDS.filter(i => $(i).checked).length; }

const GROUPS = {
  chat:['ch_standalone','ch_project','duet'],
  proj:['pj_coord','pj_thread_cloud','pj_thread_local'],
  mac:['mac_app_local','mac_app_web','mac_cli','mac_vscode'],
  win:['win_app_local','win_app_web','win_app_rc_wsl','win_cli_native','win_cli_wsl','win_vscode_wsl','win_vscode_local'],
  cw:['cw_remote_project','cw_remote_noproj','cw_local_project','cw_local_noproj'],
};
GROUPS.code = [...GROUPS.mac, ...GROUPS.win, 'code_web'];

function updateBadges(){
  document.querySelectorAll('.cnt').forEach(el => {
    const ids = GROUPS[el.dataset.grp];
    const n = ids.filter(i => $(i).checked).length;
    el.textContent = n + ' of ' + ids.length + ' selected';
  });
}

const SCOPE_LACKS = {
  across: ['code_web','mac_app_web','win_app_web'],
  within: ['ch_standalone','cw_remote_noproj'],
  both: [],
};
const SCOPE_NOTE = {
  across: '\u2014 remembers nothing across repos',
  within: '\u2014 remembers nothing project-scoped',
};
function updateScopeUI(){
  const scope = $('scope').value;
  ['code_web','mac_app_web','win_app_web','ch_standalone','cw_remote_noproj'].forEach(id => {
    const el = $(id), row = el.closest('label'), note = row.querySelector('.scopenote');
    const lacks = SCOPE_LACKS[scope].includes(id);
    el.disabled = lacks && !el.checked;
    row.classList.toggle('scopedim', lacks);
    note.textContent = lacks ? SCOPE_NOTE[scope] : '';
  });
}

function updateChrome(){
  updateScopeUI();
  updateBadges();
  const n = countChecked();
  $('selcount').textContent = n + (n === 1 ? ' context' : ' contexts');
  $('barcount').textContent = n + (n === 1 ? ' context mapped' : ' contexts mapped');
  $('mobilebar').classList.toggle('show', n > 0);
}

async function renderNow(){
  const seq = ++renderSeq;
  const { code, hints, empty } = compose(selection());
  $('hints').innerHTML = hints.map(h => '<div>&#9432; '+h+'</div>').join('');
  const d = $('diagram');
  if (empty){ d.classList.remove('dim'); d.innerHTML = EMPTY_HTML; return; }
  if (!MERMAID_OK){
    d.innerHTML = '<p class="err">The diagram renderer (mermaid, from cdnjs.cloudflare.com) failed to load. Check the console/network for the script request, then reload.</p>'
      + '<details style="margin-top:10px"><summary style="cursor:pointer;color:#4A6B8F">Show this map&rsquo;s Mermaid source instead</summary><pre style="white-space:pre-wrap;font-size:12px;margin-top:8px">'
      + code.replace(/&/g,'&amp;').replace(/</g,'&lt;') + '</pre></details>';
    return;
  }
  d.classList.add('dim');
  try{
    const { svg } = await mermaid.render('m'+(++renderCount), code);
    if (seq !== renderSeq) return;            // a newer selection superseded this render
    d.innerHTML = svg;
    if (!userScrolled) centerDiagram();
  }catch(err){
    if (seq !== renderSeq) return;
    d.innerHTML = '<p class="err">Could not render: '+err.message+'</p><pre style="white-space:pre-wrap;font-size:11px">'+code.replace(/&/g,'&amp;').replace(/</g,'&lt;')+'</pre>';
  }
  d.classList.remove('dim');
}

// At actual size the map is wider than its frame and its content sits mid-canvas, so
// opening at the top-left shows blank space and clips the diagram. Center it instead,
// until the reader scrolls it themselves.
let userScrolled = false;
function centerDiagram(){
  const d = $('diagram');
  if (d.classList.contains('fit')) return;
  d.scrollLeft = Math.max(0, (d.scrollWidth - d.clientWidth) / 2);
  d.scrollTop = Math.max(0, (d.scrollHeight - d.clientHeight) / 2);
}
['wheel','touchstart','pointerdown','keydown'].forEach(ev =>
  $('diagram').addEventListener(ev, () => { userScrolled = true; }, { passive:true }));

function scheduleRender(){
  updateChrome();
  updateSync();
  clearTimeout(timer);
  timer = setTimeout(renderNow, 220);
}

// checking a Remote-controlling box checks its host CLI; unchecking the host releases the RC box
const IMPLIES = { win_app_rc_wsl:'win_cli_wsl' };
function propagate(id){
  if (IMPLIES[id] && $(id).checked) $(IMPLIES[id]).checked = true;
  for (const [rc, host] of Object.entries(IMPLIES))
    if (host === id && !$(id).checked) $(rc).checked = false;
}

// ----- glanceable sync summary -----
const SESSIONS = [
  ['ch_standalone','Standalone chats',['chatmem','chatsearch','prefs']],
  ['ch_project','Project chats',['projmem','chatmem','prefs']],
  ['duet','Claude Duet',['chatmem','chatsearch','duetnotes']],
  ['pj_coord','Project conversation (coordinator)',['pjmem','pjins','prefs']],
  ['pj_thread_cloud','Project threads (cloud)',['pjmem','pjins','repo','prefs']],
  ['pj_thread_local','Project threads (your computer)',['pjins']],
  ['mac_app_local','Desktop app (Mac)',['macumd','macauto','repo']],
  ['mac_cli','CLI (Mac)',['macumd','macauto','repo']],
  ['mac_vscode','VS Code (Mac)',['macumd','macauto','repo']],
  ['win_app_local','Desktop app (Windows)',['winumd','winauto','repo']],
  ['win_cli_native','CLI (Windows)',['winumd','winauto','repo']],
  ['win_vscode_local','VS Code (Windows)',['winumd','winauto','repo']],
  ['win_cli_wsl','CLI (WSL)',['wslumd','wslauto','repo']],
  ['win_vscode_wsl','VS Code (WSL)',['wslumd','wslauto','repo']],
  ['cw_remote_project','Tasks in the cloud, in a project',['chatmem','projmem','prefs']],
  ['cw_remote_noproj','Tasks in the cloud (no project)',['chatmem','prefs']],
  ['cw_local_project','Tasks on your computer, in a project',['cwmem','cwfi','prefs']],
  ['cw_local_noproj','Tasks on your computer (no project)',['cwfi','prefs']],
];
const SCOPE_OF = {
  chatmem:'across', chatsearch:'across', prefs:'across', macumd:'across', winumd:'across', wslumd:'across',
  projmem:'within', repo:'within', macauto:'within', winauto:'within', wslauto:'within', cwmem:'within',
  cwfi:'within', pjmem:'within', pjins:'within', duetnotes:'across',
};
const WINPATH = ['C:','Users','you','.claude'].join(String.fromCharCode(92));
const STORE_BRIEF = {
  chatmem:'Your memory',
  chatsearch:'Past chats (searched when you ask)',
  prefs:'Instructions for Claude',
  projmem:'Project memory',
  pjmem:'Project memory files (Projects with threads)',
  pjins:'Project instructions',
  duetnotes:'Duet working notes',
  repo:'CLAUDE.md (repo; AGENTS.md fallback)',
  macumd:'Mac home \u2014 User CLAUDE.md', winumd:'Windows home \u2014 User CLAUDE.md', wslumd:'WSL home \u2014 User CLAUDE.md',
  macauto:'Mac home \u2014 Auto memory', winauto:'Windows home \u2014 Auto memory', wslauto:'WSL home \u2014 Auto memory',
  cwmem:'Memory kept with tasks on this computer',
  cwfi:'Folder instructions',
};
const STORE_FULL = {
  chatmem:'Your memory (Settings → Your Claude → Manage): topics Claude saves as you chat, used across your chats, Claude Duet and tasks in the cloud',
  chatsearch:'Past chats: searched when you ask, under the Search and reference chats toggle, which also covers Claude Duet',
  prefs:'Instructions for Claude (Settings → Your Claude): free-text preferences that apply to every conversation; Cowork’s Global instructions setting is now part of it',
  projmem:'Project memory: one per classic project, the same in its chats and its tasks, used alongside your memory unless “Use account memory” is off',
  pjmem:'Project memory files (Projects with a coordinator): notes Claude keeps about the project — a MEMORY.md index every cloud thread reads at start, plus files opened when needed',
  pjins:'Project instructions (Project settings → General): text sent to each new thread and to the project conversation',
  duetnotes:'Duet working notes: kept by Claude Duet; they don’t appear in Settings',
  repo:'Project notes file \u2014 CLAUDE.md (or AGENTS.md when no CLAUDE.md, Claude Code v2.1.277+), saved in the repo',
  macumd:'Mac file system (~/.claude) \u2014 user CLAUDE.md: your instructions, all projects on this Mac',
  winumd:'Windows file system (' + WINPATH + ') \u2014 user CLAUDE.md: your instructions, all projects on this side',
  wslumd:'WSL file system (~/.claude) \u2014 user CLAUDE.md: your instructions, all projects on this side',
  macauto:'Mac file system (~/.claude) \u2014 auto memory: Claude\u2019s own notes, one set per project',
  winauto:'Windows file system (' + WINPATH + ') \u2014 auto memory: Claude\u2019s own notes, one set per project',
  wslauto:'WSL file system (~/.claude) \u2014 auto memory: Claude\u2019s own notes, one set per project',
  cwmem:'Memory kept with tasks on this computer: memory from tasks that ran only on your computer stays with those tasks',
  cwfi:'Folder instructions: added when you select a local folder on desktop — you or Claude writes them, and Claude can update them mid-session',
};
const LEGEND_HTML = '<details class="legend"><summary>Legend</summary><dl>'
  + '<dt>Your memory</dt><dd>Claude\u2019s account-level memory: topics Claude saves as you chat or when you say \u201cremember this\u201d, listed under Topics in Settings \u2192 Your Claude \u2192 Manage. From time to time Claude reviews them in the background, linking related notes and merging duplicates. Cross-project. The older daily chat summary remains only in a few Team and Enterprise organizations.</dd>'
  + '<dt>Past chats (searched when you ask)</dt><dd>Not a memory store: Claude searches your earlier chats when you ask, under the Search and reference chats toggle, which also decides whether Claude Duet can search them. In a project, search stays inside that project.</dd>'
  + '<dt>Instructions for Claude</dt><dd>The free-text box in claude.ai Settings (\u201cInstructions\u201d in the app). The Settings page: \u201cClaude will keep these in mind across chats and Cowork within Anthropic\u2019s guidelines.\u201d Docs add: account-wide, \u201capplied to all of your conversations.\u201d Now at Settings \u2192 Your Claude (older layout: Settings \u2192 Account).</dd>'
  + '<dt>Project memory</dt><dd>A separate memory for each classic project, the same one in its chats and its tasks. Anthropic: \u201cWhile working in a project, Claude uses the project\u2019s memory alongside your memory from chats outside of projects\u201d, but not memory from other projects; turn off \u201cUse account memory\u201d on the project\u2019s page to keep it fully separate.</dd>'
  + '<dt>CLAUDE.md (repo; AGENTS.md fallback)</dt><dd>The project notes file saved with the repo, read at session start by whatever opens it. By default, Claude Code v2.1.277+ reads <code>AGENTS.md</code> when no project <code>CLAUDE.md</code> or <code>CLAUDE.local.md</code> exists in the working directory or above. When both files exist, <code>CLAUDE.md</code> takes precedence; the two files are not combined automatically. Project instructions in <code>/config</code> can change this choice. See the <a href="https://code.claude.com/docs/en/memory#agents-md">instruction-file docs</a>. The v2.1.281+ expansion to Amazon Bedrock, Google Vertex AI, Microsoft Foundry, LLM gateways, and sessions with telemetry disabled is documented in the <a href="https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21281">Claude Code changelog</a>.</dd>'
  + '<dt>User CLAUDE.md (Mac / Windows / WSL)</dt><dd>In that side\u2019s <code>~/.claude</code> (Windows: <code>' + WINPATH + '</code>): your instructions for every project on that side. Cross-project, but each side keeps its own file.</dd>'
  + '<dt>Auto memory (Mac / Windows / WSL)</dt><dd>Claude\u2019s own notes (auto memory) \u2014 one set per project, per side by default. <code>autoMemoryDirectory</code> can relocate them into a repo-tracked folder; <code>permissions.blockReadsOutsideWorkingDirectories</code> blocks repository-chosen memory even inside the repo. At startup, <code>MEMORY.md</code> loads its first 200 lines or 25KB, whichever comes first; topic files load on demand. See the <a href="https://github.com/Adam-S-Daniel/claude-memory-map/blob/main/docs/portable-memory.md">portable-memory guide</a> for limits and caveats.</dd>'
  + '<dt>Memory kept with tasks on this computer</dt><dd>Tasks that ran only on your computer keep their memory with those tasks; it is not shared with chat. When Claude Desktop moved a project made from a local folder to your account, a copy of its memory went with it, and from then on the project keeps one memory there.</dd>'
  + '<dt>Folder instructions</dt><dd>Instructions added when you select a local folder on desktop. You write them or Claude does — it can update them mid-session. Tasks in the cloud reach them only while the desktop app is open and the folder is connected.</dd>'
  + '<dt>One memory across chat, Duet and tasks in the cloud</dt><dd>Anthropic: “Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud; Cowork sessions that run locally on your computer don’t use memory.” Claude Duet “also uses and adds to your memory”. The Cowork Global instructions setting is now part of Instructions for Claude. Claude Code’s memory (CLAUDE.md, auto memory) is not part of this store.</dd>'
  + '<dt>Project memory files (Projects with threads)</dt><dd>In a project with a coordinator: notes Claude keeps about the project, stored as files. Every cloud thread reads the index file <code>MEMORY.md</code> when it starts and opens the other files when it needs them; the project conversation works from recent messages, recent threads and project memory. View or delete the files at Project settings → Memory. A thread on your computer starts without them. See the <a href="https://code.claude.com/docs/en/claude-projects">Projects docs</a>.</dd>'
  + '<dt>Project instructions</dt><dd>Text sent to each new thread and to Claude in the project conversation, up to 16,000 characters (Project settings → General).</dd>'
  + '<dt>Duet working notes</dt><dd>Anthropic says Claude Duet “also keeps some working notes that don’t appear in Settings.” Where they are stored isn’t documented.</dd>'
  + '<dt>Tasks & delivered files</dt><dd>Tasks in the cloud and the files Claude delivers are saved to your Claude account and reopen on any surface — storage you can revisit, not memory Claude recalls on its own. Search covers your chats and new conversations but not older Cowork tasks; find those by name in Recents, or in Library with the new look.</dd>'
  + '</dl></details>';
let labelMode = 'brief';
function storeLabel(s){
  const map = labelMode === 'brief' ? STORE_BRIEF : STORE_FULL;
  return map[s];
}
function updateSync(){
  const ctxs = SESSIONS.filter(([id]) => $(id).checked).map(([,name,st]) => ({name, st}));
  if ($('code_web').checked || $('mac_app_web').checked || $('win_app_web').checked)
    ctxs.push({name:'Claude Code on the web (cloud sessions)', st:['repo']});
  const scope = $('scope').value;
  if (scope !== 'both')
    ctxs.forEach(c => { c.st = c.st.filter(s => SCOPE_OF[s] === scope); });
  const notes = [];
  const item = (s, who) => '<div class="syncitem">' + storeLabel(s)
    + (who ? ' <span class="swho">— only in: ' + who.join(', ') + '</span>' : '') + '</div>';
  let html;
  let cover = {};
  if (ctxs.length === 0){
    html = '<div class="insync"><b>In sync across your selection:</b> —</div>'
         + '<div class="notsync"><b>Kept separate:</b> —</div>';
  } else {
    ctxs.forEach(c => c.st.forEach(s => { (cover[s] = cover[s] || []).push(c.name); }));
    const inSync = [], notSync = [];
    for (const [s, who] of Object.entries(cover))
      (who.length === ctxs.length ? inSync : notSync).push([s, who]);
    if (ctxs.length === 1) notes.push('Only one context selected — nothing to sync across yet.');
    if (cover.repo) notes.push('Repo instruction sync assumes the contexts open the same repo.');
    html = '<div class="insync"><b>In sync across your selection:</b>'
      + (inSync.length ? inSync.map(([s]) => item(s)).join('') : ' None') + '</div>'
      + '<div class="notsync"><b>Kept separate:</b>'
      + (notSync.length ? notSync.map(([s,who]) => item(s, who)).join('') : ' None') + '</div>';
  }
  const cwAnySel = GROUPS.cw.some(i => $(i).checked);
  if (cwAnySel)
    notes.push('Anthropic: "Memory is shared between Chat and Claude Cowork when Cowork runs in the cloud; Cowork sessions that run locally on your computer don’t use memory."');
  if ($('ch_project').checked)
    notes.push('Project chats use the project’s memory alongside your account memory, unless “Use account memory” is off on the project’s page. A chat started with memory off uses neither.');
  if ($('pj_thread_local').checked)
    notes.push('A thread on your computer starts with the project’s instructions, but not with its memory files; it is a Claude Code session there and uses that computer’s Claude Code setup.');
  if ($('duet').checked)
    notes.push('Claude Duet uses and adds to your memory; its working notes don’t appear in Settings.');
  const cwRemoteSel = $('cw_remote_project').checked || $('cw_remote_noproj').checked;
  if (cover.cwfi && cwRemoteSel)
    notes.push('Tasks in the cloud reach folder instructions only while the desktop app is open and the folder is connected.');
  html += notes.map(n => '<div class="syncnote">'+n+'</div>').join('');
  const controls = '<div class="syncctl"><button id="labelmode">'
    + (labelMode === 'brief' ? 'Full labels' : 'Brief labels') + '</button></div>';
  const legend = labelMode === 'brief' ? LEGEND_HTML : '';
  $('syncdesk').innerHTML = controls + html + legend;
  // the phone layout hides #syncdesk, so it needs its own (class-keyed, not duplicate-id) toggle
  $('syncmob').innerHTML = controls.replace('id="labelmode"', 'class="labelmode-m"') + html + legend;

}

IDS.forEach(i => $(i).addEventListener('change', () => { propagate(i); scheduleRender(); }));
$('clearall').addEventListener('click', () => {
  IDS.forEach(i => { $(i).checked = false; });
  scheduleRender();
});
$('fitbtn').addEventListener('click', () => {
  const fit = $('diagram').classList.toggle('fit');
  $('fitbtn').textContent = fit ? 'Actual size' : 'Fit width';
  if (!fit){ userScrolled = false; centerDiagram(); }
});
$('scope').addEventListener('change', () => { updateScopeUI(); updateSync(); });
document.addEventListener('click', e => {
  if (e.target && e.target.closest && e.target.closest('#labelmode, .labelmode-m')){
    labelMode = labelMode === 'brief' ? 'full' : 'brief';
    updateSync();
  }
});
$('viewmap').addEventListener('click', () =>
  $('canvas').scrollIntoView({ block:'start', behavior:'smooth' }));

if (window.matchMedia('(max-width: 900px)').matches){
  $('diagram').classList.add('fit');
  $('fitbtn').textContent = 'Actual size';
}
updateChrome();
updateSync();
$('diagram').innerHTML = EMPTY_HTML;
</script>
</body>
</html>
'''

html = HTML.replace('__TREE__', TREE).replace('__GENERATOR__', JS_GENERATOR)
(pathlib.Path(__file__).parent.parent / 'index.html').write_text(html)
print('index.html written:', len(html), 'bytes')
