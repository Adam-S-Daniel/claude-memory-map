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
| Claude Code transcripts | `<root>/**/*.jsonl`, one root per side (`wsl`, `windows`, `linux`, `macos`, `desktop-app`) | the `entrypoint`, the version, `instructions` attachments (each file the harness loaded, with its type: User, Project, AutoMem, Local), `nested_memory`, `skill_listing` and hook attachments, the recorded system prompt (`prompt_snapshot`), tool calls with their results, compaction and Remote Control records |
| A compact extract of cloud session logs | `<dir>/**/<session id>.jsonl[.gz]`, one event per line with a kind `k`: `u` user text, `t` tool call, `r` tool result, `h` hook, `c` compaction. An extract with no `r` lines adds no tool call to a thread that a cloud transcript of the same session holds | tool calls, hooks and injected blocks of sessions that ran in the cloud |
| The account's cloud session list | one JSON object per line: `id`, `origin_kind`, `environment_kind`, `tags`, `cc_version`, `created_at`, and when present `f.cfg.memory_mode` and `f.chat_project_id` | the surface and the runtime of each cloud session, and the memory features the product switched on for it (tags such as `config:post-turn-memory`). A listed session with no extract still counts, flagged `no_event_extract` |
| Cloud session transcripts from the sessions API | `<dir>/<session id>.jsonl` as [`scripts/fetch_cloud_sessions.py`](../scripts/fetch_cloud_sessions.py) writes them: a layout marker, then up to three sections, each behind its own marker line: the session's main thread, its subagents' threads, and its event stream | the same records as a local transcript (`instructions` attachments and the recorded system prompt included), classified by the session list. The main thread and the event stream make the session's record; the subagents' threads make a second record on surface `subagent` and the same side, so what a subagent loaded is never reported as what the session loaded. A session with no main-thread section is flagged `no_main_transcript`; a session the API did not serve is flagged `transcript_unserved`. The event stream's start-up `init` event gives the working folder (flagged `no_start_folder` when empty) and the memory folders the product set; a `git clone` outside the working folder is flagged `repo_clone_outside_start_folder` |
| The Claude desktop app's data folder | `local-agent-mode-sessions/**/local_<id>.json` (Cowork) and `claude-code-sessions/**/local_<id>.json` (desktop Code), one metadata file per session | for Cowork, the prompt text stored for the session and a selected chat Project; the memory rules template stored there is a flag (`cowork_memory_template_stored`), not a load, because only a recorded prompt shows what a session was sent. For desktop Code: a scheduled task, a session started from another device (`remote_control_spawn`) or steered from one (`steered_by_remote_client`), a session the app ran on another host (`desktop_app_remote_host`), and a CLI session the app adopted. Each file is folded into the transcript of the same session and never makes a session of its own |
| An extracted claude.ai data export | the folder holding `conversations.json`, `memories/`, `projects/` and `claude_code_cloud/` (each `claude_code_cloud-NNN.zip` extracted into its own folder, as every part names its file `channel_session_transcripts.json`) | each chat: the blocks injected into it (`injection_source`, such as the chat memory snapshot) and its memory, past-chat search and project-knowledge tool calls; the account's stored memory, chat projects and Projects settings, as flags only; the tool calls of Projects sessions, used only for a session that has no other record, because the export does not tell a subagent's call from the session's own (`thread_kind_unknown`) |

### Fetching the cloud sessions, and the weekly refresh

```bash
python3 scripts/fetch_cloud_sessions.py --state "$state/cloud"
```

writes `sessions_list.jsonl` and `transcripts/` for the two flags above. It only
sends GET requests to the Claude Code sessions API (the reads ai-usage-dashboard
already makes), so it runs no model and uses no tokens or plan allowance. It
reads the existing Claude Code login and never refreshes it, fetches only
sessions that changed since its last run, waits out an HTTP 429 and prints one
status line with no count or id.

A run is bounded by time, not by a session count: it fetches until nothing is
due or `--time-budget` seconds (35 minutes by default, inside the weekly task's
60) are spent; `--max-sessions` can still cap the count. It takes due sessions
alternately from the newest and the oldest end, so newer sessions arriving
every week cannot keep an old one waiting for ever. The budget is checked
between sessions, so a run can end one session's fetch past it. A run that ends
`partial` after other partial runs says for how many runs in a row
(`runs.json` keeps the streak, counting at most one run a UTC day, so a
same-day rerun does not lengthen it; a run that a login, rate-limit or network
error ends counts as partial too), and from the third in a row the fetch,
and with it the weekly refresh, exits 4 so the task-health check flags a fetch
that cannot keep up. Sessions that no endpoint served at their `updated_at`
are retried on one run in four (`--retry-unserved-every`), since with no
session cap retrying them all every run would re-ask for a set that only
grows.

For each session it asks for three streams and saves each in its own section
of the session's file, after a first line that names the layout
(`{"type": "fetch_layout", "version": 2}`):

| Section | Request | Holds |
|---|---|---|
| `teleport-events` | `v1/code/sessions/<id>/teleport-events` | the session's own thread, in the Claude Code transcript shape: attachments (the files loaded, hooks, the recorded system prompt), tool calls and results |
| `teleport-events-subagents` | the same endpoint with `subagents=true` | the threads of the subagents the session started; every record in it is a sidechain record |
| `events` | `v1/code/sessions/<id>/events` | the SDK event stream: the start-up `init` event, hook responses, memory recall |

The first version of this script asked only for the second form, so every load
it reported for a cloud session was a subagent's. A file saved in an older
layout is fetched again. A network, server or bad-response failure leaves a session due and makes the
run `partial`; from the third day of failure at one `updated_at` (`errors.json`) the
session is retried like an unserved one (below) and no longer makes a run
`partial`. When several fail, and more than are answered, it is an outage: none is
set aside and the run stays `partial`. A session that none of the three requests serves (403, 404 or
no events on each) is not marked fetched: it goes in `empty.json` at
its `updated_at`, and later runs try it again only after every session not yet
tried, so one left over does not make a run `partial`. They are counted by
HTTP status on stderr, never in the status line. Many sessions that ran on a
device through Remote Control have no main-thread section: their transcript is
on the device, not in the cloud.

It lists sessions with the four queries ai-usage-dashboard makes (the default
listing leaves out Projects, Cowork and routine sessions) and keeps the rows of
earlier runs for sessions the service no longer lists.

[`scripts/weekly_refresh.py`](../scripts/weekly_refresh.py) chains the fetch, the
collector (every other input from the `OBSERVE_MEMORY_*` variables) and
`--update-doc`; when the public file or the table changes it commits them on a
fresh `observed-memory/refresh-<date>` branch and opens a pull request against
`main`, unless an earlier refresh pull request is still open. The pull request
lists the cells and flags that went away and the new ones, each by the key the
map cites it with: a cell that vanishes means its records were removed or the
collector misread them, so each is read before the merge. It prints one
status line with no count or id. A weekly scheduled task on the owner's laptop,
in [wsl-automation](https://github.com/Adam-S-Daniel/wsl-automation), runs it in
a fresh clone of `main`. It exits 1 when the fetch ends without its status
line (it crashed), after collecting and opening the pull request as usual.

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

- **loaded**: the harness injected it. The evidence is a record the harness
  wrote: an `instructions` attachment (each file with its type), a hook's
  output that reaches the model (not a warning shown to the user; of a JSON
  answer, only `additionalContext`), a recorded system prompt that holds a whole element
  with a body, a context section, a recalled memory, or a block in a user turn
  that carries the harness's nonce. A tag without its nonce, or with a
  placeholder where the nonce goes, is a quotation and does not count. A
  compaction summary is the model's own account of the session, kept as a user
  record: nothing it quotes counts, and it is not the session's first prompt.
  A subagent's user text is the prompt written by the session that started it:
  nothing it quotes counts, so a subagent is never shown as handed a block or
  an envelope its parent only wrote about.
- **read**: a tool call in the session named it as its target and did not fail;
- **wrote**: a tool call in the session wrote to it and did not fail.

A read or a write is counted from what a call targets (a file path, a memory
tool's own path argument, or a path a shell command reads or writes), never
from text the call carries. In a shell command only known readers (`cat`,
`grep` after its pattern, `ls`, `cd` and the like) read, and only known writers
(`cp`, `mkdir`, `curl -o` and the like) and redirections write; other commands,
heredoc bodies and comments are not accesses. A heredoc body with no
terminator line runs to the end of the command: the compact extract cuts a
long command, and prose in a cut body is not a command. That holds only where
the shell would open a heredoc, not for `<<` inside a quoted string, a comment
or an arithmetic expression. A Glob pattern or a Grep glob does not read an
instruction file. Six more rules keep a mention, or a file that only looks
like a store, from passing as an access:

- A call whose result says it failed is not counted, and when any result
  reports a store's own folder missing, no call of that session reached it.
- A shell command that throws its error messages away (`2>/dev/null`) or only
  tests that a path exists cannot show a failure. It counts when it is the
  whole command, names one file and printed something, or when another call
  or the harness shows the store is there; otherwise the session is flagged
  `path_probe_unverified`.
- The auto memory folder is the documented one under the home folder, or one
  the session's own `instructions` record types `AutoMem`. Another folder with
  "memory" in its name is not one.
- A session moved here from another machine keeps that machine's records.
  They are dropped and the session is flagged `moved_session_earlier_phase`.
- An instruction file (`CLAUDE.md`, `AGENTS.md`, `CLAUDE.local.md`, a rules
  file) is a project's wherever it sits, with three exceptions. The one in
  the home folder's `.claude` is the user-level file. Codex's own user-level
  file, `~/.codex/AGENTS.md`, is no project's and is not counted. And in a
  temp folder (`/tmp`, a scratch folder, the temp folder of a background job)
  the first call of the session to reach the file decides what it is. A call
  that reads it, or edits it in place, found it there: a file of a repository
  cloned or checked out there, and it counts. Any other write made it (a
  redirect, an append, a copy into place, `touch`): a test's stand-in, a
  scratch copy, a download. No read or write of that file counts, and the
  session is flagged `made_in_temp_folder`. The shell makes a redirect's file
  before the command runs, so the redirect of a command that failed is not
  counted but does mark the file as made, unless the same command read the
  file first. A session that started in the temp folder has that folder as
  its project.
- A bare name (`cat CLAUDE.md`) is read from the folder that an earlier `cd`
  of the same command names: after `cd ~/.claude` it is the user-level file,
  after `cd` into a temp folder it falls under the rule above. A `cd` is
  followed where the command runs it in its own shell and would show its
  failure: not inside a branch, a loop or a function, not after `||`, not in
  a pipeline or the background, not with its errors thrown away. One after
  `&&` is taken to have run. When the result shows a `cd` into a folder of
  that name failing, the names that rested on it are not counted.
- Taking an instruction file away (`rm`) is not a write of it. Moving one
  aside reads it, and moving one into place writes it.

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
  only with a tool. This holds for a repository's CLAUDE.md on both runtimes.
  It does not hold for a user-level CLAUDE.md in a sandbox: see the Duet
  findings below.

## Findings from the first real run

Revised on 2026-12-21 by an audit of every claim against the raw records; the
audit's own notes, question by question, are in
[`docs/audits/2026-12-21-real-data-audit.md`](audits/2026-12-21-real-data-audit.md).
Two things changed what this page says. The cloud transcripts fetched before
the audit held only subagent threads, so every earlier "loaded" for a cloud
session was a subagent's; and the collector counted a path named in text as an
access. Both are fixed, and the statements below are checked against the
records themselves, not only against the collector.

Every statement below is marked **observed** or **inferred**. "Not observed" is
not "does not happen": see the limits at the end. "Not visible" means the
records cannot show it. Each observed statement holds for at least one session
of the group named.

The sides are `wsl`, `windows` and `desktop-app` for devices, `cloud-sandbox`
for the session list's `anthropic_cloud` runtime, `remote-control-device` for
`bridge` (a session that ran on a device and that the cloud lists), and
`cloud-ccs` for a third runtime kind the list calls `ccs`. The surfaces:

- `duet` is every Duet-labeled session but the owner's own Duet chat, which is
  `duet-own-chat` (the session list tags it `config:aibo-owners-own-chat`).
- `claude-ai` is a conversation from the claude.ai export (`claude-ai-chat`, or
  `claude-ai-task` when it ran with the agent harness), and `claude-ai-account`
  on side `export` is the account's stored data, as flags.
- `subagent` is a subagent's own thread. On a cloud side it comes from the
  subagent section of a cloud transcript and is kept apart from the session
  that started it.
- `project-session-on-device` is a Claude Code session on the computer that a
  project started. The product marks newer ones (`projectsSession: true`).
  Older ones carry no mark and are told by their own records: the recorded
  system prompt says the session was started over Remote Control from a
  project conversation, or carries the project's memory section, or the very
  first prompt is the project's wake or relay envelope (flag
  `project_session_unmarked`). Before the audit these older sessions were
  counted as scripted CLI sessions in WSL and as desktop Code sessions on
  Windows. Two kinds share the surface: a Remote Control session started from
  a project's conversation, and a project thread run on the device.
- `entrypoint:sdk-cli` is the CLI run by a script. `desktop-code` on side
  `wsl` is a session the desktop app ran inside WSL (flag
  `desktop_app_remote_host`), not a session steered through Remote Control.
- `cloud-other` on `cloud-sandbox` is sessions that other sessions created,
  and one or two started by a script; on `remote-control-device` it is
  sessions with no origin label.

### Surface by store

Each cell lists how the store was observed in that group: **L** loaded, **R**
read, **W** wrote. A middle dot means not observed. The table holds no counts.
It is printed from the public file, and a test fails when the two disagree:

```bash
python3 scripts/observe_memory.py --table-from data/observed-memory.json
```

<!-- observed-table:start -->
| Surface | Side | User CLAUDE.md | User AGENTS.md | Project CLAUDE.md | Project AGENTS.md | Auto memory index | Auto memory files | Nested CLAUDE.md | SessionStart hook | Hook names CLAUDE.md | Skills listing | Instructions for Claude in prompt | Account memory section in prompt | Session-context block | Project instructions block | Project-memory block | Project memory recalled | Project memory tool | Memory tool /channel_private/ | Memory tool /account/ | Project files | Team memory folder | Chat memory snapshot | Chat memory files | Past-chat search | Chat project knowledge | Recent-chat tool |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| claude-ai-account | export | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| claude-ai-chat | claude-ai | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | L | R W | R | R | · |
| claude-ai-task | claude-ai | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | L | R W | R | · | · |
| cli | windows | L R | · | L | L R W | L | · | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cli | wsl | L R W | L R | L R W | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-cli | cloud-sandbox | · | · | · | R | · | · | · | L | · | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-cli | remote-control-device | L R W | R | R | R W | L | R W | · | L | L | L | · | · | · | · | · | · | · | · | · | R | · | · | · | · | · | · |
| cloud-from-desktop | cloud-sandbox | L | · | L R W | L R W | · | · | L | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-desktop | remote-control-device | L R | · | · | R | L | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-sandbox | L | · | L R W | L R W | · | · | L | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | cloud-unknown | · | · | W | R W | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-ios | remote-control-device | L R | L R | · | R | L | R | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-web | cloud-sandbox | L R W | · | L R | L R W | · | · | L | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-web | cloud-unknown | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-from-web | remote-control-device | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-other | cloud-sandbox | L R W | · | L R | L R W | · | · | L | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cloud-other | remote-control-device | L R W | · | R W | R W | L | R W | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cowork | desktop-app | L | · | · | · | · | · | · | L | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| cowork-remote | cloud-sandbox | · | · | · | · | · | · | L | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| desktop-code | windows | L R | · | L R | L R W | L | R W | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| desktop-code | wsl | L | · | · | · | L | · | · | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| duet | cloud-ccs | R | · | R | R W | · | · | · | · | · | L | L | L | L | L | L | L | · | R W | R W | R W | · | · | · | · | · | R |
| duet | cloud-sandbox | R | · | R | R W | · | · | · | L | L | L | L | L | L | L | L | L | R W | R W | · | R W | L R W | · | · | · | · | R |
| duet-own-chat | cloud-ccs | R | · | · | R | · | · | · | · | · | L | L | L | L | L | L | · | R W | R W | R | R W | · | · | · | · | · | · |
| duet-own-chat | cloud-sandbox | L | · | · | · | · | · | · | L | L | L | L | L | L | L | · | · | R W | · | · | R | L | · | · | · | · | · |
| entrypoint:sdk-cli | windows | L | · | L | L | L | · | · | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| entrypoint:sdk-cli | wsl | L R | L R | L R | L R W | L | R W | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| no-entrypoint | windows | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| no-entrypoint | wsl | L | L | · | R | L | R W | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| project-coordinator | cloud-ccs | · | · | · | · | · | · | · | · | · | L | L | · | L | L | L | L | R W | R W | · | R W | · | · | · | · | · | · |
| project-coordinator | cloud-sandbox | L | · | · | · | · | · | · | L | L | L | L | · | L | · | · | L | R W | · | · | · | L | · | · | · | · | · |
| project-session-on-device | windows | L | · | R | R W | L | R W | L | L | L | L | · | · | · | L | · | · | · | · | · | R | · | · | · | · | · | · |
| project-session-on-device | wsl | L R | R | R W | R W | L | R W | L | L | L | L | · | · | · | L | · | · | · | · | · | R | · | · | · | · | · | · |
| project-thread | cloud-ccs | L R | · | L R | L R | · | · | L | L | L | L | L | · | L | L | L | L | · | R W | · | R W | R | · | · | · | · | · |
| project-thread | cloud-sandbox | L R | · | L R | L R W | · | · | L | L | L | L | L | · | L | L | L | L | · | R W | · | R W | L R W | · | · | · | · | · |
| routine | cloud-sandbox | L R | · | L R | L R W | · | · | L | L | L | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| subagent | cloud-ccs | L R | · | L R | L R W | · | · | L | · | · | L | · | · | · | · | · | · | · | R | · | R W | · | · | · | · | · | · |
| subagent | cloud-sandbox | L R | · | L R W | L R W | · | · | L | L | · | L | · | L | · | · | · | · | · | R | · | R W | R | · | · | · | · | · |
| subagent | cloud-unknown | · | · | · | R | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| subagent | desktop-app | · | · | · | · | · | · | · | · | · | L | · | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| subagent | remote-control-device | L R | L R | R | R W | L | · | L | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
| subagent | windows | L | · | L R W | L R W | L | R | L | · | · | L | · | · | · | · | · | · | · | · | · | R | · | · | · | · | · | · |
| subagent | wsl | L R | L R W | L R W | L R W | L | R | L | · | · | L | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · | · |
<!-- observed-table:end -->

### Where the data contradicts or extends the documented model

The model is the tables in [`prototypes/SPEC.md`](../prototypes/SPEC.md).

1. **The model has no Projects surfaces.** Observed: coordinator sessions, project
   threads in cloud sandboxes and project sessions run on a device. The model's
   only project entry is a chat inside a Project (`ch_project`).
2. **The model has no Claude Duet sessions.** Observed: Duet-labeled sessions
   with a transcript, on two runtimes (`ccs` and sandbox), and Duet's own chat
   as its own group. Not observed: a Duet-labeled session without a Projects tag.
3. **The model has no subagent surface.** Observed: subagent threads on WSL,
   Windows, the desktop app and every cloud side. On WSL and Windows a
   subagent's own `instructions` record lists the user CLAUDE.md, the project
   files and the auto memory index, so a subagent is handed them itself.
   Observed: subagents read auto memory files. Not observed: a subagent writing
   one. (The earlier "wrote" was writes to other folders with "memory" in
   their name.) Not observed: Instructions for Claude in any subagent's
   recorded prompt, or a hook record in a local subagent's thread.
4. **The model has no routine or phone surface.** Observed: routine sessions, and
   cloud sessions started from iOS.
5. **`code_web` is modeled as touching only the repo's CLAUDE.md.** Observed in
   the main thread of cloud sandbox sessions started from iOS, the web, the
   desktop app and by other sessions: an `instructions` record that lists a
   user-level CLAUDE.md beside the repository's CLAUDE.md and AGENTS.md, a
   SessionStart hook whose output names a CLAUDE.md, and Instructions for
   Claude in the recorded system prompt. The user-level file is there because
   the account's own start-up hook writes it into the sandbox.
6. **Remote Control is modeled as one edge** (the desktop app driving a CLI in
   WSL). Observed: a Remote Control record in WSL CLI, Windows CLI, scripted
   CLI and desktop Code sessions. That record says Remote Control was
   connected, not that anyone steered the session. Steering is in the desktop
   app's own session files: observed there for desktop Code sessions and for
   project sessions on Windows (`steered_by_remote_client`,
   `remote_control_spawn`). Observed: sessions on the `bridge` runtime, started
   from the CLI, from iOS, from the desktop app and with no origin label.
7. **Project CLAUDE.md and AGENTS.md load together, not one or the other.**
   Observed: in every group where one of them was loaded, the other was loaded
   too. This is the import route, which the
   [memory docs](https://code.claude.com/docs/en/memory#agents-md) list beside
   the fallback: "Your CLAUDE.md, with AGENTS.md included through the import".
   The map's "AGENTS.md when there is no CLAUDE.md" stays right for a repository
   whose CLAUDE.md does not import it ("By default, Claude reads AGENTS.md only
   when you have no CLAUDE.md in your working directory or above it"). Both
   sentences are tracked in `data/sources.json`. Observed on WSL: a user-level
   AGENTS.md loaded the same way, through an import in the user CLAUDE.md.
8. **Mechanisms the model lacks**, all observed as their own record: the skills
   listing, SessionStart hook context, other hooks that add context (on prompt
   submit and after a tool call), nested CLAUDE.md loaded when a file under a
   folder is touched, MCP server instructions, memory recalled into a turn,
   and the instruction files sent again after compaction.
9. **A team memory folder in the sandbox** (a `memory/team/` folder under the
   sandbox's temporary directory). Observed: the product sets it. The start-up
   event of project threads, coordinators and Duet sessions in a sandbox names
   it, and their recorded prompt has a section for it. Observed: read and
   written in the main thread of project threads in a sandbox and of Duet
   sandbox sessions; its index sent at start to coordinators and to Duet's own
   chat in a sandbox. Not observed on a device: the folder is not there, and
   no project session on a device reached it. Inferred: it is the project's memory as
   files, the same notes the memory tool reaches as `/channel_private/` (the
   same note names in both, and the prompt section calls it shared with the
   project).
10. **Instructions for Claude reach far more than Cowork.** Observed: a
    `<user_preferences>` element with a body in every recorded main-thread
    system prompt of Cowork, remote Cowork, cloud Code sandbox sessions
    (iOS, web, desktop, other), project threads, coordinators, Duet and
    Duet's own chat. Not observed: in any routine's recorded prompt, in a
    session run on a device (local or through Remote Control), or in a
    subagent's prompt. Observed: an account memory section (`<user_memory>`)
    in the recorded prompt of Cowork, remote Cowork, Duet's own chat and a
    few of Duet's other sessions; project threads and coordinators have a
    project memory section in its place.
11. **The session list names memory features per session.** Observed, as tags
    on the session list: post-turn memory in Duet, Duet's own chat and remote
    Cowork sessions; memory path prefixes and a memory MCP server in Duet,
    project threads and coordinators; routine fires that read recent
    conversation, account data, channel data and shared notes in Duet. These
    are tag names only: the list holds no prefix and no setting behind a tag.
    Observed: remote Cowork sessions with memory mode enabled and with a linked
    chat Project. The model has none of these.

### (i) The new Projects system

- **Coordinator.** Observed on both runtimes: Instructions for Claude and a
  project memory section in the recorded prompt, a session-context block,
  project memory recalled into a turn, and reads and writes of project memory
  with the project's own tool. On `ccs` also a project-memory block, the
  memory tool's `/channel_private/` folder and project files. Not observed on
  `ccs`: a CLAUDE.md of any kind, a SessionStart hook or a working folder. In
  a sandbox the team memory folder's index was sent at start; the project
  file reads counted there before the audit were made by its subagents.
- **Threads.** Observed in a sandbox: an `instructions` record with a
  user-level CLAUDE.md and the repository's CLAUDE.md and AGENTS.md, nested
  CLAUDE.md later, a SessionStart hook, Instructions for Claude in the prompt,
  a session-context block, a project-instructions block, a project-memory
  block, memory recalled into a turn, reads and writes of project files, of
  the memory tool's `/channel_private/` folder and of the team memory folder,
  wake envelopes and coordinator relays. Project instructions also arrive as
  a record of their own (`projects_instructions`).
- **Project memory.** Observed as five things: a section of the system prompt,
  a block handed to the session, notes recalled into a turn, a read and update
  tool, and files (the memory tool's `/channel_private/` folder and, in a
  sandbox, the team memory folder). Not observed: a `/channel_public/` call.
- **Account memory.** Observed: Duet on `ccs` read and wrote the memory tool's
  `/account/` folder, and Duet's own chat read it. Cowork sessions read
  account memory with an unscoped memory tool, and remote Cowork sessions
  wrote it.
- **Project files.** Observed read and written by threads and Duet sessions,
  and by coordinators on `ccs`. On a device the project files folder is not
  there: project sessions on a device read project files only through the
  project's own tool.
- **Project sessions on a device.** Observed: they loaded the device's user
  CLAUDE.md and auto memory index and ran its SessionStart hook. Not observed:
  a project CLAUDE.md loaded at start (they do not start in a repository).
  Observed: a nested CLAUDE.md loaded later, auto memory files read and
  written, and a project-instructions block in a user turn. Not observed:
  Instructions for Claude, a project-memory block, or any call that reached
  the team memory folder. That agrees with the
  [Projects docs](https://code.claude.com/docs/en/claude-projects): a thread on
  this computer "Starts with the project's instructions, but not with its
  memory files loaded". (The dataset of 2026-12-21 showed a project-memory
  block for WSL. It was a quotation: see the correction in the
  [audit](audits/2026-12-21-real-data-audit.md#correction-2026-12-22).)
  So a project session on a device reads and writes that device's memory, and
  a thread in a sandbox does not.

### (ii) Claude Duet

- Observed: Duet-labeled sessions on two runtimes, all also tagged as Projects
  sessions, and Duet's own chat (the owner's conversation with Duet) as a group
  with a transcript on both runtimes.
- Observed in their recorded prompts: Instructions for Claude in Duet's
  sessions and its own chat; the account memory section in its own chat and in
  a few of its other sessions.
- Observed: they were handed a project-instructions block, a session-context
  block, a project-memory block and another project's memory block; they read
  and wrote `/channel_private/` and project files; sandbox Duet sessions read
  and wrote the team memory folder.
- **Scheduled runs read the recent chat with a tool.** Observed: Duet's
  scheduled runs call a tool that returns the recent messages of the
  conversation they belong to, as the first step the run's prompt asks for.
  It is a tool call during the run, not something loaded before it. The
  session list's tag for it marks the same sessions.
- **A memory-saved notice.** Observed in Duet, Duet's own chat and a remote
  Cowork session: a record that tells the person memory was saved, also in
  sessions whose own calls wrote no memory. Every session with one is tagged
  for post-turn memory. Inferred: this is the background memory pass the
  account memory section describes.
- Inferred: Duet and Projects are one system seen from two apps. The map should
  draw Duet as a surface onto the same project stores, not as a separate set.
- **No repository CLAUDE.md or AGENTS.md at start.** Observed on `ccs`: Duet
  sessions start with an empty working folder (the `init` event's `cwd` is
  `""`) and clone repositories outside it. Claude Code loads a project's
  CLAUDE.md and AGENTS.md from the working folder and the folders above it,
  so none reaches a Duet session; it reads one only by opening the file.
  Observed in the main thread of Duet sessions on both runtimes: no
  `instructions` record lists a repository file.
- **A user-level CLAUDE.md at start, in a sandbox only.** Observed: Duet's own
  chat in a sandbox ran the account's SessionStart hook, which writes a
  user-level CLAUDE.md, and its `instructions` record lists that file. Not
  observed: the same in Duet's other sessions or on `ccs`, where no
  SessionStart hook output is recorded. On `ccs` Duet read a user-level
  CLAUDE.md only with a tool.

### (iii) The unified Claude app

- Observed: no session in this data carries a label for a unified app. Local
  entrypoints seen: `cli`, `sdk-cli`, `claude-desktop` and none. Cloud origins
  seen: iOS, web, desktop app, CLI, Projects, sessions created by other
  sessions, and routine triggers.
- Observed: the desktop app is already three surfaces in one data folder: Code
  sessions, which load the Windows user CLAUDE.md and many of which are
  scheduled tasks; Cowork; and project sessions.
- **Cowork on the computer.** Observed in every Cowork session's recorded
  prompt: Instructions for Claude and the account memory section, in all but
  one with wording that the session cannot write it. Observed: account memory read with
  a tool. Not observed: an `instructions` record in a Cowork session, with one
  exception that is not a product default (a user-level file the account's
  own hook wrote into one agent's configuration folder). The memory rules
  template is stored in the session's file; it appears in no recorded prompt,
  so it is a flag here and not a load.
- Inferred: the unified app is a client over surfaces that keep separate memory.
  Nothing in the transcripts shows a store that only the unified app reads.

### (iv) Cloud sessions and the setup-script user CLAUDE.md

- Observed in the main thread of cloud sandbox sessions (started from iOS, the
  web, the desktop app and by other sessions), of project threads in a sandbox
  and of routines: an `instructions` record that lists a user-level CLAUDE.md,
  the repository's CLAUDE.md and its AGENTS.md.
- Observed: a SessionStart hook ran in those groups and its output names a
  CLAUDE.md. Observed: in other sessions the hook ran and printed nothing
  (`session_start_hook_silent`); that is not a load.
- Inferred: a user-level CLAUDE.md in a cloud sandbox exists only when a hook
  or setup script writes it. It is this account's set-up, not a product
  default, and the map should show it as such.
- **No auto memory in a sandbox.** Not observed: an auto memory index in any
  `instructions` record of a sandbox or `ccs` session, or a successful read or
  write of an auto memory file there. Observed: the start-up event of project
  threads, coordinators and Duet sessions in a sandbox names an auto memory
  folder, and a few sessions looked for one; the calls failed or could not
  show a result. Auto memory was loaded, read and written only in sessions
  that ran on a device.
- **Routines.** Observed: the user-level CLAUDE.md, the repository's CLAUDE.md
  and AGENTS.md, nested CLAUDE.md, the SessionStart hook and the skills
  listing. Not observed: Instructions for Claude, account memory or project
  memory in any routine.
- **Remote Cowork (tasks in the cloud).** Observed in the recorded prompt:
  Instructions for Claude and the account memory section; account memory read
  and written with a tool. Not observed: an `instructions` record at start, or
  any SessionStart hook output (the hook ran and printed nothing). Observed: a
  nested CLAUDE.md loaded once a session worked in a repository it had cloned.

### (v) Remote Control

- Observed: sessions on the `bridge` runtime, and a Remote Control record in WSL
  CLI, desktop Code, scripted CLI and Windows CLI sessions. The record means
  connected, not steered.
- Observed: sessions on a device that Remote Control reaches load what a local
  session loads (user CLAUDE.md, auto memory index, SessionStart hook) and get
  no Instructions for Claude in their recorded prompt.
- Observed: the desktop app running a session inside WSL. The map's "desktop
  app steering a session in WSL through Remote Control" rested on it; the app's
  own session file says it was not steered from another client.
- Inferred: Remote Control adds no store. It lets another surface (a phone, a
  project) drive a session that reads and writes the device's own stores,
  which is a path for project work to change device memory. Observed: project
  sessions on a device wrote auto memory files.

### (vi) claude.ai chat, tasks and the account, from the export

- **Chat memory is files now, and a snapshot of them is loaded.** Observed: chats
  were handed a `<user_memory_snapshot>` block on the first turn, holding a
  profile, a preferences part and a listing of memory files. Observed: chats read
  and wrote those files with memory tools, edited memory on request
  (`memory_user_edits`) and were handed a memory-updates block. The account's
  stored memory holds the same kind of files (a profile, preferences and folders
  of topics). Observed by comparing the texts: the snapshot's preferences part
  is derived from the memory's own preferences file and is not Instructions
  for Claude, whose text in the recorded prompts is a different one.
- **Instructions for Claude are not in the export.** Not visible: whether a
  chat was sent them. The export keeps the blocks injected into a turn, not
  the system prompt.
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
  memory turned on in every project, routines and agents.

### Limits of this evidence

- The system prompt is recorded only in newer sessions (a `prompt_snapshot`
  record). Where there is none, what the prompt carried is not visible. The
  claude.ai export has no system prompt at all.
- The `instructions` record is recent. Older sessions show no loads at all, so
  "not observed" for a load can mean the record did not exist yet.
- Many sessions that ran on a device through Remote Control have no main-thread
  section in the cloud (`no_main_transcript`); what they loaded is in the
  device's own transcript, under a local surface. The same session can
  therefore stand in two groups: once as the cloud lists it, once as the
  device recorded it.
- A few sessions were not served by the API at all (`transcript_unserved`).
- The export's Projects transcripts do not tell a subagent's call from the
  session's own, so they are used only where nothing else records the session.
- A read or write is counted only when its call shows it happened. A command
  that hides its errors among other commands is left out
  (`path_probe_unverified`), so a real access made that way is missed.
- A path that starts with a shell variable (`F=/path/to/file; cat "$F"`) is
  followed only when the same Bash command opens by setting that variable to
  one absolute path, and never in a `grep`. A variable set from a command
  (`D=$(mktemp -d)`), set again, set in a branch or a loop or set in an
  earlier call could point anywhere, so a real access made that way is missed.
- An instruction file (`CLAUDE.md`, `AGENTS.md`) named inside quotes, other
  than through such a variable, is not counted, because a quoted name is most
  often a pattern or prose. A real access made that way is missed.
- A Bash command is counted as a write only when it redirects, tees, copies or
  moves into the path, removes it or edits it in place. For an instruction
  file a removal is not a write.
- A file the session made in a temp folder is told only from the session's
  own calls. One that a program the session ran wrote, or that another
  session made (its parent, say), counts like a repository's file once the
  session reads it; so does a copy of a whole folder of such files. A
  throwaway project outside a temp folder counts like any other, and so does
  a fixture or a template kept inside a repository under an instruction
  file's name. The other way round, a repository's file in a temp clone that
  a session overwrites, appends to or touches without reading it first is
  taken for one it made: a real write made that way is missed.
- A "wrote" for an instruction file says a call put the file there or changed
  it, not that it holds notes Claude chose to keep: a file moved aside and
  back, or copied in for an experiment, is a write.
- A folder change is followed only inside one command and only where its
  target can be worked out. After a `cd` in an earlier call, or one into a
  folder named by a command's output, a bare `CLAUDE.md` counts as a
  project's file wherever the shell stood. A `cd` after `&&` is taken to have
  run even when the command before it failed. For the other stores a relative
  path is never counted, only the `cd` into the store's folder.
- The surface of an older project session on a device is told from its prompt
  and first message, not from a product mark.
- A transcript holds more than what the session was handed: the model's own
  compaction summaries and a session's prompts to its subagents are stored as
  user records too. Both are left out. A block quoted with its real nonce in
  another user record that a model wrote (a background task's notice, for
  one) would still count; and if a subagent were ever handed a block in its
  own user turn, that would be missed.
- **Observed surfaces:** Claude Code on each device, Cowork, desktop Code,
  subagents, cloud sessions from the CLI, web, desktop and iOS apps, Projects
  coordinators and threads, Duet (its own chat and its other sessions),
  routines and remote Cowork sessions.
- **Observed from the claude.ai export:** chats on claude.ai and conversations
  run as tasks, with the chat memory snapshot, chat memory files, memory edits,
  past-chat search and project-knowledge search; the stored account memory,
  chat project memory and instructions, and Projects memory.
- **Not observed:** which app a chat ran in. The export has no platform field,
  so mobile chat cannot be told apart from web or desktop chat. A `.claude/rules`
  file or a managed policy file loaded anywhere. Android: no cloud session came
  from it. A Mac: no session ran on one.
- Presence says a thing happened at least once. It does not say how often or how
  typical it is.
