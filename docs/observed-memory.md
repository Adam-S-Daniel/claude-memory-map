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
| The account's cloud session list | one JSON object per line: `id`, `origin_kind`, `environment_kind`, `tags`, `cc_version`, `created_at`, and when present `f.cfg.memory_mode` and `f.chat_project_id` | the surface and the runtime of each cloud session, and the memory features the product switched on for it (tags such as `config:post-turn-memory`). A listed session with no extract still counts, flagged `no_event_extract` |
| Cloud session transcripts from the sessions API | `<dir>/<session id>.jsonl`, the session's `teleport-events` payloads, as [`scripts/fetch_cloud_sessions.py`](../scripts/fetch_cloud_sessions.py) writes them; for a session that endpoint does not serve, its `events` payloads after an `events-fallback` marker line | the same records as a local transcript (`instructions` attachments included), classified by the session list; merged with the compact extract's record of the same session. A fallback transcript has no attachment or hook records and is flagged `events_fallback`; its start-up `init` event gives the working folder, flagged `no_start_folder` when empty, and a `git clone` outside that folder is flagged `repo_clone_outside_start_folder` |
| The Claude desktop app's data folder | `local-agent-mode-sessions/**/local_<id>.json` (Cowork) and `claude-code-sessions/**/local_<id>.json` (desktop Code), one metadata file per session | for Cowork, the system prompt the session ran with: whether it carried user preferences, chat memory or a style, the memory rules, and a selected chat Project; for desktop Code, a scheduled task and Remote Control. Each file is folded into the transcript of the same session |
| An extracted claude.ai data export | the folder holding `conversations.json`, `memories/`, `projects/` and `claude_code_cloud/` (each `claude_code_cloud-NNN.zip` extracted into its own folder, as every part names its file `channel_session_transcripts.json`) | each chat: the blocks injected into it (`injection_source`, such as the chat memory snapshot) and its memory, past-chat search and project-knowledge tool calls; the account's stored memory, chat projects and Projects settings, as flags only; the tool calls of Projects sessions, folded into the cloud session of the same id |

### Fetching the cloud sessions, and the weekly refresh

```bash
python3 scripts/fetch_cloud_sessions.py --state "$state/cloud"
```

writes `sessions_list.jsonl` and `transcripts/` for the two flags above. It only
sends GET requests to the Claude Code sessions API (the reads ai-usage-dashboard
already makes), so it runs no model and uses no tokens or plan allowance. It
reads the existing Claude Code login and never refreshes it, fetches only
sessions that changed since its last run (at most `--max-sessions` a run),
waits out an HTTP 429 and prints one status line with no count or id.

Sessions on the `ccs` runtime (Claude Duet's threads and routines) answer the
`teleport-events` endpoint with 403, or with no events at all. For those, and
for any other session that does either, the fetch reads
`v1/code/sessions/<id>/events` instead and starts the saved transcript with a
marker line, `{"source": "events-fallback", "type": "fetch_source"}`. That
endpoint carries the conversation and the start-up `init` event but no
attachment or hook records, so in such a transcript a load seen only through
an attachment (CLAUDE.md, the skills listing, a SessionStart hook) is missing
from the record, not shown to be absent. A session that neither endpoint
serves (no events, or an HTTP error) is not marked fetched: it goes in
`empty.json` at its `updated_at`, and later runs try it again only after every
session not yet tried, so one left over does not make a run `partial`. They
are counted by HTTP status on stderr, never in the status line.

It lists sessions with the four queries ai-usage-dashboard makes (the default
listing leaves out Projects, Cowork and routine sessions) and keeps the rows of
earlier runs for sessions the service no longer lists.

[`scripts/weekly_refresh.py`](../scripts/weekly_refresh.py) chains the fetch, the
collector (every other input from the `OBSERVE_MEMORY_*` variables) and
`--update-doc`; when the public file or the table changes it commits them on a
fresh `observed-memory/refresh-<date>` branch and opens a pull request against
`main`, unless an earlier refresh pull request is still open. It prints one
status line with no count or id. A weekly scheduled task on the owner's laptop,
in [wsl-automation](https://github.com/Adam-S-Daniel/wsl-automation), runs it in
a fresh clone of `main`.

### Where these inputs come from on the owner's laptop

Three of the owner's repositories already gather them; the collector only reads
what they left on disk.

- **[ai-usage-dashboard](https://github.com/Adam-S-Daniel/ai-usage-dashboard)** lists
  the account's cloud sessions and reads their events through the Claude Code
  sessions API, folding them into its own timeline state (token and tool counts,
  no message text). Its local collector also reads the desktop app's Cowork
  transcripts and the desktop Code session files. It keeps no claude.ai chat
  data.
- **wsl-automation** runs the session miner and the usage census and keeps their
  state; it fetches the cloud session list only to show sessions that wait on
  the owner.
- **claude-plan-usage-estimator** holds only plan-meter readings from its own CLI
  runs. It has nothing about memory.

The compact cloud extract and session list the collector reads were written by
the owner's real-work-impact study from the same sessions API. None of the three
repositories holds claude.ai chat data. The owner exported it from claude.ai
(Settings → Privacy → Export data) on Dec 14, 2026; the export is kept on the
laptop outside the repository and read with `--claude-export`.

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
  --cloud-session-list "/path/to/cloud/sessions_list.jsonl" \
  --desktop-app-data "/path/to/app-data" \
  --claude-export "/path/to/extracted-export" \
  --cloud-transcripts "$state/cloud/transcripts" \
  --update-doc docs/observed-memory.md
```

`OBSERVE_MEMORY_TRANSCRIPTS` (entries separated by `:`), `OBSERVE_MEMORY_CLOUD_EVENTS`,
`OBSERVE_MEMORY_CLOUD_SESSION_LIST`, `OBSERVE_MEMORY_DESKTOP_APP_DATA`, `OBSERVE_MEMORY_CLAUDE_EXPORT` and `OBSERVE_MEMORY_CLOUD_TRANSCRIPTS` stand in for the flags.
`--update-doc` rewrites the table between the `observed-table` markers below. With no input the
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

## On the map

An edge of the map whose label ends in "(observed)" carries an `observed` key in
[`data/model.json`](../data/model.json), alone or beside its quote. A key of the
form `observed-memory:<surface>@<side>:<store>.<mode>` (or `...:flag.<flag>`)
points into the public file, and `tests/tests_model.js` fails unless the file
shows it. Edges backed this way:

- `ptl_side`: a project thread on a device loaded that side's user CLAUDE.md
  and auto memory index (WSL and Windows).
- `duet_memory`: Duet wrote and read the memory tool's `/account/` folder.
- `duet_project_memory` (drawn when Duet and a Projects surface are both
  picked): Duet sessions were handed the project's memory block and wrote its
  `/channel_private/` folder.
- `duet_no_claude_md` (drawn when Duet and a repository's CLAUDE.md are both on
  the map): Duet on `ccs` started with no working folder
  (`no_start_folder`) and cloned repositories outside it
  (`repo_clone_outside_start_folder`). Its start-up records carry a skills
  listing, so the attachment stream is there, and it read a project CLAUDE.md
  only with a tool. See the Duet findings below for what this rests on.

## Findings from the first real run

Every statement below is marked **observed** or **inferred**. "Not observed" is
not "does not happen": see the limits at the end. "Not visible" means the
transcripts cannot show it. Each observed statement holds for at least one
session of the group named. The sides are `wsl`, `windows` and `desktop-app` for
devices, `cloud-sandbox` for the session list's `anthropic_cloud` runtime,
`remote-control-device` for `bridge`, and `cloud-ccs` for a third runtime kind the
list calls `ccs`. `duet` is every Duet-labeled session but the owner's own Duet
chat, which is `duet-own-chat` (the session list tags it
`config:aibo-owners-own-chat`). `claude-ai` is a conversation from the claude.ai export
(`claude-ai-chat`, or `claude-ai-task` when it ran with the agent harness), and
`claude-ai-account` on side `export` is the account's stored data, as flags.
`projects-unlisted` is a Projects session from the export that is not in the
session list. `project-session-on-device` is a local transcript whose records
carry `projectsSession: true`. That covers a session started on the computer from a project
over Remote Control (its system prompt says so, and the first messages are relay
and wake envelopes). The prompt says "project conversation" generically, so the
transcript does not say whether the project's conversation or one of its threads
started it; the surface stands for both. `entrypoint:sdk-cli` is the CLI run by a script.

### Surface by store

Each cell lists how the store was observed in that group: **L** loaded, **R**
read, **W** wrote. A middle dot means not observed. The table holds no counts.
It is printed from the public file, and a test fails when the two disagree:

```bash
python3 scripts/observe_memory.py --table-from data/observed-memory.json
```

<!-- observed-table:start -->
| Surface | Side | User CLAUDE.md | Project CLAUDE.md | Project AGENTS.md | Auto memory index | Auto memory files | Nested CLAUDE.md | SessionStart hook | Hook names CLAUDE.md | Skills listing | Session-context block | Project instructions block | Project-memory block | Project memory tool | Memory tool /channel_private/ | Memory tool /account/ | Project files | Team memory folder | Chat memory snapshot | Chat memory files | Past-chat search | Chat project knowledge |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-ai-account | export | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| claude-ai-chat | claude-ai | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | L | R W | R | R |
| claude-ai-task | claude-ai | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | L | R W | R | · |
| cli | windows | L | L | L R W | L | R | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cli | wsl | L W | L R W | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · | · | · | · | · |
| cloud-from-cli | cloud-sandbox | · | · | R | · | · | · | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-cli | remote-control-device | · | R | R W | · | R W | L | · | · | L | · | · | · | · | · | · | R | · | · | · | · | · |
| cloud-from-desktop | cloud-sandbox | · | R W | R W | · | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-desktop | remote-control-device | L | · | R | L | · | L | L | · | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-sandbox | L | L R W | L R W | · | R W | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-unknown | · | W | R W | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | remote-control-device | L | · | W | L | R | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-web | cloud-sandbox | · | R W | R W | · | R | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-web | cloud-unknown | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-web | remote-control-device | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-other | cloud-sandbox | L | L | L R W | · | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-other | remote-control-device | L W | R W | R W | L | R W | · | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cowork | desktop-app | L | · | · | · | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| cowork-remote | cloud-sandbox | · | · | R | · | · | L | L | · | L | · | · | · | · | · | · | · | · | · | · | · | · |
| desktop-code | windows | L | L | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · | · | · | · | · |
| desktop-code | wsl | L | · | · | L | · | · | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · |
| duet | cloud-ccs | R | R | R | · | · | · | · | · | L | L | L | L | R | R W | R W | R W | · | · | · | · | · |
| duet | cloud-sandbox | · | R | R | · | · | · | L | L | · | L | L | · | R W | R W | · | R W | R W | · | · | · | · |
| duet-own-chat | cloud-ccs | · | · | · | · | · | · | · | · | · | L | L | L | R W | R W | R | R W | · | · | · | · | · |
| duet-own-chat | cloud-sandbox | · | · | · | · | · | · | L | L | · | L | L | · | R W | · | · | R | · | · | · | · | · |
| entrypoint:sdk-cli | windows | L | L | L | L | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| entrypoint:sdk-cli | wsl | L | L R | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · | · | · | · | · |
| no-entrypoint | windows | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| no-entrypoint | wsl | L | · | · | L | R W | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| project-coordinator | cloud-ccs | · | · | · | · | · | · | · | · | L | L | L | L | R W | R W | · | R W | · | · | · | · | · |
| project-coordinator | cloud-sandbox | · | · | · | · | · | · | L | · | L | L | · | · | R W | · | · | R | R W | · | · | · | · |
| project-session-on-device | windows | L | · | R W | L | R W | L | L | L | L | · | · | · | · | · | · | R | · | · | · | · | · |
| project-session-on-device | wsl | L | · | R W | L | R W | L | L | L | L | · | · | · | · | · | · | R W | R W | · | · | · | · |
| project-thread | cloud-ccs | R | · | · | · | · | · | · | · | L | L | L | L | · | R W | · | R W | R | · | · | · | · |
| project-thread | cloud-sandbox | L | L | L R W | · | R W | L | L | L | L | L | L | L | · | R W | · | R W | R W | · | · | · | · |
| routine | cloud-sandbox | L | L | L R | · | · | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · |
| subagent | desktop-app | · | · | · | · | · | · | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · |
| subagent | windows | L | L R W | L R W | L | R W | L | · | · | L | · | · | · | · | · | · | R | · | · | · | · | · |
| subagent | wsl | L | L R | L R W | L | R W | L | · | · | L | · | · | · | · | · | · | R | · | · | · | · | · |
<!-- observed-table:end -->

### Where the data contradicts or extends the documented model

The model is the tables in [`prototypes/SPEC.md`](../prototypes/SPEC.md).

1. **The model has no Projects surfaces.** Observed: coordinator sessions, project
   threads in cloud sandboxes and project sessions run on a device. The model's
   only project entry is a chat inside a Project (`ch_project`).
2. **The model has no Claude Duet sessions.** Observed: Duet-labeled sessions
   with a transcript, on two runtimes (`ccs` and sandbox), and Duet's own chat
   as its own group. Not observed: a Duet-labeled session without a Projects tag.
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
   too. This is the import route, which the
   [memory docs](https://code.claude.com/docs/en/memory#agents-md) list beside
   the fallback: "Your CLAUDE.md, with AGENTS.md included through the import".
   The map's "AGENTS.md when there is no CLAUDE.md" stays right for a repository
   whose CLAUDE.md does not import it ("By default, Claude reads AGENTS.md only
   when you have no CLAUDE.md in your working directory or above it"). Both
   sentences are tracked in `data/sources.json`.
8. **Mechanisms the model lacks**, all observed as their own attachment or block:
   the skills listing, SessionStart hook context, nested CLAUDE.md loaded when a
   file under a folder is touched, and MCP server instructions.
9. **A team memory folder in the sandbox** (a `memory/team/` folder under the
   sandbox's temporary directory). Observed: read and written in cloud project
   threads, read and written in cloud coordinator sessions, read in cloud Duet
   sessions, and written in project sessions on WSL. It is in no table of the
   model. Not visible: whether the product or the account's own instructions set
   this path, who else reads it and how long it lives.
10. **User preferences reach Cowork.** Observed: Cowork's own session file holds
    the system prompt it ran with, and that prompt carried a non-empty user
    preferences block and file-based memory rules (a memory folder with a
    `MEMORY.md` index). Not observed: a chat memory (`userMemories`) block in any
    Cowork prompt, a `user_memory` block anywhere, or a `.claude/rules` file
    loaded. Inferred: outside Cowork, preferences and chat memory travel in a
    system prompt that no file on the laptop records, so "not observed" there is
    a limit of the evidence.
11. **The session list names memory features per session.** Observed, as tags
    on the session list: post-turn memory in Duet, Duet's own chat and remote
    Cowork sessions; memory path prefixes and a memory MCP server in Duet,
    project threads and coordinators; routine fires that read recent
    conversation, account data, channel data and shared notes in Duet. Observed:
    remote Cowork sessions with memory mode enabled and with a linked chat
    Project. The model has none of these.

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
  sessions, and Duet's own chat (the owner's conversation with Duet) as a group
  with a transcript on both runtimes.
- Observed from the session list: Duet's own chat runs with post-turn memory,
  and Duet's routine fires read recent conversation and shared notes.
- Observed: they were handed a project-instructions block, a session-context block,
  a project-memory block (on `ccs`) and another project's memory block; they read
  and wrote `/channel_private/` and project files; sandbox Duet sessions read the
  team memory folder.
- Inferred: Duet and Projects are one system seen from two apps. The map should
  draw Duet as a surface onto the same project stores, not as a separate set.
- **No CLAUDE.md or AGENTS.md at start.** Observed on `ccs`: Duet sessions start
  with an empty working folder (the `init` event's `cwd` is `""`) and clone
  repositories outside it, under `/home/claude/<repo>`. Claude Code loads a
  project's CLAUDE.md and AGENTS.md from the working folder and the folders
  above it, and a nested one only under the working folder, so none reaches a
  Duet session; it reads one only by opening the file. Observed in the Duet
  `ccs` sessions whose records include attachments (they carry a skills listing
  and a session-context block): no `instructions` attachment, the record of
  each CLAUDE.md the harness loaded, user CLAUDE.md included. Not observed: a
  SessionStart hook on `ccs`, the hook that writes a user CLAUDE.md in other
  cloud sessions. Most of Duet's `ccs` transcripts come from the `events`
  fallback, which has no attachments, so the user CLAUDE.md finding rests on
  the few that have them.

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

### (vi) claude.ai chat, tasks and the account, from the export

- **Chat memory is files now, and a snapshot of them is loaded.** Observed: chats
  were handed a `<user_memory_snapshot>` block on the first turn, holding a
  profile, a preferences part and a listing of memory files. Observed: chats read
  and wrote those files with memory tools, edited memory on request
  (`memory_user_edits`) and were handed a memory-updates block. The account's
  stored memory holds the same kind of files (a profile, preferences and folders
  of topics). Inferred: the snapshot's preferences part is the memory's own
  preferences file, not Instructions for Claude.
- **Past-chat search** observed in chats and in tasks.
- **Chat Projects.** Observed: chats searched project knowledge. Observed in the
  account: chat projects with stored project memory, instructions and files. Not
  visible: which chat ran in which project, as the export does not link them.
- **Tasks** (conversations run with the agent harness: an agent listing,
  deferred tools, Claude Code tool names). Observed: the same memory snapshot,
  memory file reads and writes, and past-chat search as in chat. Inferred: tasks
  in the cloud share chat's memory, as the help page says, and the export shows
  it from the inside.
- **The older chat summary.** Observed: the account still stores a
  conversation-memory summary beside the memory files.
- **Projects (the new system).** Observed in the account: Projects memory files,
  memory turned on in every project, routines and agents. The export's Projects
  session transcripts add tool calls to the cloud sessions above: a project
  thread on `ccs` read and wrote `/channel_private/` and project files.

### Limits of this evidence

- The system prompt is in no transcript, so anything delivered there (user
  preferences, project instructions in some surfaces) shows as not observed.
  Cowork is the exception: its session file keeps the prompt. Chat memory is
  visible because the export keeps the block injected into the first turn.
- The `instructions` record is recent. Older sessions show no loads at all, so
  "not observed" for a load can mean the record did not exist yet.
- The cloud extract covers only part of the cloud sessions in the session list and
  keeps a short form of each event, so a cloud group can miss a store it used.
- A cloud transcript flagged `events_fallback` has no attachment or hook
  records, so in a group made mostly of them a load seen only through an
  attachment can be missing.
- A Bash command is counted as a write only when it redirects, tees, copies or
  moves into the path; other mentions count as reads. A path named but not opened
  is over-counted as a read.
- **Observed surfaces:** Claude Code on each device, Cowork, desktop Code,
  subagents, cloud sessions from the CLI, web, desktop and iOS apps, Projects
  coordinators and threads, Duet (its own chat and its other sessions),
  routines and remote Cowork sessions.
- **Observed from the claude.ai export:** chats on claude.ai and conversations
  run as tasks, with the chat memory snapshot, chat memory files, memory edits,
  past-chat search and project-knowledge search; the stored account memory,
  chat project memory and instructions, and Projects memory.
- **Not observed:** which app a chat ran in. The export has no platform field,
  so mobile chat cannot be told apart from web or desktop chat. Instructions for
  Claude outside Cowork: no block in any chat carries them. Android: no cloud
  session came from it.
- Presence says a thing happened at least once. It does not say how often or how
  typical it is.
