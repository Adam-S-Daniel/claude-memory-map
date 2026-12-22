# Real-data audit of the memory map, 2026-12-21

The map states what each Claude surface loads, reads and writes. This audit
checked those statements against the records of one real account: every Claude
Code transcript on the owner's laptop, every cloud session the sessions API
serves, the desktop app's session files and the claude.ai export.

This file holds presence only, as the repository's privacy rules require: no
counts, months, ids, paths or names. Quantities are "one", "a few" or "many".
The counts are in private files on the laptop.

## How it was done

- **Raw records first.** A scanner written for this audit read the records
  themselves, with no code shared with the collector. Its facts were compared
  with what the collector reports, group by group.
- **By hand.** For each question below, sessions were opened and read: the
  record that carries the claim, the call and its result.
- **A second check.** Two agents, given only the raw records and the claims,
  wrote their own scanners and re-checked samples. A script verified that each
  cited line exists and says what the report claims. They agreed on every
  finding and corrected three, noted where they apply.
- **Then the collector was fixed** until it reports what the records show, with
  a test for each rule.

Verdicts: **confirmed** (the records show it), **contradicted** (the records
show otherwise), **cannot tell** (no record could show it).

## Inputs

The weekly refresh was run by hand on every input, with the collector as it
was. Its result matched the open refresh pull request exactly, so the refresh
wiring is sound. The inputs were not: see the first finding.

## Three defects that changed the picture

1. **The cloud transcripts held only subagent threads.** The fetch asked the
   sessions API for a session's transcript with its subagents, and the API
   answers that request with the subagents' threads only. Every load the map
   showed for a cloud session was therefore something a subagent was handed.
   The fetch now saves the session's own thread, its subagents' threads and its
   event stream as three marked sections, and every session was fetched again.
2. **A path named in text counted as a read or a write.** A document that
   mentions a memory folder, a search pattern, a program passed as a string, a
   call that failed, a probe that threw its errors away: each counted. The
   collector now counts what a call targets and only when the call shows it
   happened.
3. **Older project sessions on the device were filed under other surfaces.**
   The product's mark for them is recent. Sessions from before it were counted
   as scripted CLI sessions in WSL and as desktop Code sessions on Windows, so
   those two cards showed project-session behavior. They are now told by their
   own prompt and first message.

## Verdicts at a glance

| # | Question | Verdict |
|---|---|---|
| 1 | Instructions for Claude | contradicted as cited; a large omission |
| 2 | Account memory per surface | confirmed, with omissions |
| 3 | Classic project chats | cannot tell, except project knowledge search |
| 4 | Tasks on your computer | contradicted in two chips; omissions |
| 5 | Tasks in the cloud | contradicted in two chips; omissions |
| 6 | Desktop app in WSL | contradicted (the label) |
| 7 | Project sessions on a device | confirmed, except the team memory folder |
| 8 | Cloud Code sessions | confirmed at start; auto memory contradicted |
| 9 | Team memory folder | confirmed in a sandbox; contradicted on a device |
| 10 | Post-turn memory | confirmed, with a better record |
| 11 | "Memory path prefixes", "recent chat" | cannot tell; confirmed in the wrong band |
| 12 | Duet | confirmed for repository files; contradicted for the user file |
| 13 | Routines and scheduled runs | confirmed, with omissions |
| 14 | Subagents, scripted CLI, CLAUDE.local.md | confirmed; subagent writes contradicted |
| 15 | Remote Control | the record cited means connected, not steered |
| 16 | Timing bands and write marks | two bands and several marks do not hold |
| 17 | Omissions | several mechanisms the map does not show |
| 18 | Surface classification | one defect found and fixed |

## Q1. Instructions for Claude

**Contradicted as cited.** The map shows Instructions for Claude as seen in
chat and cites the preferences part of the chat memory snapshot. That part is
derived from the memory store's own preferences file (the same text with its
header removed and one line added) and is a different text from Instructions
for Claude. *Record:* the export's injected block and the stored memory file,
compared as text. *By hand:* yes. The second check corrected "identical" to
"derived from".

**Cannot tell for chat.** The export keeps no system prompt, so whether a chat
was sent Instructions for Claude is not visible.

**Omission.** Instructions for Claude are in the recorded system prompt, as a
`<user_preferences>` element with a body, in every main thread that has a
recorded prompt on these surfaces: Tasks on your computer, tasks in the cloud,
cloud Code sessions in a sandbox, project threads, the project conversation,
Duet and Duet's own chat. They are in no recorded prompt of a routine, of a
session that ran on a device, or of a subagent. *Record:* the `prompt_snapshot`
attachment. *By hand:* yes.

## Q2. Account memory per surface

**Confirmed, with omissions.** An account memory section (`<user_memory>`) is
in the recorded prompt of Tasks on your computer (nearly always with wording
that the session cannot write it), tasks in the cloud, Duet's own chat
and a few of Duet's other sessions. Project threads and the project
conversation have a project memory section in its place. Account memory was
read with a tool in Tasks on your computer, read and written in tasks in the
cloud, and read and written as the memory tool's `/account/` folder in Duet.
The map shows none of this for Tasks on your computer or for Duet's own chat.
*Record:* `prompt_snapshot`, tool calls with results. *By hand:* yes.

## Q3. Classic project chats

**Cannot tell.** The export does not link a chat to its project, so the card's
evidence is the evidence of all chats. Only project knowledge search is
specific to a project, and it was observed in a few chats. The account stores
chat projects with files, instructions and project memory. *Record:* the
export. *By hand:* yes.

## Q4. Tasks on your computer

**Contradicted: "user CLAUDE.md, seen".** No Cowork transcript but one has an
`instructions` record. In that one the file is in an agent's own configuration
folder, written there by the account's start-up hook. It is not what the
product loads.

**Contradicted: "task memory rules, seen".** The evidence was a template
stored in the session's file. It appears in no recorded prompt. The collector
now reports it as a flag (`cowork_memory_template_stored`), not a load. The
second check found this.

**Omissions.** Instructions for Claude and the account memory section in every
recorded prompt; account memory read with a tool; a hook that adds context on
prompt submit. *Record:* transcripts, session files, `prompt_snapshot`. *By
hand:* yes.

## Q5. Tasks in the cloud

**Contradicted: "startup hook output".** A SessionStart hook ran in remote
Cowork sessions and printed nothing in every one of them. An empty hook is not
a load (`session_start_hook_silent`).

**Contradicted: "repo AGENTS.md".** The one read was a subagent's, of a file
in a repository the session had cloned.

**Confirmed:** no `instructions` record at start. **Omissions:** Instructions
for Claude and the account memory section in the recorded prompt; account
memory read and written with a tool; a memory-saved notice. *Record:* cloud
transcripts, all three sections. *By hand:* yes.

## Q6. The desktop app in WSL

**Contradicted (the label).** The card reads "the desktop app's Code tab
steering a session in WSL through Remote Control". Its evidence is the desktop
app running a session inside WSL; the app's own file for it says it was not
steered from another client. What it loaded (user CLAUDE.md, auto memory
index, skills listing) holds. *Record:* the desktop app's session file and the
transcript. *By hand:* yes.

## Q7. Project sessions on a device

**Confirmed:** they load the device's user CLAUDE.md and auto memory index,
run its SessionStart hook, load nested CLAUDE.md later, and read and write
auto memory files. They load no project CLAUDE.md at start, because they do
not start in a repository. Two kinds share the card: a Remote Control session
started from a project's conversation, and a project thread run on the device.

**Contradicted: the team memory folder.** It is not on the device and no
project session there reached it. **Corrected:** project files are read there
only through the project's own tool; the project files folder is not on the
device either. *Record:* transcripts, results of the calls. *By hand:* yes.

## Q8. Cloud Code sessions

**Confirmed at start:** the repository's CLAUDE.md and AGENTS.md, nested
CLAUDE.md, the SessionStart hook, the skills listing.

**Contradicted: auto memory files read and written.** No sandbox session's
`instructions` record lists an auto memory index, and no call there reached an
auto memory file. The earlier evidence was mentions, one deliberate probe
whose calls failed, and writes by sessions that ran on a device.

**Omissions:** a user-level CLAUDE.md at start (written by the account's own
start-up hook, so it belongs in the set-up view) and Instructions for Claude.
*Record:* main-thread `instructions` and `prompt_snapshot` records. *By
hand:* yes.

## Q9. Team memory folder

**Confirmed in a sandbox.** The product sets it: the start-up event names it
and the recorded prompt has a section for it. Project threads and Duet
sessions in a sandbox read and wrote it; the project conversation and Duet's
own chat were sent its index. **Contradicted on a device** (Q7). *Inferred:*
it holds the same notes the memory tool reaches as `/channel_private/` (many
note names are in both). The second check marked this as an inference.
*Record:* `init` events, context sections, tool calls. *By hand:* yes.

## Q10. Post-turn memory

**Confirmed, with a better record.** The map cites a session-list tag. The
records add two things: the account memory section says a background pass
files what is durable after the turns, and the product writes a notice that
memory was saved, in sessions whose own calls wrote none. Every session with a
notice carries the tag. *Record:* `prompt_snapshot`, `composer_notice`. *By
hand:* yes. The second check found the notice.

## Q11. "Memory path prefixes" and "recent chat (scheduled runs)"

**Memory path prefixes: cannot tell.** The evidence is the name of a tag. No
record holds a prefix or a setting behind it.

**Recent chat: confirmed, in the wrong band.** Duet's scheduled runs do read
the recent chat: they call a tool for it, as the run's prompt asks. It is a
call during the run, not a load at start. The collector now reports the call
(`recent_chat_tool`). *Record:* tool calls. *By hand:* yes.

## Q12. Duet

**Confirmed:** no repository CLAUDE.md or AGENTS.md at start, on either
runtime; Duet reads one only with a tool. Project instructions, project
memory, project files and the memory tool as the map shows.

**Contradicted: "no user CLAUDE.md".** Duet's own chat in a sandbox ran the
account's start-up hook and loaded the user-level file it writes. On the other
runtime no hook output is recorded and the file was read only with a tool.

**Omissions:** Instructions for Claude in every recorded prompt; the account
memory section in its own chat. *Record:* cloud transcripts. *By hand:* yes.

## Q13. Routines and scheduled runs

**Confirmed:** the repository's CLAUDE.md and AGENTS.md, the SessionStart
hook, the skills listing. **Omissions:** a user-level CLAUDE.md at start
(set-up), nested CLAUDE.md. **Worth showing:** no routine's recorded prompt
has Instructions for Claude, which sets routines apart from every other cloud
surface. Many desktop Code sessions on Windows are scheduled tasks that run
on the computer; the card does not say so. *Record:* cloud transcripts,
desktop session files. *By hand:* yes.

## Q14. Subagents, scripted CLI, CLAUDE.local.md

**Confirmed:** a subagent's own `instructions` record lists the user
CLAUDE.md, the project files and the auto memory index; subagents read auto
memory files. **Contradicted: subagents writing auto memory files.** The
writes were to other folders with "memory" in their name. CLAUDE.local.md was
loaded in one scripted CLI session in WSL. A user-level AGENTS.md is loaded
in WSL through an import in the user CLAUDE.md; the map does not show it.
*Record:* transcripts. *By hand:* yes.

## Q15. Remote Control

**The record cited means connected, not steered.** Most CLI sessions in WSL
carry it. Steering is recorded in the desktop app's session files, and the
collector now reads it (`steered_by_remote_client`, `remote_control_spawn`).
*Record:* `bridge-session` records, desktop session files. *By hand:* yes.

## Q16. Timing bands and write marks

- "Recent chat (scheduled runs)" is drawn at start; it is a call during the run.
- "AGENTS.md (import)" is drawn at start for project sessions on a device;
  the records show reads and writes with a tool, never a load at start.
- A write mark is drawn on a row that includes cards whose own records show
  no write: auto memory files for subagents (read only); the user CLAUDE.md
  for the desktop app in WSL, scripted CLI, project sessions and subagents in
  WSL; the repository's CLAUDE.md for routines and for the CLI and desktop
  Code on Windows. For those cards a write is a documented possibility, not
  an observation.

## Q17. Omissions

Observed and not on the map: Instructions for Claude outside chat (Q1); the
account memory section (Q2); a user-level AGENTS.md; hooks that add context on
prompt submit and after a tool call; memory recalled into a turn; project
instructions sent as a record of their own; the instruction files sent again
after compaction; an output-style record in a few CLI sessions; additional
working folders in project threads, whose `instructions` record lists a
CLAUDE.md from more than one repository; the memory-saved notice. Not observed
anywhere: a `.claude/rules` file or a managed policy file loaded, or a
subagent memory folder in any `instructions` record.

## Q18. Surface classification

Groups were sampled by hand against the session list's origin and tags. One
defect: older project sessions on the device (the third defect above), now
fixed. Two notes: sessions that other sessions created are filed with "other"
cloud sessions, and a Cowork session on the computer is also listed by the
cloud as a device session with no origin label and no records.

## Evidence the map cites that the corrected data no longer shows

Each line is a chip on a card whose cited key no longer resolves. Where "also"
follows, other evidence for the same chip still holds.

| Card | Chip | What the records show |
|---|---|---|
| Tasks in the cloud | startup hook output | the hook printed nothing |
| Tasks in the cloud | repo AGENTS.md | a subagent's read |
| Project conversation | project files | in a sandbox, read by subagents; also holds on the other runtime |
| Code on the web | auto memory files | no call reached one |
| Project threads (cloud) | auto memory files | no call reached one |
| Subagents (WSL, Windows) | auto memory files, written | read only |
| Project thread on device (WSL) | team memory folder | not on the device |
| Tasks on your computer | task memory rules | a stored template, in no prompt |
| Desktop app (Code), Windows | nested CLAUDE.md | those sessions were project sessions |
| CLI, Windows | auto memory files | one probe that hid its errors |

## The map says, the data says

Ordered by how far the statement would mislead a reader.

1. **Instructions for Claude are seen in chat.** The cited block is the memory
   store's preferences file. Where Instructions for Claude are in fact
   recorded (seven other surfaces), the map does not show them.
2. **Cloud Code sessions and cloud project threads read and write auto memory
   files.** None did. Auto memory is used only on a device.
3. **Tasks in the cloud get start-up hook output and a repository's AGENTS.md.**
   The hook printed nothing; the read was a subagent's.
4. **Tasks on your computer load a user CLAUDE.md and task memory rules.**
   Neither is what the product loads. What they do get, Instructions for
   Claude and read-only account memory, is missing.
5. **A project thread on a device reads and writes the team memory folder.**
   The folder is not there.
6. **The desktop app steers a WSL session through Remote Control.** The
   evidence is a session the app ran inside WSL.
7. **Duet loads no user CLAUDE.md.** Its own chat in a sandbox did.
8. **Scheduled runs load the recent chat at start.** They fetch it with a tool.
9. **Subagents write auto memory files.** They read them.
10. **Desktop Code on Windows loads nested CLAUDE.md; the CLI on Windows reads
    auto memory files.** Neither is in the records once project sessions and
    hidden-error probes are set aside. Both are documented behavior, so they
    belong on the map as documented, not as seen.
11. **"Memory path prefixes" is seen.** Only a tag of that name is.

## Correction, 2026-12-22

One finding of this audit was itself wrong, and the map showed it for a day.

- **What was shown.** The corrected dataset said a project session on a device
  in WSL was handed a project-memory block. The map drew that as seen, and
  noted that it differed from Anthropic's page, which says a thread on your
  computer starts "but not with its memory files loaded". Two flags on the
  same group (a cross-session message, a routine-fire payload) came from the
  same place.
- **Where it came from.** Summary records in one session: the session that ran
  this audit. When a long session is compacted, the model's summary of it is
  stored in the transcript as a user record. Those summaries quoted the
  collector's own patterns (the project-memory tag with a placeholder where
  its nonce goes), and the collector read the quotes as blocks the harness had
  handed over.
- **What the records show.** No project session on a device, in WSL or on
  Windows, was handed a project-memory block. The data agrees with Anthropic's
  page. A run of the unchanged collector a day later no longer showed the
  three keys, because that session's transcript had been set aside for its
  continuation's, which held no such summary yet. Hours later it did, and the
  unchanged collector reported all three again from that one file.
- **What changed.** The collector leaves compaction summaries out, as evidence
  and as a session's first prompt, and takes a block for the harness's own
  only when its nonce is a real value, not a placeholder. Each rule has a test
  that fails on the old collector. The data and table were made again, and
  the map no longer shows project memory at the start of a thread in WSL.
- **How it was found.** By running the published collector again on the next
  day's data and comparing the result with the published file. A key that is
  present one day and gone the next, with more data, is a defect by itself.
- **What this means for the rest.** No other key rested on a summary or a
  placeholder: on the same day's data, the corrected collector and the
  unchanged one report the same keys. Against the published file, the three
  keys above are gone and three new ones came in with a day's more sessions.
- **A second case, found in review.** A session writes the prompt of each
  subagent it starts, and that prompt is the subagent's first user record. A
  few such prompts quoted a wake or a relay envelope, so the subagent group in
  WSL carried two flags for envelopes no subagent was handed. The map cited
  neither. A subagent's user text is no longer evidence of anything, and a
  summary kept without its mark is no longer taken for a session's first
  prompt. On the same data the two flags are the only keys that change. Both
  rules have tests that fail on the collector before them.

## Second correction, 2026-12-22: files that are no project's memory

Six "writes · seen" claims that the map cited had no real write behind them.

- **What was shown.** The data said that cloud sessions started on the web,
  cloud sessions that other sessions started, and project threads in a cloud
  sandbox had each written a repository's `CLAUDE.md`; that a scripted CLI run
  in WSL had written a `CLAUDE.md` and a `CLAUDE.local.md`; and that a
  subagent in WSL had written a `CLAUDE.md`. The map cited all six as seen. A
  seventh key, which the map did not cite, said a cloud session running on a
  device had written a project's `CLAUDE.md`.
- **Where it came from.** The collector took an instruction file anywhere
  outside the user-level folder for a project's, and any change to one for a
  write.
  - In four groups every write was to a file the session had itself just made
    in a temp folder: a small test project built to try how instruction files
    load, or a stand-in home folder for a test. No such file is memory for
    anything.
  - Behind the scripted CLI run's `CLAUDE.md` there were many sessions and one
    kind of call: each deleted a `CLAUDE.md` that a scaffolding tool had just
    put in a benchmark's working folder. Nothing was written.
  - Behind the subagent's there were a few sessions: fixtures, an
    experiment's copies of another file under that name, and one real file
    that was moved aside and back around a check.
  - The seventh key was the user's own `CLAUDE.md`, written by its bare name
    after the command had moved into the user-level folder, so the collector
    filed it under the folder the session started in.
- **What the records show.** In those groups no session put notes into an
  instruction file that belongs to a repository. Their reads and loads stand.
  The seventh group wrote the user-level file, and the data now says so.
- **What changed in the collector.**
  - The first call in a session to reach an instruction file in a temp folder
    decides what the file is. A call that writes it, whole or by appending,
    made it: a stand-in, a scratch copy or a download. Nothing done to it
    counts, and the group gets the flag `made_in_temp_folder`. A call that
    reads it, or edits it in place, found it there: a clone's or a worktree's
    own file, counted as before. A session that starts in a temp folder has
    that folder as its project.
  - A bare instruction-file name is read from the folder an earlier `cd` in
    the same command names, where the command runs that `cd` in its own shell
    and would show its failure. When the result shows the `cd` failing, the
    names that rested on it are not counted.
  - Taking an instruction file away is not a write of it.
  - Codex's own user file is no project's.
  - Each rule has a test that fails on the collector without it.
- **What the map shows now.** A project thread in the cloud, a scripted CLI
  run in WSL and a subagent in WSL: reads seen, writes documented. A scripted
  CLI run in WSL: `CLAUDE.local.md` loads, with no write mark. A cloud session
  started on the web or by another session no longer backs the write mark on
  its card; that mark stays, because sessions started from the phone app and
  from the desktop app did edit a repository's own file. The subagent key is
  still in the data (a file moved back into place is a write), so a test of
  the map model keeps it from being cited until the sessions behind it have
  been read again.
- **How it was found.** The first four by reading the calls behind every
  instruction-file key that only a few sessions carry, after PR 165 changed
  which shell commands count. The four keys were older than that change. The
  other two by a second agent that was given the collector and the records,
  not the finding, and told to look for what still counted wrongly.
- **How it was checked.** Three second agents worked apart: one on the code,
  one on every session whose counts the rules change, one on what still
  counts. The second read every changed session and agreed with each removal
  and each addition. The third read every session behind each
  instruction-file key the map cites that only a few sessions carry, and a
  fixed random sample of the rest; apart from the two keys above, each rests
  on a repository's own file or on the real user file. Each doubt they raised
  about a rule was then tried as a rule on all the records, and kept only
  where it made the data more right:
  - an append that comes first counts as making the file, because every such
    append in the records built a fixture;
  - a `cd` after `&&` is taken to have run, because not following it brought
    one of the false claims back;
  - a write made by a shell command that failed still marks the file as made;
  - a first, stricter rule (no write in a temp folder counts) was dropped,
    because it threw out real edits in clones and worktrees that live in temp
    folders.
- **What it can still get wrong.** The rules see only a session's own calls,
  inside one command. A file that a program wrote, or that another session
  made, is found already there and counts; a few such cases are known, and
  none is the only support of a key the map cites. A throwaway project
  outside any temp
  folder counts, and so does a fixture kept in a repository under an
  instruction file's name. A "wrote" says a call put the file there or
  changed it, not that it holds notes Claude chose to keep. These are listed
  with the other limits in
  [`docs/observed-memory.md`](../observed-memory.md).

## Limits

See "Limits of this evidence" in
[`docs/observed-memory.md`](../observed-memory.md). Two matter most here: a
recorded system prompt exists only in newer sessions, and many sessions that
ran on a device through Remote Control have no main thread in the cloud, so
they are judged by the device's own transcript.
