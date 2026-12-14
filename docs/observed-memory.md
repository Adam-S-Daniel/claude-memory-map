# Observed memory: what real sessions read and wrote

The map in this repo is built from documentation. This page is the other half:
what Claude sessions on one real account were **seen** to load, read and write,
counted from their transcripts by [`scripts/observe_memory.py`](../scripts/observe_memory.py).
The public result is [`data/observed-memory.json`](../data/observed-memory.json).

## What the collector reads

It reads files that are already on the machine. It makes no network request,
asks no model and sends nothing anywhere.

| Input | Shape | What it gives |
|---|---|---|
| Claude Code transcripts | `<root>/**/*.jsonl`, one root per side (`wsl`, `windows`, `linux`, `macos`, `desktop-app`) | the `entrypoint`, the version, `instructions` attachments (each file the harness loaded, with its type: User, Project, AutoMem, Local), `nested_memory`, `skill_listing` and hook attachments, tool calls, compaction and Remote Control records |
| A compact extract of cloud session logs | `<dir>/**/<session id>.jsonl[.gz]`, one event per line with a kind `k`: `u` user text, `t` tool call, `h` hook, `c` compaction | tool calls, hooks and injected blocks of sessions that ran in the cloud |
| The account's cloud session list | one JSON object per line: `id`, `origin_kind`, `environment_kind`, `tags`, `cc_version`, `created_at` | the surface and the runtime of each cloud session |

The surface rules are vendored from the usage dashboard's collector
(`Get-SessionSurface` and `Get-CloudKind` in `collector/Timeline.psm1` of
[ai-usage-dashboard](https://github.com/Adam-S-Daniel/ai-usage-dashboard)), with one addition that the code comments name.

Each store is counted in up to three ways:

- **loaded (L)**: the harness injected it (an `instructions` attachment, a hook, a wrapped block in a user turn);
- **read (R)**: a tool call in the session read it;
- **wrote (W)**: a tool call in the session wrote it.

## How to run it

Every location comes from the command line or the environment. Nothing is hard-coded.

```bash
python3 scripts/observe_memory.py \
  --transcripts wsl="$HOME/.claude/projects" \
  --transcripts windows="/path/to/windows/home/.claude/projects" \
  --transcripts desktop-app="/path/to/app-data/local-agent-mode-sessions" \
  --cloud-events "/path/to/cloud/events" \
  --cloud-session-list "/path/to/cloud/sessions_list.jsonl"
```

`OBSERVE_MEMORY_TRANSCRIPTS` (entries separated by `:`), `OBSERVE_MEMORY_CLOUD_EVENTS`
and `OBSERVE_MEMORY_CLOUD_SESSION_LIST` stand in for the flags. With no input the
script stops with a message that says which flag is missing. Times are US Eastern
(`--tz` changes it). Tests: `npm run test:observe`.

The run behind this page read 10,108 session transcripts (about 5 GB) in 13 seconds.

## Privacy rules

- The **private** report (one line per session, with its id and path) is written
  outside the repository, by default under `${XDG_STATE_HOME:-~/.local/state}/claude-memory-map/`.
  The script refuses a `--private-out` inside the repository.
- The **public** file holds counts only: per surface and side, the number of
  sessions, the first and last month, the Claude Code version range, and per store
  the number of sessions that loaded, read and wrote it. No session ids, paths,
  repository or project names, user names, host names, emails or message text.
- A label copied from the data (an entrypoint, an attachment type, a runtime kind)
  is published only when it is a short lowercase token; anything else becomes `other`.
- Any count of 1 or 2 is published as `"<3"`. A group with fewer than 3 sessions
  also hides its months and versions. Zero stays zero.

## Findings from the first real run (December 2026)

Every statement below is marked **observed** (with its count) or **inferred**.
L, R and W are sessions that loaded, read and wrote the store; `·` means not
observed. "Not observed" is not "does not happen": see the limits at the end.

### Surface by store

| Surface | Side | Sessions | User CLAUDE.md | Project CLAUDE.md | Project AGENTS.md | Auto memory index | Auto memory files | Nested CLAUDE.md | SessionStart hook | Hook names CLAUDE.md | Skills listing | Session-context block | Project instructions block | Project-memory block | Project memory tool | Memory tool /channel_private/ | Memory tool /account/ | Project files | Team memory folder |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cli | windows | 32 | L 28 | L 14 | L 14, R <3, W <3 | L 4 | R <3 | L <3 | L 20 | L 20 | L 29 | · | · | · | · | · | · | · | · |
| cli | wsl | 263 | L 123, W <3 | L 50, R <3, W <3 | L 50, R 40, W 31 | L 75 | R 42, W 32 | L 30 | L 106 | L 54 | L 241 | · | · | · | · | · | · | R <3 | · |
| cloud-from-cli | remote-control-device | 31 | · | · | · | · | R <3 | · | · | · | · | · | · | · | · | · | · | R <3 | · |
| cloud-from-desktop | cloud-sandbox | 8 | · | · | W <3 | · | · | · | L 8 | L <3 | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-sandbox | 93 | · | R <3, W <3 | R 3, W 13 | · | R <3 | · | L 90 | L 9 | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | remote-control-device | 14 | · | · | · | · | R <3 | · | L <3 | L <3 | · | · | · | · | · | · | · | · | · |
| cloud-from-web | cloud-sandbox | 16 | · | · | W <3 | · | R <3 | · | L 15 | L 5 | · | · | · | · | · | · | · | · | · |
| cloud-other | cloud-sandbox | 114 | · | · | R 29, W <3 | · | · | · | L 113 | L 4 | · | · | · | · | · | · | · | · | · |
| cloud-other | remote-control-device | 3 | · | · | W <3 | · | R <3, W 3 | · | · | · | · | · | · | · | · | · | · | · | · |
| cowork | desktop-app | 17 | L <3 | · | · | · | · | · | L <3 | L <3 | L 17 | · | · | · | · | · | · | · | · |
| cowork-remote | cloud-sandbox | 10 | · | · | R <3 | · | · | · | L 3 | · | · | · | · | · | · | · | · | · | · |
| desktop-code | windows | 291 | L 287 | L 226 | L 226, R <3, W <3 | L 34 | R 13, W 5 | L 14 | L 268 | L 267 | L 291 | · | · | · | · | · | · | R <3 | · |
| duet-with-project-tags | cloud-ccs | 86 | · | R <3 | R <3 | · | · | · | · | · | · | L 55 | L 55 | L 45 | R 6, W 5 | R 13, W 12 | R 4, W <3 | R 12, W 13 | · |
| duet-with-project-tags | cloud-sandbox | 157 | · | · | R <3 | · | · | · | L 4 | L 4 | · | L 93 | L 93 | · | R 4, W 3 | R <3, W <3 | · | R 33, W 40 | R 7 |
| entrypoint:sdk-cli | windows | 6 | L 6 | L <3 | L <3 | L 5 | · | · | L 6 | L 6 | L 6 | · | · | · | · | · | · | · | · |
| entrypoint:sdk-cli | wsl | 4499 | L 622 | L 246, R <3 | L 227, R 309, W 3 | L 175 | R 38, W 24 | L 58 | L 508 | L 475 | L 4488 | · | · | · | · | · | · | R 17 | · |
| no-entrypoint | windows | 5 | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| no-entrypoint | wsl | 57 | L 11 | · | · | L 11 | R <3, W <3 | L 3 | L 8 | L <3 | L 11 | · | · | · | · | · | · | · | · |
| project-coordinator | cloud-ccs | 226 | · | · | · | · | · | · | · | · | · | L 226 | · | L 181 | R 62, W 56 | R <3, W <3 | · | R 14, W <3 | · |
| project-coordinator | cloud-sandbox | 119 | · | · | · | · | · | · | L 11 | · | · | L 119 | · | · | R 34, W 34 | · | · | R <3 | R <3, W <3 |
| project-session-on-device | windows | 24 | L 24 | · | R 7, W <3 | L 23 | R 9, W <3 | L 18 | L 24 | L 24 | L 24 | · | · | · | · | · | · | R <3 | · |
| project-session-on-device | wsl | 70 | L 70 | · | R <3 | L 70 | R <3, W 4 | L 16 | L 70 | L 70 | L 70 | · | · | · | · | · | · | R 11, W 3 | W <3 |
| project-thread | cloud-sandbox | 526 | · | · | R <3, W 5 | · | R 7, W <3 | · | L 21 | L 8 | · | L 525 | L 7 | L 18 | · | R 17, W 10 | · | R 243, W 147 | R 198, W 191 |
| routine | cloud-sandbox | 446 | · | · | · | · | · | · | L 56 | L 54 | · | · | · | · | · | · | · | · | · |
| subagent | desktop-app | 8 | · | · | · | · | · | · | · | · | L 5 | · | · | · | · | · | · | · | · |
| subagent | windows | 168 | L 143 | L 96, R <3, W <3 | L 96, R 17, W 9 | L 35 | R <3, W <3 | L 24 | · | · | L 164 | · | · | · | · | · | · | R <3 | · |
| subagent | wsl | 2816 | L 1582 | L 98, R 14 | L 76, R 225, W 65 | L 1458 | R 39, W 10 | L 333 | · | · | L 2612 | · | · | · | · | · | · | · | · |

Side `cloud-sandbox` is the session list's `anthropic_cloud` runtime,
`remote-control-device` is `bridge`, and `cloud-ccs` is a third runtime kind the
list calls `ccs`. `project-session-on-device` is a local transcript whose records
carry `projectsSession: true`. `entrypoint:sdk-cli` is the CLI run by a script.

### Where the data contradicts or extends the documented model

The model is the tables in [`prototypes/SPEC.md`](../prototypes/SPEC.md).

1. **The model has no Projects surfaces.** Observed: 345 coordinator sessions,
   526 project threads in cloud sandboxes and 94 project sessions run on a device.
   The model's only project entry is a chat inside a Project (`ch_project`).
2. **The model has no Claude Duet.** Observed: 243 Duet-labeled sessions with a
   transcript, and every one of them also carries a Projects tag (0 carry the Duet
   label alone).
3. **The model has no subagent surface.** Observed: 2,992 subagent transcripts;
   1,725 of them loaded the user CLAUDE.md and 1,493 the auto memory index, so a
   subagent inherits both. Subagents also wrote auto memory files (10 on WSL).
4. **The model has no routine or phone surface.** Observed: 446 routine sessions
   with a transcript (2,100 more in the session list) and 107 sessions started
   from iOS.
5. **`code_web` is modeled as touching only the repo's CLAUDE.md.** Observed: a
   SessionStart hook injected context in 90 of 93 iOS-started cloud sessions, 15
   of 16 web-started ones and 113 of 114 other cloud sessions, and in a subset the
   hook's output names a CLAUDE.md (9, 5 and 4). A cloud sandbox can therefore hold
   a user-level CLAUDE.md that a hook or setup script put there. The model has no
   such store.
6. **Remote Control is modeled as one edge** (the desktop app driving a CLI in
   WSL). Observed: 221 of 263 WSL CLI sessions, 18 of 291 desktop sessions and 4
   of 32 Windows CLI sessions carry a Remote Control record; the session list has
   at least 561 sessions on the `bridge` runtime, started from the CLI, from iOS, from the
   desktop app and with no origin label.
7. **Project CLAUDE.md and AGENTS.md load together, not one or the other.**
   Observed: the two counts are equal wherever both appear (226 and 226 on the
   desktop, 50 and 50 in the WSL CLI). Inferred: the CLAUDE.md imports the
   AGENTS.md, so the model's "AGENTS.md when there is no CLAUDE.md" is one of two
   ways an AGENTS.md is loaded.
8. **Mechanisms the model lacks**, all observed as their own attachment or block:
   the skills listing (about 7,950 sessions), SessionStart hook context (about
   1,350 sessions with a hook result), nested CLAUDE.md loaded when a file under a
   folder is touched (about 500), and MCP server instructions (about 3,900).
9. **A team memory folder in the sandbox** (a `memory/team/` folder under the
   sandbox's temporary directory, holding Markdown notes, an index file and an
   archive folder). Observed: 198 of 526 cloud project threads read it and 191
   wrote it, mostly with shell commands. It is the most-written store in the data
   and is in no table of the model. Not shown by the transcripts: whether the
   product or the account's own instructions set this path, who else reads it and
   how long it lives.
10. **Not observed anywhere:** a `.claude/rules` file loaded (0 sessions), a user
    preferences block (0) and a `user_memory` block (0). Inferred: preferences and
    chat memory travel in the system prompt, which no transcript records, so this
    is a limit of the evidence and not a finding about the product.

### (i) The new Projects system

- **Coordinator.** Observed: all 345 coordinator sessions carry a session-context
  block; 181 of the 226 on the `ccs` runtime were handed a project-memory block;
  96 read project memory with a tool and 90 wrote it (62 and 56 on `ccs`, 34 and
  34 in sandboxes). Inferred: the coordinator is the main writer of project memory.
- **Threads.** Observed: 525 of 526 carry a session-context block; 243 read
  project files and 147 wrote them; 17 read and 10 wrote the memory tool's
  `/channel_private/` folder; 18 were handed a project-memory block and 7 a
  project-instructions block; 437 received a wake envelope and 251 a coordinator
  relay. Only 21 of 526 show a SessionStart hook. Inferred: most threads run with
  no repository hook, so repo-delivered guidance does not reach them.
- **Project memory.** Observed as three things: a block handed to the session, a
  read/update tool, and the memory tool's `/channel_private/` folder. Not observed:
  a `/channel_public/` call (0 sessions).
- **Account memory.** Observed only in Duet-labeled sessions on `ccs`: 4 read the
  memory tool's `/account/` folder and fewer than 3 wrote it.
- **Project files.** Observed read in 243 threads, 14 + fewer than 3 coordinator
  sessions and at least 11 project sessions on a device; written in 147 threads.
- **Project sessions on a device** (94). Observed: all 94 loaded the device's user
  CLAUDE.md and ran its SessionStart hook, 93 loaded its auto memory index, and
  none loaded a project CLAUDE.md at start (34 picked one up later as a nested
  load). So a project thread on a device reads that device's memory, and a thread
  in a sandbox does not.

### (ii) Claude Duet

- Observed: 243 Duet-labeled sessions, on two runtimes (157 sandbox, 86 `ccs`),
  all also tagged as Projects sessions.
- Observed: 148 were handed a project-instructions block and a session-context
  block, 45 a project-memory block and 22 another project's memory block; at least
  13 read and at least 12 wrote `/channel_private/`; 45 read and 53 wrote project files; 7 read the
  team memory folder.
- Inferred: Duet and Projects are one system seen from two apps. The map should
  draw Duet as a surface onto the same project stores, not as a separate set.

### (iii) The unified Claude app

- Observed: no session in this data carries a label for a unified app. Local
  entrypoints seen: `cli`, `sdk-cli`, `claude-desktop`, `local-agent` and none.
  Cloud origins seen: iOS, web, desktop app, CLI, Projects, and routine triggers.
- Observed: the desktop app is already three surfaces in one data folder: Code
  sessions (291, which load the Windows user CLAUDE.md, 287), Cowork (17, of
  which fewer than 3 loaded a user CLAUDE.md and 3 read a memory tool) and project
  sessions (24).
- Inferred: the unified app is a client over surfaces that keep separate memory.
  Nothing in the transcripts shows a store that only the unified app reads.

### (iv) Cloud sessions and the setup-script user CLAUDE.md

- Observed: the cloud extract carries no `instructions` records, so a CLAUDE.md
  loaded at start cannot be seen directly in a cloud session.
- Observed: a SessionStart hook ran in 90 of 93 iOS-started, 15 of 16 web-started,
  8 of 8 desktop-started and 113 of 114 other cloud sessions, and in 56 of 446
  routine sessions. Its output names a CLAUDE.md in 9, 5, fewer than 3, 4 and 54
  of them.
- Observed on devices, where the record exists: the hook names a CLAUDE.md in 267
  of 291 desktop sessions and in all 94 project sessions.
- Inferred: a user-level CLAUDE.md in a cloud sandbox exists only when a hook or
  setup script writes it, and the map should show it as a store with that source.

### (v) Remote Control

- Observed: at least 561 sessions on the `bridge` runtime in the session list (48
  with a transcript in the extract), and a Remote Control record in 221 WSL CLI, 18
  desktop, 10 scripted and 4 Windows CLI sessions.
- Observed: the 94 project sessions on a device load exactly what a local session
  loads (user CLAUDE.md, auto memory index, SessionStart hook).
- Inferred: Remote Control adds no store. It lets another surface (a phone, a
  project thread) drive a session that reads and writes the device's own stores,
  which is a path for project work to change device memory (4 such sessions wrote
  auto memory files on WSL).

### Limits of this evidence

- The system prompt is in no transcript, so anything delivered there (user
  preferences, chat memory, project instructions in some surfaces) shows as not
  observed.
- The `instructions` record is recent. Of 263 WSL CLI sessions, 123 carry one; the
  other sessions are older and show no loads at all. Read a "loaded" count against
  the group's `attachment_types.instructions`, not against its session count.
- The cloud extract covers 1,851 of 4,828 listed cloud sessions and keeps a short
  form of each event. The `listed_without_transcript` field says how many sessions
  of each group it lacks.
- A Bash command is counted as a write only when it redirects, tees, copies or
  moves into the path; other mentions count as reads. A path named but not opened
  is over-counted as a read.
- Chat on claude.ai and the mobile apps leaves no transcript on the machine, so
  chat memory and chat Projects are outside this evidence.
