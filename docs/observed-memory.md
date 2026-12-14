# Observed memory: what real sessions read and wrote

The map in this repo is built from documentation. This page is the other half:
what Claude sessions on one real account were **seen** to load, read and write,
found in their transcripts by [`scripts/observe_memory.py`](../scripts/observe_memory.py).
The public result is [`data/observed-memory.json`](../data/observed-memory.json).
It says only whether something was observed at least once. It holds no counts.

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

Each store is seen in up to three ways:

- **loaded**: the harness injected it (an `instructions` attachment, a hook, a wrapped block in a user turn);
- **read**: a tool call in the session read it;
- **wrote**: a tool call in the session wrote it.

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
script stops with a message that says which flag is missing. `npm run observe`
runs the same script. Times are US Eastern (`--tz` changes it). Tests:
`npm run test:observe`.

A run writes three files:

| Flag | File | Holds | Default |
|---|---|---|---|
| `--private-out` | per-session report | one line per session, with its id and path | `${XDG_STATE_HOME:-~/.local/state}/claude-memory-map/observed-memory-private.jsonl` |
| `--private-counts-out` | counts aggregate | session counts, first and last month, version range and per-store counts, by surface and side | the same folder, `observed-memory-counts-private.json` |
| `--public-out` | presence-only file | which stores, modes, flags and attachment types were observed | `data/observed-memory.json` in the repository |

The script refuses a `--private-out` or `--private-counts-out` that resolves
inside the repository.

To rebuild the public file from a counts aggregate you already have, without
reading any transcript:

```bash
python3 scripts/observe_memory.py --presence-from /path/to/counts.json
```

In the counts file, a number of 1 or more and the string that marks a small cell
both mean observed. Zero or a missing entry means not observed.

## The public file

Schema version 2. Top level: `schema_version`, `collector_version`, `time_zone`,
`modes` and `groups`. Each group is one surface on one side and is listed when it
had at least one session. It holds:

- `stores`: for each store seen at least once, three booleans (`loaded`, `read`, `wrote`);
- `flags`: each flag seen at least once, set to `true`;
- `attachment_types`: each attachment type seen at least once, set to `true`.

A store, flag or type that is missing from a group was not observed in it. The
only numbers in the file are the schema and collector versions. A test fails if
any other number or any month appears.

## Privacy rules

- The **private** report (one line per session, with its id and path) is written
  outside the repository. The script refuses a `--private-out` inside the repository.
- The **counts** are written only to the private counts file, outside the
  repository, and are never committed. The script refuses a `--private-counts-out`
  inside the repository.
- The **public** file holds presence only, as booleans. No session counts, months
  or version ranges. No session ids, paths, repository or project names, user
  names, host names, emails or message text.
- A label copied from the data (an entrypoint, an attachment type, a runtime kind)
  is published only when it is a short lowercase token; anything else becomes `other`.

## Findings from the first real run

Every statement below is marked **observed** or **inferred**. "Not observed" is
not "does not happen": see the limits at the end. "Not visible" means the
transcripts cannot show it. Each observed statement holds for at least one
session of the group named. The sides are `wsl`, `windows` and `desktop-app` for
devices, `cloud-sandbox` for the session list's `anthropic_cloud` runtime,
`remote-control-device` for `bridge`, and `cloud-ccs` for a third runtime kind the
list calls `ccs`. `project-session-on-device` is a local transcript whose records
carry `projectsSession: true`. `entrypoint:sdk-cli` is the CLI run by a script.

### Surface by store

Each cell lists how the store was observed in that group: **L** loaded, **R**
read, **W** wrote. A middle dot means not observed. The table holds no counts.
It is printed from the public file, and a test fails when the two disagree:

```bash
python3 scripts/observe_memory.py --table-from data/observed-memory.json
```

| Surface | Side | User CLAUDE.md | Project CLAUDE.md | Project AGENTS.md | Auto memory index | Auto memory files | Nested CLAUDE.md | SessionStart hook | Hook names CLAUDE.md | Skills listing | Session-context block | Project instructions block | Project-memory block | Project memory tool | Memory tool /channel_private/ | Memory tool /account/ | Project files | Team memory folder |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| cli | windows | L | L | L R W | L | R | L | L | L | L | · | · | · | · | · | · | · | · |
| cli | wsl | L W | L R W | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · |
| cloud-from-cli | remote-control-device | · | · | · | · | R | · | · | · | · | · | · | · | · | · | · | R | · |
| cloud-from-desktop | cloud-sandbox | · | · | W | · | · | · | L | L | · | · | · | · | · | · | · | · | · |
| cloud-from-desktop | remote-control-device | · | · | · | · | · | · | L | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-sandbox | · | R W | R W | · | R | · | L | L | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-unknown | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | remote-control-device | · | · | · | · | R | · | L | L | · | · | · | · | · | · | · | · | · |
| cloud-from-web | cloud-sandbox | · | · | W | · | R | · | L | L | · | · | · | · | · | · | · | · | · |
| cloud-other | cloud-sandbox | · | · | R W | · | · | · | L | L | · | · | · | · | · | · | · | · | · |
| cloud-other | remote-control-device | · | · | W | · | R W | · | · | · | · | · | · | · | · | · | · | · | · |
| cowork | desktop-app | L | · | · | · | · | · | L | L | L | · | · | · | · | · | · | · | · |
| cowork-remote | cloud-sandbox | · | · | R | · | · | · | L | · | · | · | · | · | · | · | · | · | · |
| desktop-code | windows | L | L | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · |
| desktop-code | wsl | L | · | · | L | · | · | · | · | L | · | · | · | · | · | · | · | · |
| duet-with-project-tags | cloud-ccs | · | R | R | · | · | · | · | · | · | L | L | L | R W | R W | R W | R W | · |
| duet-with-project-tags | cloud-sandbox | · | · | R | · | · | · | L | L | · | L | L | · | R W | R W | · | R W | R |
| entrypoint:sdk-cli | windows | L | L | L | L | · | · | L | L | L | · | · | · | · | · | · | · | · |
| entrypoint:sdk-cli | wsl | L | L R | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · |
| no-entrypoint | windows | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| no-entrypoint | wsl | L | · | · | L | R W | L | L | L | L | · | · | · | · | · | · | · | · |
| project-coordinator | cloud-ccs | · | · | · | · | · | · | · | · | · | L | · | L | R W | R W | · | R W | · |
| project-coordinator | cloud-sandbox | · | · | · | · | · | · | L | · | · | L | · | · | R W | · | · | R | R W |
| project-session-on-device | windows | L | · | R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · |
| project-session-on-device | wsl | L | · | R | L | R W | L | L | L | L | · | · | · | · | · | · | R W | W |
| project-thread | cloud-sandbox | · | · | R W | · | R W | · | L | L | · | L | L | L | · | R W | · | R W | R W |
| routine | cloud-sandbox | · | · | · | · | · | · | L | L | · | · | · | · | · | · | · | · | · |
| subagent | desktop-app | · | · | · | · | · | · | · | · | L | · | · | · | · | · | · | · | · |
| subagent | windows | L | L R W | L R W | L | R W | L | · | · | L | · | · | · | · | · | · | R | · |
| subagent | wsl | L | L R | L R W | L | R W | L | · | · | L | · | · | · | · | · | · | · | · |

### Where the data contradicts or extends the documented model

The model is the tables in [`prototypes/SPEC.md`](../prototypes/SPEC.md).

1. **The model has no Projects surfaces.** Observed: coordinator sessions, project
   threads in cloud sandboxes and project sessions run on a device. The model's
   only project entry is a chat inside a Project (`ch_project`).
2. **The model has no Claude Duet.** Observed: Duet-labeled sessions with a
   transcript, on two runtimes (`ccs` and sandbox). Not observed: a Duet-labeled
   session without a Projects tag.
3. **The model has no subagent surface.** Observed: subagent transcripts on WSL,
   Windows and the desktop app. On WSL and Windows they loaded the user CLAUDE.md
   and the auto memory index, so a subagent inherits both. Observed: subagents
   wrote auto memory files on both.
4. **The model has no routine or phone surface.** Observed: routine sessions, and
   cloud sessions started from iOS.
5. **`code_web` is modeled as touching only the repo's CLAUDE.md.** Observed: a
   SessionStart hook injected context in cloud sandboxes for sessions started from
   iOS, the web, the desktop app and other origins, and in those groups the hook's
   output names a CLAUDE.md. A cloud sandbox can therefore hold a user-level
   CLAUDE.md that a hook or setup script put there. The model has no such store.
6. **Remote Control is modeled as one edge** (the desktop app driving a CLI in
   WSL). Observed: a Remote Control record in WSL CLI, Windows CLI, scripted CLI
   and desktop Code sessions. Observed: sessions on the `bridge` runtime, started
   from the CLI, from iOS, from the desktop app and with no origin label.
7. **Project CLAUDE.md and AGENTS.md load together, not one or the other.**
   Observed: in every group where one of them was loaded, the other was loaded
   too. Inferred: the CLAUDE.md imports the AGENTS.md, so the model's "AGENTS.md
   when there is no CLAUDE.md" is one of two ways an AGENTS.md is loaded.
8. **Mechanisms the model lacks**, all observed as their own attachment or block:
   the skills listing, SessionStart hook context, nested CLAUDE.md loaded when a
   file under a folder is touched, and MCP server instructions.
9. **A team memory folder in the sandbox** (a `memory/team/` folder under the
   sandbox's temporary directory). Observed: read and written in cloud project
   threads, read and written in cloud coordinator sessions, read in cloud Duet
   sessions, and written in project sessions on WSL. It is in no table of the
   model. Not visible: whether the product or the account's own instructions set
   this path, who else reads it and how long it lives.
10. **Not observed anywhere:** a `.claude/rules` file loaded, a user preferences
    block and a `user_memory` block. Inferred: preferences and chat memory travel
    in the system prompt, which no transcript records, so this is a limit of the
    evidence and not a finding about the product.

### (i) The new Projects system

- **Coordinator.** Observed: a session-context block in both runtimes. A
  project-memory block was handed to coordinators on `ccs` only. Observed: both
  read and wrote project memory with a tool. Inferred: the coordinator is the
  main writer of project memory.
- **Threads.** Observed: a session-context block, a project-instructions block and
  a project-memory block; reads and writes of project files and of the memory
  tool's `/channel_private/` folder; wake envelopes and coordinator relays. A
  SessionStart hook ran in some threads. Inferred: a thread may run with no
  repository hook, so repo-delivered guidance may not reach it. Presence alone
  cannot show how many threads lack the hook.
- **Project memory.** Observed as three things: a block handed to the session, a
  read and update tool, and the memory tool's `/channel_private/` folder. Not
  observed: a `/channel_public/` call.
- **Account memory.** Observed only in Duet-labeled sessions on `ccs`: the memory
  tool's `/account/` folder was read and written.
- **Project files.** Observed read and written by threads, coordinators and Duet
  sessions, and read by project sessions on a device.
- **Project sessions on a device.** Observed: they loaded the device's user
  CLAUDE.md and auto memory index and ran its SessionStart hook. Not observed: a
  project CLAUDE.md loaded at start. Observed: a nested CLAUDE.md loaded later.
  So a project thread on a device reads that device's memory, and a thread in a
  sandbox does not.

### (ii) Claude Duet

- Observed: Duet-labeled sessions on two runtimes, all also tagged as Projects
  sessions.
- Observed: they were handed a project-instructions block, a session-context block,
  a project-memory block (on `ccs`) and another project's memory block; they read
  and wrote `/channel_private/` and project files; sandbox Duet sessions read the
  team memory folder.
- Inferred: Duet and Projects are one system seen from two apps. The map should
  draw Duet as a surface onto the same project stores, not as a separate set.

### (iii) The unified Claude app

- Observed: no session in this data carries a label for a unified app. Local
  entrypoints seen: `cli`, `sdk-cli`, `claude-desktop` and none. Cloud origins
  seen: iOS, web, desktop app, CLI, Projects, and routine triggers.
- Observed: the desktop app is already three surfaces in one data folder: Code
  sessions, which load the Windows user CLAUDE.md; Cowork, which loaded a user
  CLAUDE.md and read a memory tool; and project sessions.
- Inferred: the unified app is a client over surfaces that keep separate memory.
  Nothing in the transcripts shows a store that only the unified app reads.

### (iv) Cloud sessions and the setup-script user CLAUDE.md

- Observed: no cloud group has an `instructions` attachment, and no instruction
  store was loaded in one. Not visible: a CLAUDE.md loaded at start in a cloud
  session.
- Observed: a SessionStart hook ran in cloud sandboxes for sessions started from
  iOS, the web, the desktop app and other origins, and in routine sessions. Its
  output names a CLAUDE.md in each of those groups.
- Observed on devices, where the record exists: the hook names a CLAUDE.md in
  desktop Code sessions and in project sessions.
- Inferred: a user-level CLAUDE.md in a cloud sandbox exists only when a hook or
  setup script writes it, and the map should show it as a store with that source.

### (v) Remote Control

- Observed: sessions on the `bridge` runtime, and a Remote Control record in WSL
  CLI, desktop Code, scripted CLI and Windows CLI sessions.
- Observed: project sessions on a device load what a local session loads (user
  CLAUDE.md, auto memory index, SessionStart hook).
- Inferred: Remote Control adds no store. It lets another surface (a phone, a
  project thread) drive a session that reads and writes the device's own stores,
  which is a path for project work to change device memory. Observed: project
  sessions on a device wrote auto memory files.

### Limits of this evidence

- The system prompt is in no transcript, so anything delivered there (user
  preferences, chat memory, project instructions in some surfaces) shows as not
  observed.
- The `instructions` record is recent. Older sessions show no loads at all, so
  "not observed" for a load can mean the record did not exist yet.
- The cloud extract covers only part of the cloud sessions in the session list and
  keeps a short form of each event, so a cloud group can miss a store it used.
- A Bash command is counted as a write only when it redirects, tees, copies or
  moves into the path; other mentions count as reads. A path named but not opened
  is over-counted as a read.
- Chat on claude.ai and the mobile apps leaves no transcript on the machine, so
  chat memory and chat Projects are outside this evidence.
- Presence says a thing happened at least once. It does not say how often or how
  typical it is.
