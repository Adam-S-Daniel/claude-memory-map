#!/usr/bin/env python3
"""Observe which memory stores real Claude sessions read and wrote.

Reads session transcripts already on this machine and reports, per Claude
surface, which memory stores each session actually loaded, read or wrote.
It reads files only: no network, no model, nothing sent anywhere.

Five inputs, all optional but at least one required:

* Claude Code transcripts (``<root>/**/*.jsonl``), one root per side:
  ``--transcripts wsl=/path/to/.claude/projects``.
* A compact extract of cloud session logs (``<dir>/**/<session>.jsonl[.gz]``,
  one event per line with a ``k`` kind: ``u`` user text, ``t`` tool call,
  ``r`` tool result, ``h`` hook, ``c`` compaction) plus the account's session list
  (``--cloud-session-list``, one JSON object per line with ``id``,
  ``origin_kind``, ``environment_kind``, ``tags``, ``cc_version``,
  ``created_at``, and the optional ``f.cfg.memory_mode`` and
  ``f.chat_project_id``). A listed session with no extract still counts: its
  tags say which memory features the product switched on for it.
* Cloud session transcripts (``--cloud-transcripts``): ``<dir>/<session id>.jsonl``
  as ``fetch_cloud_sessions.py`` writes them from the sessions API: a layout
  marker, then up to three sections, each behind its own marker line. The
  session's main thread and its subagents' threads are in the Claude Code
  transcript shape; the event stream is in the SDK event shape. The main
  thread and the event stream make one session, classified by the session
  list; the subagents' records (``isSidechain``, or an event with a
  ``parent_tool_use_id``) make a second record on surface ``subagent`` and the
  same side, so what a subagent loaded is never reported as what the session
  loaded. Where the compact extract has the same session, the two are merged;
  an extract with no ``r`` lines adds no tool call to a thread the transcript
  holds, as it cannot show which of its calls failed.
  A session with no main-thread section is flagged ``no_main_transcript``. A
  file from before the layout marker is read by the same rules, record by
  record; an empty file is a session the API did not serve.
* The Claude desktop app's own data folder (``--desktop-app-data``): the
  per-session metadata files of Cowork (``local-agent-mode-sessions``) and of
  desktop Code sessions (``claude-code-sessions``). Cowork's file names the
  memory rules template stored for the session (a flag, not a load: only a
  recorded prompt shows what a session was sent). A desktop Code file says
  whether the session was a scheduled task, was started or steered from
  another device, ran on another host, or was adopted from another surface.

* An extracted claude.ai data export (``--claude-export``): the folder that
  holds ``conversations.json``, ``memories/``, ``projects/`` and
  ``claude_code_cloud/``. Each chat becomes a session on side ``claude-ai``
  (``claude-ai-chat``, or ``claude-ai-task`` when it ran with the agent
  harness), seen through the blocks injected into it and its tool calls. The
  account's stored memory, projects and Projects settings become one
  ``claude-ai-account`` group of flags. The cloud parts' Projects session
  transcripts carry no mark that tells a subagent's call from the session's
  own, so they add tool calls only to a session that has no other record.

Three outputs:

* a PRIVATE per-session report (ids and paths) outside the repository
  (``--private-out``);
* a PRIVATE counts aggregate (session counts, months, versions and per-store
  counts, by surface and side) outside the repository
  (``--private-counts-out``);
* a PUBLIC presence-only file (``--public-out``) that holds no number but the
  two version fields. Its shape (schema version 2)::

      {
       "schema_version": 2, "collector_version": "x.y.z",
       "time_zone": "...", "modes": {"loaded": "...", "read": "...", "wrote": "..."},
       "groups": [{
         "surface": "...", "side": "...",
         "stores": {"<store>": {"loaded": bool, "read": bool, "wrote": bool}},
         "flags": {"<flag>": true},
         "attachment_types": {"<type>": true}
       }]
      }

  A group is listed when it had at least one session. A store, flag or
  attachment type appears only when it was seen in at least one session of the
  group; a missing entry means not observed. No session count, month, version
  range or suppression marker is published.

``--presence-from COUNTS_JSON`` rebuilds the public file from a counts
aggregate (values are ints or the string ``"<3"``) without reading any
transcript. ``"<3"`` means observed; 0 or missing means not observed.

Stdlib only. Deterministic: the same inputs give the same bytes.

What counts, and what does not:

* **loaded** comes from a record the harness wrote: an ``instructions``
  attachment (each file with its type), a hook's output that reaches the model
  (not a warning shown to the user), a
  recorded system prompt (``prompt_snapshot``) that holds a whole element with
  a body, a context section, a recalled memory, or a block in a user turn that
  carries the harness's nonce. A tag without its nonce, or with a placeholder
  where the nonce goes, is a quotation. A compaction summary is the model's
  own account of the session kept as a user record: nothing it quotes counts,
  and it is not the session's first prompt. A subagent's user text is the
  prompt the session that started it wrote: nothing it quotes counts either.
* **read** and **wrote** come from what a tool call targets (a file path, a
  path a shell command's reader or writer takes or redirects, a memory tool's
  own path argument), never from text a call carries. A call whose result
  says it failed is not counted, and when any result reports a store's own
  folder missing, no call of that session reached the store.
* An instruction file (CLAUDE.md, AGENTS.md, CLAUDE.local.md, a rules file)
  is a project's wherever it sits, but for the user-level one, Codex's own
  user-level file (not counted), and one in a temp folder that the session
  itself made: a test's stand-in, a scratch copy or a download, and nothing
  done with it counts (``made_in_temp_folder``). A bare name is read from the
  folder an earlier ``cd`` of the command names. Taking an instruction file
  away (``rm``) is not a write of it.
* The auto memory folder is the documented one under the home folder, or one
  the session's own ``instructions`` record types ``AutoMem``.
* A session moved here from another machine keeps that machine's records;
  they are dropped (``moved_session_earlier_phase``).

Surface rules are vendored from Adam-S-Daniel/ai-usage-dashboard
``collector/Timeline.psm1`` (``Get-SessionSurface`` for local transcripts,
``Get-CloudKind`` for the cloud session list); see ``local_surface`` and
``cloud_surface`` below. One addition: a local session without the
``projectsSession`` mark is still a project session when its recorded prompt
or its first prompt says a project started it (``is_project_session``).
"""
from __future__ import annotations

import argparse
import collections
import gzip
import json
import os
import re
import shlex
import sys
from datetime import datetime, timezone, tzinfo
from multiprocessing import Pool
from pathlib import Path
from typing import Any, NamedTuple
from collections.abc import Iterator, Sequence

COLLECTOR_VERSION = "0.6.9"
SCHEMA_VERSION = 2
COUNTS_SCHEMA_VERSION = 1
SUPPRESS_BELOW = 3
SUPPRESSED = "<3"
SIDES = ("wsl", "windows", "linux", "macos", "desktop-app")
MODES = {
    "loaded": "the harness injected it (an instructions attachment, a hook, a wrapped block, a system prompt section)",
    "read": "a tool call in the session named it as its target and did not fail",
    "wrote": "a tool call in the session wrote to it and did not fail",
}
ENV_TRANSCRIPTS = "OBSERVE_MEMORY_TRANSCRIPTS"
ENV_CLOUD_EVENTS = "OBSERVE_MEMORY_CLOUD_EVENTS"
ENV_CLOUD_LIST = "OBSERVE_MEMORY_CLOUD_SESSION_LIST"
ENV_DESKTOP_APP = "OBSERVE_MEMORY_DESKTOP_APP_DATA"
ENV_CLAUDE_EXPORT = "OBSERVE_MEMORY_CLAUDE_EXPORT"
ENV_CLOUD_TRANSCRIPTS = "OBSERVE_MEMORY_CLOUD_TRANSCRIPTS"
TABLE_START = "<!-- observed-table:start -->"
TABLE_END = "<!-- observed-table:end -->"

# Session-list tags that name a memory feature the product turned on for a
# cloud session, published under a fixed flag name (never the raw tag).
CLOUD_TAG_FLAGS = {
    "config:post-turn-memory": "post_turn_memory",
    "config:memory-path-prefixes": "memory_path_prefixes",
    "config:claude-in-slack-memory-mcp": "memory_mcp_tagged",
    "config:routine-recent-conversation": "routine_reads_recent_conversation",
    "config:routine-fire-account-reads": "routine_account_reads",
    "config:routine-channel-reads": "routine_channel_reads",
    "config:aibo-routine-fire-shared-notes": "routine_shared_notes",
}

# A label copied from the data reaches the public file only when it looks like
# a product-set token; anything else is reported as "other".
SAFE_TOKEN = re.compile(r"^[a-z][a-z0-9_-]{1,31}$")

# Blocks the harness wraps injected context in. Each opens with the tag name and
# a nonce attribute whose value is a long hex string; a tag name alone, or one
# with a placeholder for the value (a session that only writes about these
# blocks), is not one. Matched only in user-role text and in system prompts,
# never in tool results, assistant output, a compaction summary or a
# subagent's thread (its user text is its parent session's prompt).
TEXT_STORES = (
    ("project-instructions", "project_instructions_block"),
    ("project_instructions", "project_instructions_block"),
    ("coordinator-context", "project_instructions_block"),
    ("project-memory", "project_memory_block"),
    ("other-project-memory", "other_project_memory_block"),
    ("session-context", "session_context"),
    ("untrusted-uploads", "project_uploads_block"),
)
_TEXT_STORE_RE = re.compile(r"<(" + "|".join(re.escape(tag) for tag, _ in TEXT_STORES) + r') nonce="[0-9a-f]{8,}"')
# How a compaction summary opens. The transcript marks the record
# (``isCompactSummary``); an extract that keeps only the text does not.
COMPACTION_SUMMARY_START = "This session is being continued from a previous conversation"
_TEXT_STORE_OF = dict(TEXT_STORES)
TEXT_FLAGS = (
    ('<wake reason="', "project_wake_envelope"),
    ('<relay from="', "coordinator_relay"),
    ("<cross-session-message from", "cross_session_message"),
    ("<routine-fire-payload>", "routine_fire_payload"),
    ("<system-note>", "system_note"),
)
MEMORY_FOLDER_CLASSES = ("channel_private", "channel_public", "account")
MEMORY_NOTICES = ("memory_updated", "sensitive_memory_saved")
# A home folder as a path starts: POSIX, Windows, Git Bash and WSL spellings.
_HOME = r"(?:~|\$HOME|\$\{HOME\}|/root|/home/[^/\s\"']+|/Users/[^/\s\"']+|[A-Za-z]:/Users/[^/\s\"']+|/(?:mnt/)?[a-z]/Users/[^/\s\"']+)"
# Each store is named by where it really sits, anchored at the start of a path:
# text that only mentions such a path (a document, a test, a search pattern) is not an access.
AUTO_MEMORY_RE = re.compile(r"^" + _HOME + r"/\.claude/projects/[^/\s\"'<>*]+/memory(?:/|$)")
PROJECT_FILES_RE = re.compile(r"^/mnt/project-files(?:/|$)")
TEAM_MEMORY_RE = re.compile(r"^/tmp/claude/memory/team(?:/|$)")
USER_INSTRUCTIONS_RE = re.compile(r"^" + _HOME + r"/\.claude/(?:CLAUDE|AGENTS)\.md$")
PATH_STORES = (
    (AUTO_MEMORY_RE, "auto_memory_files", "/memory"),
    (PROJECT_FILES_RE, "project_files", "/mnt/project-files"),
    (TEAM_MEMORY_RE, "sandbox_team_memory", "/memory/team"),
)
# Folders that, reported missing by any call, mean the store is not on that machine at all.
ABSENT_ROOTS = {
    "project_files": ("/mnt/project-files",),
    "sandbox_team_memory": ("/tmp/claude/memory/team", "/tmp/claude/memory", "/tmp/claude"),
}
_REPORTED_PATH_RE = re.compile(r"/[^\s'\":`]*")
INSTRUCTION_NAMES = ("CLAUDE.md", "AGENTS.md", "CLAUDE.local.md")
# Where throwaway files go on Linux, macOS and Windows, and the temp folder Claude Code gives a background job.
# Claude Code's scratch folders sit under the first three.
TEMP_FOLDER_RE = re.compile(
    r"^(?:/private)?/(?:tmp|var/tmp|var/folders|dev/shm)(?:/|$)|/AppData/Local/Temp(?:/|$)|/\.claude/jobs/[^/]+/tmp(?:/|$)",
    re.IGNORECASE)
# A shell's own report that a folder change failed (bash, zsh, dash, fish, PowerShell), as one line of output.
_CD_FAILED_RE = re.compile(
    r"(?:^|[\s:])(?:cd|chdir|pushd|set-location|sl)\s?:.*(?:no such file or directory|not a directory|permission denied"
    r"|too many arguments|can't cd to|cannot find path|does not exist|not set|string not in pwd)", re.IGNORECASE)
# Codex's own user-level file: it sits in the home folder, so it is no project's.
CODEX_USER_INSTRUCTIONS_RE = re.compile(r"^" + _HOME + r"/\.codex/AGENTS\.md$")
# What a failed read or write says, wherever the tool reports it.
_MISSING_RE = re.compile(r"No such file or directory|cannot access|File does not exist|Cannot find path", re.IGNORECASE)

# Lines of a Claude Code transcript worth a JSON parse. Everything else is
# skipped unparsed, which is what lets the scan cope with many gigabytes.
_LINE_NEEDLES = tuple(
    n.encode()
    for n in (
        '"attachment"', "compact", "bridge", "mcp__", "memory", "CLAUDE", "AGENTS.md",
        "/mnt/project-files", ".claude/rules", ".claude\\\\rules", '"init"', "git clone", "hook_response", "composer_notice",
        '"is_error":true', '"is_error": true', "No such file or directory", "cannot access", "File does not exist",
        "Cannot find path",
        "wake reason=", "relay from=", "cross-session-message", "routine-fire-payload", "system-note",
    )
) + tuple(tag.encode() for tag, _ in TEXT_STORES)
_HEAD_LINES = 40


def norm(text: str) -> str:
    """One spelling for Windows and POSIX paths inside serialized input."""
    return text.replace("\\\\", "/").replace("\\", "/")


def safe_token(value: object) -> str:
    return value if isinstance(value, str) and SAFE_TOKEN.match(value) else "other"


class Record:
    """What one session's transcript shows."""

    def __init__(self, source: str, path: str, session_id: str, side: str) -> None:
        self.source = source
        self.path = path
        self.session_id = session_id
        self.side = side
        self.surface = None
        self.timestamp = None
        self.cc_version = None
        self.entrypoint = None
        self.projects_session = False
        self.stores = collections.defaultdict(set)
        self.flags = set()
        self.attachment_types = set()
        self.unmodeled = set()
        # cwd of the first SDK init event (the event stream of a cloud session); None when there is none
        self.start_cwd = None
        # cwd of the first transcript record that has one
        self.first_cwd = None
        # tool calls waiting for their result: tool_use id -> [(store, mode, what a failure names, proof needed)],
        # with a fifth item where ``instruction_access`` holds the access back until the end of the scan
        self.pending: dict[str, list[tuple[Any, ...]]] = {}
        # results seen before their call (some streams are not in order): id -> (failed, lines that report a missing path)
        self.early: dict[str, tuple[bool, str]] = {}
        # accesses by path, held until the end of the scan: store -> modes; and stores a result said are not there
        self.by_path: dict[str, set[str]] = {}
        self.absent: set[str] = set()
        # accesses whose own command could not show a failure: store -> modes; and stores a call did show reached
        self.unverified: dict[str, set[str]] = {}
        self.reached: set[str] = set()
        # whether a record has yet said which machine this part of the file was written on
        self.phase_known = False
        # True while the records come from another machine's phase of a moved session
        self.foreign_phase = False
        self.environment_seen = False
        self.records = 0
        # compact extract: whether any line is a tool result; cloud transcript: whether it has this thread's own section
        self.has_results = False
        self.has_thread = False
        # whether the main thread's first prompt is a project's envelope; None until that prompt is read
        self.first_prompt: bool | None = None
        # a subagent's thread: its user text is the prompt its parent session wrote, never the harness's
        self.subagent = False
        # auto memory folders the session's own records name (a setting can put one anywhere)
        self.memory_dirs: set[str] = set()
        # accesses to instruction files in a temp folder, held until the end of the scan:
        # ((order of the call, path, how a write changes the file), store, mode, what a failure names, proof needed)
        self.temp_held: list[tuple[Any, ...]] = []
        self.temp_calls = 0

    def add(self, store: str, mode: str) -> None:
        self.stores[store].add(mode)

    def instruction_access(self, store: str, mode: str, path: str, proof: str, how: str = "",
                           through_cd: str = "") -> tuple[Any, ...]:
        """An instruction file's access in the form ``pending`` holds.

        A file by such a name in a temp folder may be a repository's, cloned
        there, or one the session made itself: a test's stand-in, a scratch
        copy, a download. Its accesses wait for the end of the scan (see
        ``settle_all``): they count only if the file was there before the
        session first wrote it. A session that started in the temp folder has
        that folder as its project.

        ``how`` is how a write changes the file (see ``ShellWord.how``), and
        ``through_cd`` is the last part of the folder when the path rests on a
        ``cd`` of the same command: such an access is dropped when the result
        shows a ``cd`` to a folder of that name failing.
        """
        base = path.rstrip("/").rsplit("/", 1)[-1]
        if _SHELL_PATH_RE.match(path):
            path = joined("", path)  # "/tmp/../home/x" is not in a temp folder
        held = None
        if TEMP_FOLDER_RE.search(path) and not any(
                isinstance(cwd, str) and TEMP_FOLDER_RE.search(norm(cwd))
                and (path + "/").lower().startswith(joined("", norm(cwd)).rstrip("/").lower() + "/")
                for cwd in (self.start_cwd, self.first_cwd)):
            self.temp_calls += 1
            held = (self.temp_calls, path, how)
        return (store, mode, base, proof, held, through_cd) if held or through_cd else (store, mode, base, proof)

    def settle(self, tool_id: object, failed: bool, output: str) -> None:
        """Count a waiting tool call's accesses, unless its result says it failed.

        An access by path waits for the end of the scan: a result that reports
        the store's own folder missing means no call in this session reached it,
        the ones that hid their errors included.
        """
        missing = [line for line in output.splitlines() if _MISSING_RE.search(line)]
        cd_failed = [line for line in output.splitlines() if _CD_FAILED_RE.search(line)]
        read_here: set[str] = set()  # the temp-folder files this call read before it wrote them
        for store, mode, root, proof, *more in self.pending.pop(tool_id, ()) if isinstance(tool_id, str) else ():
            held, through_cd = more if more else (None, "")
            if store in ABSENT_ROOTS:
                reported = {path.rstrip("/*") for line in missing for path in _REPORTED_PATH_RE.findall(line)}
                if reported & set(ABSENT_ROOTS[store]):
                    self.absent.add(store)
            named_missing = any(root in line for line in missing)
            if held and mode == "read" and not named_missing:
                read_here.add(held[1].lower())
            if failed or named_missing or (through_cd and any(through_cd in line for line in cd_failed)):
                if failed and held and held[2] == "redirect" and not named_missing and held[1].lower() not in read_here:
                    # the shell makes a redirect's file before the command runs, so a command that failed
                    # still made it: not counted, but it says whose file it is ("" for the store: see settle_all)
                    self.temp_held.append((held, "", mode, root, proof))
                continue
            if proof == "output" and output.strip():
                proof = ""
            self.count(store, mode, root, proof, held)

    def count(self, store: str, mode: str, root: str, proof: str, held: tuple[int, str, str] | None = None) -> None:
        """One access that did not fail. With proof still owed it waits for the session to show the store is there."""
        if held:
            self.temp_held.append((held, store, mode, root, proof))
            return
        if proof:
            self.unverified.setdefault(store, set()).add(mode)
            return
        if root != "\0":
            self.reached.add(store)
        if store in ABSENT_ROOTS and root != "\0":
            self.by_path.setdefault(store, set()).add(mode)
        else:
            self.add(store, mode)

    def result(self, tool_id: object, failed: bool, output: str) -> None:
        """A tool result: settle its call, or keep what matters of it until the call turns up."""
        if not isinstance(tool_id, str) or not tool_id:
            return
        if tool_id in self.pending:
            self.settle(tool_id, failed, output)
        elif len(self.early) < 4096:
            missing = "\n".join(line[:400] for line in output.splitlines()
                                if _MISSING_RE.search(line) or _CD_FAILED_RE.search(line))
            if failed or missing:
                self.early[tool_id] = (failed, missing[:4000])

    def set_phase(self, foreign: bool) -> None:
        """Say which machine the records that follow were written on.

        A session moved here from another machine keeps that machine's records.
        When the first evidence in the file says "elsewhere", everything read so
        far was written there too, so it is dropped.
        """
        if foreign and not self.phase_known:
            self.stores.clear()
            self.flags.clear()
            self.attachment_types.clear()
            self.unmodeled.clear()
            self.pending.clear()
            self.early.clear()
            self.by_path.clear()
            self.absent.clear()
            self.unverified.clear()
            self.reached.clear()
            self.first_prompt = None
            self.memory_dirs.clear()
            self.temp_held.clear()
        self.phase_known = True
        self.foreign_phase = foreign
        if foreign:
            self.flags.add("moved_session_earlier_phase")

    def settle_all(self) -> None:
        """A call whose result never came is counted: nothing says it failed."""
        for tool_id in list(self.pending):
            self.settle(tool_id, False, "")
        made: dict[str, bool] = {}
        for (_, path, how), store, mode, root, proof in sorted(self.temp_held):
            # the first call to reach the file says where it came from: one that writes it made it, unless it
            # edits in place, which needs a file that is there. In the records every append that came first
            # built a fixture. (Temp folders on Windows and macOS do not tell upper case from lower.)
            if made.setdefault(path.lower(), mode == "wrote" and how != "edit"):
                if store:
                    self.flags.add("made_in_temp_folder")
            elif store:
                self.count(store, mode, root, proof)
        self.temp_held.clear()
        for store, modes in self.by_path.items():
            if store not in self.absent:
                self.stores[store].update(modes)
        self.by_path.clear()
        for store, modes in self.unverified.items():
            # a call that could not show its own failure counts once another call, or the harness, shows the store
            if store not in self.absent and (store in self.reached or "loaded" in self.stores.get(store, ())):
                self.stores[store].update(modes)
            else:
                self.flags.add("path_probe_unverified")
        self.unverified.clear()

    def as_dict(self, tz: tzinfo) -> dict[str, Any]:
        return {
            "source": self.source,
            "path": self.path,
            "session_id": self.session_id,
            "side": self.side,
            "surface": self.surface,
            "month": month_of(self.timestamp, tz),
            "cc_version": self.cc_version,
            "entrypoint": self.entrypoint,
            "stores": {k: sorted(v) for k, v in sorted(self.stores.items())},
            "flags": sorted(self.flags),
            "attachment_types": sorted(self.attachment_types),
            "unmodeled": sorted(self.unmodeled),
        }


# ---------- classification ----------

def local_surface(side: str, entrypoint: str | None, projects_session: bool, is_subagent: bool) -> str:
    """Vendored from ai-usage-dashboard Get-SessionSurface (Timeline.psm1)."""
    if is_subagent:
        return "subagent"
    if side == "desktop-app":
        return "cowork"
    if projects_session:
        return "project-session-on-device"
    entry = entrypoint or ""
    if entry.startswith("claude-desktop"):
        return "desktop-code"
    if entry == "cli":
        return "cli"
    if not entry:
        return "no-entrypoint"
    return "entrypoint:" + safe_token(entry)


# What marks a Claude Code session on this machine as one a project started,
# besides the transcript's own ``projectsSession`` mark (older sessions lack it).
PROJECT_SESSION_FLAGS = ("prompt_remote_control_project", "prompt_project_memory_section")
_ENVELOPE_START_RE = re.compile(r'\s*<(?:wake reason|relay from)="[a-z-]+"[ >]')
REMOTE_CONTROL_PROJECT = "over Remote Control from a Claude Code project conversation"


def is_project_session(rec: Record) -> bool:
    """Whether a local main thread was started from a project.

    The product's own mark settles it. Without the mark, the recorded system
    prompt does (it says the session was started over Remote Control from a
    project conversation, or it carries the project's memory section), or the
    session's very first prompt does (the project's wake or relay envelope).
    A later message that quotes an envelope proves nothing.
    """
    if rec.projects_session:
        return True
    if rec.first_prompt or any(flag in rec.flags for flag in PROJECT_SESSION_FLAGS):
        rec.flags.add("project_session_unmarked")
        return True
    return False


CLOUD_ORIGINS = {
    "claude_code_cli": "cloud-from-cli",
    "desktop_app": "cloud-from-desktop",
    "ios": "cloud-from-ios",
    "android": "cloud-from-android",
    "web_claude_ai": "cloud-from-web",
}
_DUET_RE = re.compile(r"duet|^config:aibo($|-routine)|^config:app:com\.anthropic\.aibo$")


def cloud_surface(tags: list[Any] | None, origin: object) -> str:
    """Vendored from ai-usage-dashboard Get-CloudKind (Timeline.psm1).

    One addition: the owner's own Duet chat (``config:aibo-owners-own-chat``)
    is reported apart from Duet's other sessions (routine fires, heartbeats),
    because it is the chat surface of Duet. Every other Duet-labeled session is
    ``duet``, the name the usage dashboard uses, whatever Projects tags it has.
    """
    tags = [t for t in (tags or []) if isinstance(t, str)]
    origin = origin if isinstance(origin, str) else ""
    if any(_DUET_RE.search(x) for x in tags + [origin]):
        return "duet-own-chat" if "config:aibo-owners-own-chat" in tags else "duet"
    if "hearth-overview" in tags or "config:hearth-channel-session" in tags:
        return "project-coordinator"
    if "hearth-thread" in tags:
        return "project-thread"
    if "cowork-remote" in tags:
        return "cowork-remote"
    if origin == "claude-in-hearth":
        return "project-thread"
    if origin in CLOUD_ORIGINS:
        return CLOUD_ORIGINS[origin]
    if re.search(r"trigger|routine|schedule", origin):
        return "routine"
    return "cloud-other"


def cloud_side(environment_kind: object) -> str:
    if environment_kind == "anthropic_cloud":
        return "cloud-sandbox"
    if environment_kind == "bridge":
        return "remote-control-device"
    if not environment_kind:
        return "cloud-unknown"
    return "cloud-" + safe_token(environment_kind)


def classify_instruction_file(rec: Record, entry: object) -> None:
    """One file of an `instructions` attachment: what the harness loaded."""
    if not isinstance(entry, dict):
        return
    path = norm(str(entry.get("path") or ""))
    kind = str(entry.get("type") or "")
    base = path.rsplit("/", 1)[-1]
    if "/.claude/rules/" in path:
        rec.add("claude_rules", "loaded")
    elif kind == "AutoMem" or base == "MEMORY.md":
        rec.add("auto_memory_index", "loaded")
        if kind == "AutoMem" and "/" in path.rstrip("/"):
            rec.memory_dirs.add(path.rsplit("/", 1)[0])
    elif kind == "Local" or base == "CLAUDE.local.md":
        rec.add("claude_local_md", "loaded")
    elif kind == "User":
        rec.add("user_agents_md" if base == "AGENTS.md" else "user_claude_md", "loaded")
    elif kind == "Project":
        if base == "AGENTS.md":
            rec.add("project_agents_md", "loaded")
        elif base == "CLAUDE.md":
            rec.add("project_claude_md", "loaded")
        else:
            rec.add("project_imported_file", "loaded")
    elif kind in ("Managed", "Enterprise", "Policy"):
        rec.add("managed_policy_md", "loaded")
    else:
        rec.add("instructions_other", "loaded")
        rec.unmodeled.add("instructions-type:" + safe_token(kind.lower()))


# the rest of the opening line stays: it can redirect the command
_HEREDOC_RE = re.compile(r"(?<!<)<<-?[^\S\n]*\\?(['\"]?)([A-Za-z_][\w-]*(?![\w-]))\1([^\n]*)(?=\n)(?s:.*?)\n\s*\2(?![\w-])")
# an opening line alone: what is left of a heredoc whose terminator line never comes
_HEREDOC_OPEN_RE = re.compile(r"(?<!<)<<-?[^\S\n]*\\?(['\"]?)([A-Za-z_][\w-]*(?![\w-]))\1([^\n]*)\n")
_SHELL_PATH_RE = re.compile(r"(?:~|\$HOME|\$\{HOME\}|/|[A-Za-z]:[\\/])[^\s\"'|;&<>()]*")
_INPUT_KEY_RE = re.compile(r'"(file_path|notebook_path|path|path_prefix|command|glob|pattern)":\s*"((?:[^"\\]|\\.)*)')


def real_input(tool_input: object) -> object:
    """A tool input as a dict. The compact extract stores some as serialized, possibly cut, text."""
    if not isinstance(tool_input, dict) or not isinstance(tool_input.get("_s"), str):
        return tool_input
    try:
        parsed = json.loads(tool_input["_s"])
    except ValueError:
        parsed = None
    if isinstance(parsed, dict):
        return parsed
    found = {}
    for key, value in _INPUT_KEY_RE.findall(tool_input["_s"]):
        try:
            found.setdefault(key, json.loads('"' + value + '"'))
        except ValueError:
            found.setdefault(key, value)
    return found


_QUOTED_RE = re.compile(r'"(?:[^"\\]|\\.)*"|\'[^\']*\'', re.DOTALL)


def open_quote(text: str, upto: int) -> int:
    """Where the shell quote that is still open at ``upto`` began; -1 when none is."""
    state, opened, i = "", -1, 0
    while i < upto:
        char = text[i]
        if state == "'":
            if char == "'":
                state = ""
        elif char == "\\":
            i += 1
        elif state == '"':
            if char == '"':
                state = ""
        elif char in "'\"":
            state, opened = char, i
        i += 1
    return opened if state else -1


# A command that throws its error messages away cannot show that its path was missing.
_ERRORS_DISCARDED_RE = re.compile(
    r"(?:2>>?|&>>?)\s*/dev/null|2>&-|>\s*/dev/null\s+2>&1|2>\s*\$null"
    r"|-ErrorAction\s+(?:SilentlyContinue|Ignore)|-ea\s+(?:0|SilentlyContinue|Ignore)", re.IGNORECASE)
_EXISTENCE_TEST_RE = re.compile(r"^\s*(?:(?:el)?if\s|while\s|until\s)?\s*!?\s*(?:\[\[?\s|test\s)|\bTest-Path\b", re.IGNORECASE)
_COMMAND_BREAK_RE = re.compile(r"\|\||&&|(?<!>)\||[;\n(){}`]")
_OTHER_COMMANDS_RE = re.compile(r"\|\||&&|[;\n(){}`]")
# Commands that print nothing when their file is missing and its error is thrown away,
# and filters that print nothing when nothing reaches them.
_SILENT_WHEN_MISSING = frozenset((
    "ls", "cat", "head", "tail", "find", "grep", "egrep", "fgrep", "rg", "stat", "nl", "sed",
    "get-content", "gc", "get-childitem", "dir", "type",
))
_PASS_THROUGH = frozenset((
    "head", "tail", "sort", "uniq", "cat", "grep", "egrep", "fgrep", "rg", "cut", "tr", "sed", "nl", "column", "fold",
))


_FIND_LINK_OPTIONS = frozenset(("-L", "-H", "-P"))


def mask_quotes(text: str) -> str:
    """The text with each quoted string blanked, every offset kept."""
    return _QUOTED_RE.sub(lambda match: match.group(0)[0] + " " * (len(match.group(0)) - 2) + match.group(0)[-1], text)


def first_verb(stage: str) -> str:
    """The command a pipeline stage runs: its first word past prefixes and assignments, lower case."""
    for word in stage.split():
        if word.lower() in _COMMAND_PREFIXES or re.match(r"^\w+=", word):
            continue
        return word.rsplit("/", 1)[-1].lower()
    return ""


def names_one_file(stage: str, verb: str) -> bool:
    """Whether a command names exactly one file or folder, so that its output can only come from that one."""
    words = stage.split()
    while words and (words[0].lower() in _COMMAND_PREFIXES or re.match(r"^\w+=", words[0])):
        words = words[1:]
    named = 0
    for word in words[1:]:
        if re.match(r"^(?:\d*>>?|&>>?)", word) or word in ("/dev/null", "$null"):
            continue
        if verb == "find" and word in _FIND_LINK_OPTIONS:
            continue
        if verb == "find" and (word.startswith("-") or word in ("!", "\\(")):
            break
        if not word.startswith("-") and not word.isdigit():
            named += 1
    pattern_first = verb in _PATTERN_FIRST and not any(word in ("-e", "-f") for word in words)
    return named == (2 if pattern_first else 1)


def pipeline_prints_only_what_it_read(masked: str) -> bool:
    """Whether a whole command is one pipeline whose output can only be what its first stage read from one file."""
    if _OTHER_COMMANDS_RE.search(masked.strip()):
        return False
    stages = masked.split("|")
    verbs = [first_verb(stage) for stage in stages]
    return (verbs[0] in _SILENT_WHEN_MISSING and names_one_file(stages[0], verbs[0])
            and all(verb in _PASS_THROUGH for verb in verbs[1:]))


def proof_needed(masked: str, start: int, end: int) -> str:
    """What a path word of a shell command still owes before it shows the path was reached.

    ``""`` when the command would show its own failure. ``"output"`` when it
    throws its errors away but is the whole command and prints only what it
    read, so any output shows a read. ``"hidden"`` when nothing the call
    returns can show it: errors thrown away among other commands, or a bare
    existence test.
    """
    breaks = list(_COMMAND_BREAK_RE.finditer(masked))
    left = max((match.end() for match in breaks if match.end() <= start), default=0)
    right = min((match.start() for match in breaks if match.start() >= end), default=len(masked))
    own = masked[left:right]
    if _EXISTENCE_TEST_RE.search(own):
        return "hidden"
    if not _ERRORS_DISCARDED_RE.search(own):
        return ""
    if pipeline_prints_only_what_it_read(masked) and "|" not in masked[:start]:
        return "output"
    return "hidden"


# The ampersand of a redirect (``2>&1``, ``&>file``) does not end a command.
_SEGMENT_RE = re.compile(r"\|\||&&|(?<![>&])&(?![>&])|(?<!>)\||[;()\n`]")
# a quoted string, an escaped character or a comment, whichever starts first
_QUOTE_OR_COMMENT_RE = re.compile(
    r'(?P<quoted>"(?:[^"\\]|\\.)*"|\'[^\']*\')|(?P<escaped>\\.)|(?P<comment>(?<![^\s;&|()])#[^\n]*)', re.DOTALL)


# what a command or process substitution, a subshell or backticks hold is code again
_CODE_INSIDE = frozenset(("", "$(", "(", "`"))


def shell_contexts(text: str, stops: Sequence[int]) -> list[str]:
    """What each position of ``stops`` (ascending) in a shell command is inside of, in one pass.

    ``""``, ``"$("``, ``"("`` or a backtick where the shell reads code; else the
    opener of the innermost construct that is not code: a quote, ``#`` for a
    comment, ``((`` or ``$[`` for arithmetic. A command substitution inside a
    double-quoted string is code, which is how a commit message or a pull
    request text is usually passed: ``-m "$(cat <<'EOF'``. Not modeled: the
    ``)`` that ends a ``case`` pattern, which is read as closing a substitution.
    """
    found: list[str] = []
    stack: list[str] = []
    comment = False
    i = 0
    for stop in stops:
        while i < stop:
            char = text[i]
            top = stack[-1] if stack else ""
            if comment:
                comment = char != "\n"
            elif top == "'":
                if char == "'":
                    stack.pop()
            elif char == "\\":
                i += 1  # the next character is escaped
            elif top == "$'":
                if char == "'":
                    stack.pop()
            elif top == '"' or top in _CODE_INSIDE:
                code = top != '"'
                if char == '"':
                    stack.pop() if top == '"' else stack.append('"')
                elif text.startswith("$((", i) or (code and text.startswith("((", i)):
                    stack.append("((")
                    i += 2 if char == "$" else 1
                elif text.startswith("$(", i):
                    stack.append("$(")
                    i += 1
                elif char == "`":
                    stack.pop() if top == "`" else stack.append("`")
                elif not code:
                    pass  # the rest opens nothing inside a double-quoted string
                elif char == "'":
                    stack.append("'")
                elif text.startswith(("$'", "$["), i):
                    stack.append(text[i:i + 2])
                    i += 1
                elif char == "#" and text[i - 1:i] in ("", " ", "\t", "\n", ";", "&", "|", "(", ")"):
                    comment = True
                elif char == "(":
                    stack.append("(")
                elif char == ")" and top in ("$(", "("):
                    stack.pop()
            elif (top == "((" and text.startswith("))", i)) or (top == "$[" and char == "]"):
                stack.pop()
                i += 1 if top == "((" else 0
            i += 1
        found.append("#" if comment else stack[-1] if stack else "")
    return found


def shell_context(text: str, at: int) -> str:
    """What position ``at`` of a shell command is inside of (see ``shell_contexts``)."""
    return shell_contexts(text, (at,))[0]


def without_heredoc_bodies(command: str) -> str:
    """The command with its heredoc bodies taken out; the rest of each opening line stays.

    A body with no terminator line runs to the end of the command, as in the
    shell. The compact extract cuts a long command, and the prose of a cut body
    read as commands would name files that nothing touched. Only an opener the
    shell would read as one starts such a body: ``<<`` and a word inside a
    quoted string, a comment or an arithmetic expression hide nothing.
    """
    text = command
    while True:
        # again for a second heredoc opened on the same line: its opener was kept with the first one's line
        shorter = _HEREDOC_RE.sub(lambda m: m.group(3) + "\n", text)
        if shorter == text:
            break
        text = shorter
    openers = list(_HEREDOC_OPEN_RE.finditer(text))
    if not openers:
        return text
    for match, context in zip(openers, shell_contexts(text, [m.start() for m in openers])):
        if context in _CODE_INSIDE:
            return text[:match.start()] + match.group(3) + "\n"
    return text


# a redirection operator, a shell word (quoted parts included), or a quote that never closes
_TOKEN_RE = re.compile(
    r'(?P<op>(?:\d+|&)?>>?(?:\||&(?:\d+|-))?|<+(?:&(?:\d+|-))?)'
    r'|(?P<word>(?:"(?:[^"\\]|\\.)*"|\'[^\']*\'|\\.|[^\s"\'<>\\])+)'
    r'|(?P<stray>["\'\\])', re.DOTALL)
_COMMAND_PREFIXES = frozenset(("sudo", "time", "command", "builtin", "exec", "nice", "env", "nohup", "timeout"))
# The options of those that take the next word as their value. "command -v" and "exec -a" run nothing
# or rename it, so the options of those two are left where they stand.
_PREFIX_VALUE_OPTIONS = {
    "sudo": frozenset(("-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-r", "-t", "-U")),
    "nice": frozenset(("-n",)), "env": frozenset(("-u", "-C")), "timeout": frozenset(("-s", "-k")),
    "time": frozenset(("-o", "-f")), "nohup": frozenset(),
}
# words that can stand before the command of a segment
_SHELL_KEYWORDS = frozenset(("if", "then", "elif", "else", "while", "until", "do", "!", "{"))
# Commands whose file arguments they read, and those that take a pattern or script first.
_FILE_READERS = frozenset((
    "cat", "head", "tail", "less", "more", "nl", "tac", "bat", "wc", "diff", "cmp", "sed", "awk", "grep", "egrep",
    "fgrep", "rg", "get-content", "gc", "type", "select-string",
))
_PATTERN_FIRST = frozenset(("sed", "awk", "grep", "egrep", "fgrep", "rg", "select-string"))
# Commands that reach a store's path without printing a file's text: listings, tests, and other readers of a path.
_PATH_READERS = frozenset((
    "ls", "find", "stat", "tree", "du", "file", "dir", "get-childitem", "get-item", "test", "[", "[[", "test-path",
    "cd", "pushd", "for", "source", ".", "sort", "uniq", "cut", "jq", "yq", "md5sum", "sha256sum", "comm", "paste",
    "column", "od", "xxd", "strings", "zcat", "realpath", "readlink",
))
# Commands that write every file they name, and those that write their last argument (or -t's) from the others.
_FILE_WRITERS = frozenset((
    "rm", "rmdir", "unlink", "mkdir", "touch", "tee", "truncate", "set-content", "add-content", "out-file",
    "new-item", "remove-item",
))
_COPIERS = frozenset(("cp", "mv", "install", "rsync", "ln", "copy-item", "move-item"))
# The options that name the file a download writes.
_OUTPUT_OPTIONS = {
    "curl": re.compile(r"^(?:-[a-zA-Z]*o|--output)$"),
    "wget": re.compile(r"^(?:-[a-zA-Z]*O|--output-document)$"),
}


# The options, by command, whose next word is a value and not a file the command reads or writes.
_GREP_VALUES = frozenset(("-e", "-f", "-m", "-A", "-B", "-C", "-d", "-g", "-t", "--include", "--exclude", "--exclude-dir"))
_VALUE_OPTIONS = {
    **{verb: _GREP_VALUES for verb in ("grep", "egrep", "fgrep", "rg")},
    "sed": frozenset(("-e", "-f", "-l")), "awk": frozenset(("-f", "-F", "-v")),
    "diff": frozenset(("-L", "--label")),
    "touch": frozenset(("-r", "-d", "-t", "--reference", "--date")),
    "truncate": frozenset(("-r", "-s", "--reference", "--size")),
    "mkdir": frozenset(("-m",)), "install": frozenset(("-m", "-o", "-g", "-S")),
    "rsync": frozenset(("-e", "-f", "--exclude", "--include", "--filter", "--exclude-from", "--include-from",
                        "--files-from", "--log-file", "--rsh")),
}
_POWERSHELL_VALUES = frozenset((
    "-value", "-target", "-itemtype", "-type", "-filter", "-include", "-exclude", "-encoding", "-name", "-pattern",
    "-totalcount", "-head", "-first", "-tail", "-last", "-delimiter", "-stream", "-credential", "-depth", "-context",
    "-inputobject", "-width", "-readcount", "-erroraction", "-attributes",
))


def _takes_value(verb: str, option: str) -> bool:
    """Whether an option of this command is followed by a value that is no file it reads or writes."""
    if verb == "gc" or "-" in verb:
        return option.lower() in _POWERSHELL_VALUES
    return option in _VALUE_OPTIONS.get(verb, ())


def _past_prefix(words: list[tuple[str, int, int]]) -> list[tuple[str, int, int]]:
    """The command a prefix such as ``sudo -u x`` or ``timeout 5`` runs."""
    prefix, words = words[0][0].lower(), words[1:]
    if prefix in _PREFIX_VALUE_OPTIONS:
        while words and words[0][0].startswith("-"):
            words = words[2 if words[0][0] in _PREFIX_VALUE_OPTIONS[prefix] else 1:]
        if prefix == "timeout":
            words = words[1:]
    return words


class ShellWord(NamedTuple):
    """One file a shell command may read or write."""

    text: str  # the word without its quotes
    quoted: bool  # written as a quoted string or a substitution: not a file name to the instruction rules
    mode: str  # "read" or "wrote"
    listing: bool  # read only by a command that does not print the file
    start: int
    end: int
    segment: int
    errors_discarded: bool
    folder: str = ""  # the folder an earlier ``cd`` of the same command named; "" when it names none for sure
    # of a write: "edit" (``sed -i``) changes a file that is there, "remove" takes it away, and the rest make
    # it when it is not there: "redirect" (the shell opens it, even if the command then fails) and "" (the
    # command writes it: ``tee``, ``cp``, ``touch``)
    how: str = ""


def _unquoted(raw: str) -> str:
    return re.sub(r'"((?:[^"\\]|\\.)*)"|\'([^\']*)\'', lambda m: m.group(1) if m.group(1) is not None else m.group(2), raw)


def _arguments(verb: str, words: list[tuple[str, int, int]]) -> Iterator[tuple[str, int, int, str]]:
    """The arguments of one command that name a file it reads or writes, each with its mode."""
    args = words[1:]
    if verb in _OUTPUT_OPTIONS or verb == "dd":
        for index, (raw, start, end) in enumerate(args):
            option, separator, value = raw.partition("=")
            if verb == "dd":
                if option in ("if", "of") and separator:
                    yield value, start, end, "read" if option == "if" else "wrote"
            elif separator and _OUTPUT_OPTIONS[verb].match(option):
                yield value, start, end, "wrote"
            elif _OUTPUT_OPTIONS[verb].match(raw) and index + 1 < len(args):
                yield (*args[index + 1], "wrote")
        return
    if verb not in _FILE_READERS | _PATH_READERS | _FILE_WRITERS | _COPIERS:
        return
    in_place = verb == "sed" and any(re.match(r"^-[a-zA-Z]*i", raw) or raw.startswith("--in-place") for raw, _, _ in args)
    skip_pattern = verb in _PATTERN_FIRST and not any(
        raw in ("-e", "-f") or raw.lower() == "-pattern" for raw, _, _ in args)
    named: list[tuple[str, int, int]] = []
    into: list[tuple[str, int, int]] = []
    target_next = value_next = False
    for raw, start, end in args:
        if value_next:
            value_next = False
            continue
        if verb == "find" and raw in _FIND_LINK_OPTIONS:
            continue
        if verb == "find" and (raw.startswith("-") or raw in ("!", "\\(")):
            break
        if verb in _COPIERS and raw.startswith("--target-directory="):
            into.append((raw.partition("=")[2], start, end))
        elif (verb in ("cp", "mv", "install", "ln") and raw in ("-t", "--target-directory")
              or verb in _COPIERS and raw.lower() == "-destination"):
            target_next = True
        elif raw.startswith("-"):
            value_next = _takes_value(verb, raw)
        elif target_next:
            target_next = False
            into.append((raw, start, end))
        elif skip_pattern:
            # the first word that is not an option is the pattern or script, quoted or not
            skip_pattern = False
        else:
            named.append((raw, start, end))
    if verb in _COPIERS:
        # with one file and no target, cp fails, rsync lists, and ln and Copy-Item write in the working folder
        if not into and len(named) > 1:
            into = [named.pop()]
        # a link reads nothing of what it points at
        for word in [] if verb == "ln" else named:
            yield (*word, "read")
        for word in into:
            yield (*word, "wrote")
        return
    if verb in ("set-content", "add-content"):
        # a second word is the content
        named = named[:1]
    for word in named:
        yield (*word, "wrote" if in_place or verb in _FILE_WRITERS else "read")


# One plain statement at the start of a command: "cd" or "set", or an assignment of one absolute path.
_OPENING_STATEMENT_RE = re.compile(
    r"\s*(?:(?:cd|set)(?:[^\S\n]+[\w./~-]+)*[^\S\n]*[;\n]"
    r"|(?:export[^\S\n]+)?(?P<name>[A-Za-z_]\w*)=(?:(?P<bare>(?:~|\$HOME|\$\{HOME\}|[A-Za-z]:)?/[\w./@+-]*)"
    r"|\"(?P<double>(?:\$HOME|\$\{HOME\}|[A-Za-z]:)?/[\w./@+-]*)\"|'(?P<single>(?:[A-Za-z]:)?/[\w./@+-]*)')"
    r"[^\S\n]*(?:;|&&|\n))")
_RUNS_OTHER_CODE_RE = re.compile(
    r"(?:^|[\s;&|(])(?:eval|source)\s|(?:^|[\n;&|({]|\b(?:then|do|else)\b)[^\S\n]*\.[^\S\n]")
_VARIABLE_PATH_RE = re.compile(r"\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})(?=/|$)")
# In these a word can be the text searched for, and a wrong guess would be a read that never happened.
_SEARCHERS = frozenset(("grep", "egrep", "fgrep", "rg", "select-string"))


def fixed_paths(text: str) -> dict[str, str]:
    """The variables a command sets to one absolute path before it does anything else.

    Only the opening statements count: an assignment further on may stand in a
    branch, a subshell or a function that never reaches the word that uses it.
    A name that comes up again other than as ``$NAME`` may have been set again.
    """
    values: dict[str, str] = {}
    end = 0
    while statement := _OPENING_STATEMENT_RE.match(text, end):
        end = statement.end()
        if statement["name"]:
            values[statement["name"]] = statement["bare"] or statement["double"] or statement["single"]
    rest = text[end:]
    if not values or _RUNS_OTHER_CODE_RE.search(rest):
        return {}
    named_again = set(re.findall(r"(?<![\w$])(?<!\$\{)[A-Za-z_]\w*", rest))
    home_changes = "HOME" in values or "HOME" in named_again
    return {name: value for name, value in values.items()
            if name not in named_again and not (home_changes and ("HOME" in value or value.startswith("~")))}


def _followed(raw: str, known: dict[str, str]) -> str | None:
    """The path a word names through one of the fixed variables; None when it names none."""
    if not known or raw.startswith("'"):
        return None
    text = _unquoted(raw)
    match = _VARIABLE_PATH_RE.match(text)
    value = known.get(match.group(1) or match.group(2)) if match else None
    return None if match is None or value is None else value + text[match.end():]


# ``eval`` may run a cd: after it the folder is not known.
_FOLDER_CHANGERS = frozenset(("cd", "pushd", "popd", "chdir", "set-location", "sl", "push-location", "pop-location", "eval"))
# A cd inside one of these may never run: a branch, a loop body, a function.
_BLOCK_OPENERS = frozenset(("if", "while", "until", "for", "case", "select", "function", "{"))
_BLOCK_CLOSERS = frozenset(("fi", "done", "esac", "}"))


def joined(folder: str, name: str) -> str:
    """``name`` as a command standing in ``folder`` reads it, with "." and ".." worked out."""
    path = name if _SHELL_PATH_RE.match(name) else folder.rstrip("/") + "/" + name
    root, *parts = path.split("/")
    kept: list[str] = []
    for part in parts:
        if part == "..":
            if kept and kept[-1] != "..":
                kept.pop()
            elif root:
                kept.append(part)  # above "~" or a drive: left as written, so it names no known folder
        elif part not in ("", "."):
            kept.append(part)
    return "/".join([root, *kept]) or "/"


_REMOVERS = frozenset(("rm", "unlink", "rmdir", "remove-item"))


def _moved(folder: str, words: list[tuple[str, int, int]], known: dict[str, str]) -> str:
    """The folder one ``cd`` leaves a command in; "" when its words do not say for sure."""
    targets = [raw for raw, _, _ in words[1:] if raw == "-" or not raw.startswith("-")]
    if _unquoted(words[0][0]).rsplit("/", 1)[-1].lower() not in ("cd", "chdir", "set-location", "sl") or len(targets) != 1:
        return ""  # back to an earlier folder, or to one this does not work out
    target = _followed(targets[0], known)
    if target is None:
        target = _unquoted(targets[0])
        if target == "-" or targets[0].startswith("'") or re.search(r"[$`*?\[]", re.sub(r"^\$(?:HOME|\{HOME\})(?=/|$)", "", target)):
            return ""
    target = norm(target)
    return joined(folder, target) if folder or _SHELL_PATH_RE.match(target) else ""


def parse_shell(command: str) -> tuple[str, list[ShellWord]]:
    """The files a shell command reads or writes, and the command with quoted text and comments blanked.

    A file is read when it is an argument of a command known to read
    (``cat``, ``grep`` after its pattern, ``ls``, ...) or stands after ``<``,
    and written when it is a redirect's target or an argument a known writer
    changes. Any other command, a heredoc body and a comment name nothing.
    A path that starts with a variable is followed as ``fixed_paths`` allows.

    Each word also carries the folder the command stood in, where an earlier
    ``cd`` of the same command names it. A ``cd`` is followed where the
    command runs it in its own shell and would show its failure: not inside a
    branch, a loop or a function, not after ``||``, not in a pipeline or the
    background, not with its errors thrown away. One after ``&&`` is taken to
    have run (in the records that is how a test project is built: ``mkdir -p
    x && cd x``). A subshell's ``cd`` ends with the subshell.
    """
    text = without_heredoc_bodies(command.replace("\\\n", "  "))

    def blank(match: re.Match[str]) -> str:
        found = match.group(0)
        if match.lastgroup == "quoted":
            return found[0] + " " * (len(found) - 2) + found[-1]
        return "_" * len(found) if match.lastgroup == "escaped" else " " * len(found)

    masked = _QUOTE_OR_COMMENT_RE.sub(blank, text)
    # the text the words are cut from: comments gone, everything else as written
    text = _QUOTE_OR_COMMENT_RE.sub(
        lambda m: " " * len(m.group(0)) if m.lastgroup == "comment" else m.group(0), text)
    breaks = [(m.start(), m.end()) for m in _SEGMENT_RE.finditer(masked)]
    spans = zip([0] + [end for _, end in breaks], [start for start, _ in breaks] + [len(masked)])
    found: list[ShellWord] = []
    known = fixed_paths(text)
    folder = ""
    outer: list[str] = []  # the folder outside each open subshell or substitution
    blocks = 0
    in_backticks = False
    for segment, (left, right) in enumerate(spans):
        opener = masked[breaks[segment - 1][0]:breaks[segment - 1][1]] if segment else ""
        if opener == "(" or (opener == "`" and not in_backticks):
            outer.append(folder)
        elif opener in (")", "`") and outer:
            folder = outer.pop()
        if opener == "`":
            in_backticks = not in_backticks
        discarded = bool(_ERRORS_DISCARDED_RE.search(masked[left:right]))
        words: list[tuple[str, int, int]] = []
        files: list[tuple[str, int, int, str, bool]] = []
        operator = ""
        for token in _TOKEN_RE.finditer(text, left, right):
            if token.lastgroup == "stray":
                words, files = [], []
                break
            if token.lastgroup == "op":
                operator = "" if re.search(r"&[\d-]", token.group(0)) else token.group(0)
                continue
            word = (token.group(0), token.start(), token.end())
            if not operator:
                words.append(word)
            elif not operator.startswith("<<"):
                files.append((*word, "read" if operator == "<" else "wrote", False))
            operator = ""
        for raw, _, _ in words:
            if raw in _BLOCK_OPENERS:
                blocks += 1
            elif raw in _BLOCK_CLOSERS:
                blocks = max(blocks - 1, 0)
            elif raw not in _SHELL_KEYWORDS:
                break
        while words and (words[0][0].lower() in _COMMAND_PREFIXES | _SHELL_KEYWORDS
                         or re.match(r"^\w+=", words[0][0]) or (len(words) > 1 and words[1][0] == "=")):
            if words[0][0].lower() in _COMMAND_PREFIXES:
                words = _past_prefix(words)
            else:
                words = words[2:] if len(words) > 1 and words[1][0] == "=" else words[1:]
        redirects = len(files)
        verb = ""
        if words:
            verb = _unquoted(words[0][0]).rsplit("/", 1)[-1].lower()
            files += [(*arg, verb in _PATH_READERS) for arg in _arguments(verb, words)]
        for index, (raw, start, end, mode, listing) in enumerate(files):
            followed = None if verb in _SEARCHERS and index >= redirects else _followed(raw, known)
            quoted = followed is None and raw[:1] in ("\"", "'", "`", "$", "<") and not re.match(r"^\$(HOME|\{HOME\})/", raw)
            how = ("" if mode == "read" else "redirect" if index < redirects else "edit" if verb == "sed"
                   else "remove" if verb in _REMOVERS else "")
            found.append(ShellWord(_unquoted(raw) if followed is None else followed, quoted, mode,
                                   listing and mode == "read", start, end, segment, discarded, folder, how))
        if verb in _FOLDER_CHANGERS:
            # a cd that is piped or sent to the background moves a subshell, not the command
            closer = masked[breaks[segment][0]:breaks[segment][1]] if segment < len(breaks) else ""
            sure = not blocks and not discarded and opener not in ("||", "|") and closer not in ("|", "&")
            folder = _moved(folder, words, known) if sure else ""
    return masked, found


def shell_accesses(command: str) -> list[tuple[str, str, str]]:
    """The paths a shell command reads or writes, each with ``read`` or ``wrote`` and the proof it still owes.

    Only a word that starts as a path counts (quoted or not): a path inside a
    longer quoted string is prose, a pattern or a program passed with ``-c``.
    """
    masked, words = parse_shell(command)
    found = []
    for word in words:
        match = _SHELL_PATH_RE.match(word.text)
        if not match:
            continue
        proof = proof_needed(masked, word.start, word.end)
        found.append((norm(match.group(0)), word.mode, "hidden" if proof and word.mode == "wrote" else proof))
    return found


def shell_instruction_accesses(command: str) -> list[tuple[str, str, str, str, str]]:
    """The instruction files a shell command reads or writes.

    Each is its path, its mode, the proof still owed, how a write changes the
    file (``ShellWord.how``) and, when the path rests on a ``cd``, the last
    part of that folder's name ("" otherwise).

    A file counts when a command that prints files reads it or a command writes
    it (see ``parse_shell``). A quoted word is a pattern or prose, so it does
    not count, and neither does a command that only names the file (``git
    add``, ``ls``, ``echo``). A relative name after a ``cd`` is given as the
    path under that folder.
    """
    shows_reads = pipeline_prints_only_what_it_read(_QUOTED_RE.sub('""', without_heredoc_bodies(command)))
    found = []
    for word in parse_shell(command)[1]:
        name = norm(word.text)
        if word.quoted or word.listing or word.how == "remove" or name.rsplit("/", 1)[-1] not in INSTRUCTION_NAMES:
            continue
        through_cd = ""
        if word.folder and not _SHELL_PATH_RE.match(name):
            name = joined(word.folder, name)
            through_cd = word.folder.rstrip("/").rsplit("/", 1)[-1]  # "" for the root folder: a cd there cannot fail
        hidden = ""
        if word.errors_discarded:
            hidden = "output" if word.mode == "read" and shows_reads and word.segment == 0 else "hidden"
        found.append((name, word.mode, hidden, word.how, through_cd))
    return found


def instruction_store(path: str) -> str | None:
    """The store an instruction file's path names; None when it is not one."""
    base = path.rstrip("/").rsplit("/", 1)[-1]
    if "/.claude/rules/" in path:
        return "claude_rules"
    if base == "CLAUDE.local.md":
        return "claude_local_md"
    if USER_INSTRUCTIONS_RE.search(path):
        return "user_agents_md" if base == "AGENTS.md" else "user_claude_md"
    if CODEX_USER_INSTRUCTIONS_RE.search(path):
        return None
    if base in INSTRUCTION_NAMES:
        return "project_agents_md" if base == "AGENTS.md" else "project_claude_md"
    return None


def shell_text(name: str, command: str) -> str:
    """A shell tool's command in the form ``parse_shell`` reads.

    PowerShell escapes with a backquote, and its backslash is only a path separator.
    """
    if name != "PowerShell":
        return command
    return command.replace("`\r\n", "  ").replace("`\n", "  ").replace("\\", "/")


def tool_targets(name: str, tool_input: dict[str, Any]) -> list[tuple[str, str | None, str]]:
    """The paths one file or shell tool call names as its target, never its content.

    Each comes with a mode, or None where the tool's own kind decides it, and
    with the proof a shell command still owes (see ``proof_needed``).
    """
    if name in ("Bash", "PowerShell"):
        command = tool_input.get("command")
        return shell_accesses(shell_text(name, command)) if isinstance(command, str) else []
    if name == "Grep":
        keys = ("path", "glob")
    elif name == "Glob":
        keys = ("path", "pattern")
    else:
        keys = ("file_path", "notebook_path", "path")
    return [(norm(tool_input[key]), None, "") for key in keys if isinstance(tool_input.get(key), str) and tool_input[key]]


def classify_tool(rec: Record, name: object, tool_input: object, tool_id: object = None) -> None:
    """One tool call: which store it names and whether it reads or writes.

    With a ``tool_id`` the accesses wait for the call's result (``Record.settle``)
    so that a call that failed is not counted; without one they count at once.
    """
    if not isinstance(name, str):
        return
    tool_input = real_input(tool_input)
    accesses: list[tuple[Any, ...]] = []
    if name.startswith("mcp__"):
        parts = name.split("__")
        server = parts[1] if len(parts) > 1 else ""
        tool = "__".join(parts[2:]).lower()
        if "memory" in server.lower() or "memory" in tool:
            mode = "read" if re.search(r"read|list|view|search|(?<!for)get", tool) else "wrote"
            if server == "memory":
                # the folder is named by the call's own path arguments, never by the content or query it carries
                paths = [norm(tool_input[key]) + "/" for key in ("path", "path_prefix")
                         if isinstance(tool_input, dict) and isinstance(tool_input.get(key), str)]
                classes = [c for c in MEMORY_FOLDER_CLASSES if any(path.startswith("/" + c + "/") for path in paths)]
                for folder in classes:
                    accesses.append(("memory_tool_" + folder, mode, "\0", ""))
                if not classes:
                    accesses.append(("memory_tool_unscoped", mode, "\0", ""))
            elif server == "hearthbot":
                accesses.append(("project_memory_tool", mode, "\0", ""))
            else:
                accesses.append(("memory_tool_other_server", mode, "\0", ""))
        if "project_file" in tool:
            accesses.append(("project_files", "read" if re.search(r"read|list|get", tool) else "wrote", "\0", ""))
        if server == "hearthbot" and tool.startswith("recent_chat"):
            # a scheduled run asking for the recent messages of the conversation it belongs to
            accesses.append(("recent_chat_tool", "read", "\0", ""))
    elif isinstance(tool_input, dict):
        if name in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
            kind_mode = "wrote"
        elif name in ("Read", "Grep", "Glob"):
            kind_mode = "read"
        elif name in ("Bash", "PowerShell"):
            kind_mode = None
        else:
            return
        # a Glob's pattern and a Grep's glob filter names, so neither says a file was opened
        grep_path = norm(str(tool_input.get("path") or ""))
        for path, mode, proof in tool_targets(name, tool_input):
            mode = mode or kind_mode or "read"
            # the harness loaded an index from this folder, so the folder is there
            known = any(path == d or path.startswith(d + "/") for d in rec.memory_dirs)
            for pattern, store, root in PATH_STORES:
                if pattern.search(path):
                    accesses.append((store, mode, root, "" if known and store == "auto_memory_files" else proof))
            if known and not AUTO_MEMORY_RE.search(path):
                accesses.append(("auto_memory_files", mode, "/memory", ""))
            opened = name not in ("Grep", "Glob") or (name == "Grep" and path == grep_path)
            store = instruction_store(path) if kind_mode and opened else None
            if store:
                accesses.append(rec.instruction_access(
                    store, mode, path, "", "edit" if name in ("Edit", "MultiEdit", "NotebookEdit") else "tool"))
        if kind_mode is None and isinstance(tool_input.get("command"), str):
            for path, mode, proof, how, through_cd in shell_instruction_accesses(shell_text(name, tool_input["command"])):
                store = instruction_store(path)
                if store:
                    accesses.append(rec.instruction_access(store, mode, path, proof, how, through_cd))
    if not accesses:
        return
    if isinstance(tool_id, str) and tool_id:
        rec.pending.setdefault(tool_id, []).extend(accesses)
        if tool_id in rec.early:
            rec.settle(tool_id, *rec.early.pop(tool_id))
        elif len(rec.pending) > 256:
            rec.settle(next(iter(rec.pending)), False, "")
    else:
        # no id to match a result to: nothing can show output, so proof owed stays owed
        for access in accesses:
            rec.count(*access[:5])


# git clone options that take the next word as their value
_CLONE_VALUE_OPTIONS = frozenset((
    "-b", "--branch", "-o", "--origin", "-c", "--config", "--depth", "--reference", "--reference-if-able",
    "--filter", "-j", "--jobs", "--template", "--separate-git-dir", "-u", "--upload-pack",
    "--shallow-since", "--shallow-exclude", "--bundle-uri", "--server-option",
))
_SHELL_SEPARATORS = frozenset(("&&", "||", ";", "|", "&", "(", ")"))


def clone_targets(command: str) -> list[str | None]:
    """The folder each ``git clone`` in a shell command clones into, as written; None when it names none."""
    lexer = shlex.shlex(command, posix=True, punctuation_chars=True)
    lexer.whitespace_split = True
    try:
        words = list(lexer)
    except ValueError:
        return []
    targets: list[str | None] = []
    for i in range(len(words) - 1):
        if words[i] != "git" or words[i + 1] != "clone":
            continue
        positional = []
        j = i + 2
        while j < len(words) and words[j] not in _SHELL_SEPARATORS:
            word = words[j]
            if word in _CLONE_VALUE_OPTIONS:
                j += 1
            elif not word.startswith("-"):
                positional.append(word)
            j += 1
        if positional:
            targets.append(positional[1] if len(positional) > 1 else None)
    return targets


def flag_clone_outside_start(rec: Record, command: object) -> None:
    """Flag a repository cloned where the session's start-up load cannot see it.

    Needs the start folder from an init event. With no start folder every clone
    is outside it; otherwise only an absolute target outside the start folder
    counts (a relative one may follow a ``cd`` this does not track).
    """
    if rec.start_cwd is None or not isinstance(command, str) or "git" not in command:
        return
    # A start folder of "/" holds every absolute path, so strip to a prefix, not to "".
    prefix = rec.start_cwd.rstrip("/") + "/"
    for target in clone_targets(command):
        if not rec.start_cwd or (target and target.startswith("/") and not (target.rstrip("/") + "/").startswith(prefix)):
            rec.flags.add("repo_clone_outside_start_folder")
            return


def scan_user_text(rec: Record, text: object) -> None:
    if rec.subagent or not isinstance(text, str) or "<" not in text:
        return  # a subagent's prompt is its parent's words: what it quotes was not handed to the subagent
    if text.lstrip().startswith(COMPACTION_SUMMARY_START):
        return  # the model's summary of the session: what it quotes was not handed over here
    for tag in set(_TEXT_STORE_RE.findall(text)):
        rec.add(_TEXT_STORE_OF[tag], "loaded")
    for needle, flag in TEXT_FLAGS:
        if needle in text:
            rec.flags.add(flag)


# Elements a system prompt carries account context in, and the store each one is.
PROMPT_BLOCKS = (
    ("user_preferences", "user_preferences_block"),
    ("user_memory", "user_memory_block"),
    ("userMemories", "chat_memory_summary_block"),
    ("userStyle", "user_style_block"),
    ("user_style", "user_style_block"),
)
_MEMORY_DIR_RE = re.compile(r"file-based memory (?:system )?at `([^`]+)`")
_AUTO_MEMORY_DIR_RE = re.compile(r"/\.claude/projects/[^/]+/memory/?$")


def flat_text(value: object) -> str:
    """The text of a system prompt, whether one string or a list of parts."""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(flat_text(part) for part in value)
    if isinstance(value, dict):
        return flat_text(value.get("text"))
    return ""


def memory_path_store(path: object) -> str:
    """The recall store a recalled memory's path belongs to."""
    path = norm(str(path or ""))
    if path.startswith("/channel_private/") or TEAM_MEMORY_RE.search(path):
        return "project_memory_recall"
    if path.startswith("/account/"):
        return "account_memory_recall"
    if AUTO_MEMORY_RE.search(path):
        return "auto_memory_recall"
    return "memory_recall_other"


def block_body(text: str, tag: str) -> str | None:
    """The body of the first ``<tag>...</tag>`` element in ``text`` that has one.

    The element is the innermost pair, so prose that names the opening tag
    before the real element is not taken for its start. None when every
    element is empty or there is none.
    """
    if "</" + tag + ">" not in text:
        return None
    pair = re.compile("<" + tag + ">((?:(?!<" + tag + ">).)*?)</" + tag + ">", re.DOTALL)
    for match in pair.finditer(text):
        if match.group(1).strip():
            return match.group(1)
    return None


def scan_system_prompt(rec: Record, text: str) -> None:
    """What a recorded system prompt carried: preferences, account memory, memory folders.

    Only a whole element with a body counts, so a prompt that merely names a
    block, or carries it empty, is not read as holding one. No text of the
    prompt is kept.
    """
    for tag, store in PROMPT_BLOCKS:
        body = block_body(text, tag)
        if body is None:
            continue
        rec.add(store, "loaded")
        if tag == "user_memory":
            rec.flags.add("account_memory_read_only" if "cannot write to it" in body else "account_memory_writable")
    for tag in set(_TEXT_STORE_RE.findall(text)):
        rec.add(_TEXT_STORE_OF[tag], "loaded")
    if "\n## Project memory\n" in text:
        rec.flags.add("prompt_project_memory_section")
    if REMOTE_CONTROL_PROJECT in text:
        rec.flags.add("prompt_remote_control_project")
    for found in _MEMORY_DIR_RE.findall(text):
        folder = norm(found)
        if TEAM_MEMORY_RE.search(folder):
            rec.flags.add("prompt_team_memory_folder")
        elif _AUTO_MEMORY_DIR_RE.search(folder):
            rec.flags.add("prompt_auto_memory_folder")
        else:
            rec.flags.add("prompt_other_memory_folder")


# ---------- Claude Code transcripts ----------

_HOME_OF_RE = re.compile(r"^(/root|/home/[^/]+|/Users/[^/]+|[A-Za-z]:/Users/[^/]+)(?:/|$)")


def home_of(path: object) -> str | None:
    """The home folder a path sits in (lower case, so Windows spellings agree); None outside any."""
    match = _HOME_OF_RE.match(norm(str(path or "")))
    return match.group(1).lower() if match else None


def elsewhere(path: object, cwd: object) -> bool:
    """True when ``path`` cannot be on the machine whose working folder is ``cwd``.

    One is a Windows path and the other a POSIX one, or both sit under a home
    folder and the homes differ.
    """
    there, here = norm(str(path or "")), norm(str(cwd or ""))
    if not there or not here:
        return False
    windows = [bool(re.match(r"^[A-Za-z]:/", text)) for text in (there, here)]
    if windows[0] != windows[1]:
        return there.startswith("/") or here.startswith("/")
    homes = home_of(there), home_of(here)
    return None not in homes and homes[0] != homes[1]


def checks_phase(rec: Record) -> bool:
    """Only a Claude Code transcript on this machine can hold another machine's records.

    A session moved here from the cloud keeps the cloud phase's records, each
    rewritten with the local working folder. What those records themselves
    name (the environment's working folder, the user-level files) still sits
    on the other machine. A cloud sandbox, in contrast, works in one home and
    keeps its user files in another as a matter of course.
    """
    return rec.source == "transcript" and rec.side != "desktop-app"


def foreign_instructions(files: list[Any], cwd: object) -> bool:
    """True when every user-level file of an ``instructions`` record sits on another machine than ``cwd``."""
    paths = [entry.get("path") for entry in files if isinstance(entry, dict) and entry.get("type") == "User"]
    return bool(paths) and all(elsewhere(path, cwd) for path in paths)


def model_visible(stdout: str, cut: bool = False) -> str:
    """The part of a hook's stdout that reaches the model.

    A JSON object is the hook's answer to the harness: only its
    ``hookSpecificOutput.additionalContext`` is added to the session, and a
    ``systemMessage`` is a warning shown to the user. Other text is added as is.
    With ``cut`` the text may end early, so an object that does not parse counts
    only when it names ``additionalContext``.
    """
    if not stdout.lstrip().startswith("{"):
        return stdout
    try:
        answer = json.loads(stdout)
    except (ValueError, RecursionError):
        return "" if cut and '"additionalContext"' not in stdout else stdout
    if not isinstance(answer, dict):
        return stdout
    specific = answer.get("hookSpecificOutput")
    context = specific.get("additionalContext") if isinstance(specific, dict) else None
    return context if isinstance(context, str) else ""


def session_start_hook(rec: Record, shown: str) -> None:
    """A SessionStart hook that ran: what it printed joins the session; one that printed nothing adds nothing."""
    if not shown.strip():
        rec.flags.add("session_start_hook_silent")
        return
    rec.add("session_start_hook_context", "loaded")
    if "CLAUDE.md" in shown:
        rec.add("session_start_hook_names_claude_md", "loaded")


def _apply_attachment(rec: Record, obj: dict[str, Any], att: dict[str, Any]) -> None:
    att_type = att.get("type")
    files = att.get("files") if att_type == "instructions" and isinstance(att.get("files"), list) else []
    if checks_phase(rec):
        snapshot = att.get("snapshot") if att_type == "environment" and isinstance(att.get("snapshot"), dict) else {}
        if snapshot.get("workingDirectory") and obj.get("cwd"):
            rec.environment_seen = True
            rec.set_phase(elsewhere(snapshot["workingDirectory"], obj["cwd"]))
        elif att_type == "instructions" and not rec.environment_seen:
            # no environment record has spoken yet: the user-level files say where this was written
            rec.set_phase(foreign_instructions(files, obj.get("cwd")))
    if rec.foreign_phase:
        return
    if isinstance(att_type, str):
        rec.attachment_types.add(safe_token(att_type))
    if att_type == "instructions":
        for entry in files:
            classify_instruction_file(rec, entry)
    elif att_type == "nested_memory":
        nested_rule = "/.claude/rules/" in norm(str(att.get("path") or ""))
        rec.add("claude_rules" if nested_rule else "nested_claude_md", "loaded")
    elif att_type == "skill_listing":
        rec.add("skills_listing", "loaded")
    elif att_type in ("hook_success", "hook_additional_context"):
        # a hook_system_message record is not here: its text is shown to the user only
        content = flat_text(att.get("content"))
        shown = model_visible(content) if att_type == "hook_success" else content
        shown += model_visible(str(att.get("stdout") or ""))
        if att.get("hookEvent") == "SessionStart":
            session_start_hook(rec, shown)
        elif att_type == "hook_additional_context" and shown.strip():
            rec.add("other_hook_context", "loaded")
    elif att_type == "prompt_snapshot":
        scan_system_prompt(rec, flat_text(att.get("systemPrompt")))
    elif att_type == "projects_instructions":
        # the project's instructions sent as a record of their own; empty when the project has none
        blocks = att.get("blocks") if isinstance(att.get("blocks"), list) else []
        if any(isinstance(block, str) and block.strip() for block in blocks):
            rec.add("project_instructions_block", "loaded")
    elif att_type == "context_sections":
        for section in att.get("sections") if isinstance(att.get("sections"), list) else []:
            text = section.get("text") if isinstance(section, dict) else None
            if not isinstance(text, str):
                continue
            if any(TEAM_MEMORY_RE.search(norm(folder)) for folder in _MEMORY_DIR_RE.findall(text)):
                rec.flags.add("prompt_team_memory_folder")
                if "<memory path=" in text:
                    # the folder's MEMORY.md index, sent with the section
                    rec.add("sandbox_team_memory", "loaded")
    elif att_type == "relevant_memories":
        for memory in att.get("memories") if isinstance(att.get("memories"), list) else []:
            if not isinstance(memory, dict):
                continue
            rec.add(memory_path_store(memory.get("path")), "loaded")
            content = memory.get("content")
            block = _TEXT_STORE_RE.match(content.lstrip()) if isinstance(content, str) else None
            if block:
                rec.add(_TEXT_STORE_OF[block.group(1)], "loaded")


def _apply_system(rec: Record, obj: dict[str, Any]) -> None:
    subtype = obj.get("subtype")
    if subtype == "compact_boundary":
        rec.flags.add("compaction")
    elif subtype == "bridge_status":
        rec.flags.add("remote_control")
    elif subtype == "init":
        if isinstance(obj.get("cwd"), str):
            if rec.start_cwd is None:
                rec.start_cwd = obj["cwd"]
            if not obj["cwd"]:
                # Claude Code loads CLAUDE.md and AGENTS.md from the working folder up; with none, nothing.
                rec.flags.add("no_start_folder")
        paths = obj.get("memory_paths")
        if isinstance(paths, dict):
            for name in ("auto", "team"):
                if isinstance(paths.get(name), str) and paths[name]:
                    rec.flags.add("init_" + name + "_memory_path")
    elif subtype == "hook_response":
        # the SDK event stream's form of a hook's output
        if obj.get("outcome") not in (None, "success") or obj.get("exit_code") not in (None, 0):
            return
        stdout = model_visible(str(obj.get("stdout") or ""))
        shown = stdout + model_visible(str(obj.get("output") or ""))
        if obj.get("hook_event") == "SessionStart":
            session_start_hook(rec, shown)
        elif obj.get("hook_event") == "UserPromptSubmit" and stdout.strip():
            rec.add("other_hook_context", "loaded")
    elif subtype == "memory_recall":
        for memory in obj.get("memories") if isinstance(obj.get("memories"), list) else []:
            if isinstance(memory, dict):
                rec.add(memory_path_store(memory.get("path")), "loaded")


def _apply_transcript_line(rec: Record, obj: object) -> None:
    if not isinstance(obj, dict):
        return
    rec.records += 1
    if rec.entrypoint is None and isinstance(obj.get("entrypoint"), str):
        rec.entrypoint = obj["entrypoint"]
    if rec.cc_version is None and isinstance(obj.get("version"), str):
        rec.cc_version = obj["version"]
    if rec.timestamp is None and isinstance(obj.get("timestamp"), str):
        rec.timestamp = obj["timestamp"]
    if obj.get("projectsSession") is True:
        rec.projects_session = True
    kind = obj.get("type")
    if rec.first_cwd is None and kind != "system" and isinstance(obj.get("cwd"), str) and obj["cwd"]:
        rec.first_cwd = obj["cwd"]
    if rec.foreign_phase and not (
        kind == "attachment" and isinstance(obj.get("attachment"), dict)
        and obj["attachment"].get("type") in ("instructions", "environment")
    ):
        # Another machine's phase of a moved session: nothing in it happened on this side.
        return
    if kind == "attachment" and isinstance(obj.get("attachment"), dict):
        _apply_attachment(rec, obj, obj["attachment"])
    elif kind == "system":
        _apply_system(rec, obj)
    elif kind == "bridge-session":
        rec.flags.add("remote_control")
    elif kind == "composer_notice":
        # the product telling the person that memory was saved, whoever saved it
        if obj.get("notice_key") in MEMORY_NOTICES:
            rec.add("memory_saved_notice", "wrote")
    elif kind == "user":
        if obj.get("isCompactSummary"):
            # The model's own account of the session so far. It quotes blocks and envelopes
            # the session was handed earlier, or only wrote about; none of it is evidence.
            rec.flags.add("compaction")
            return
        content = (obj.get("message") or {}).get("content") if isinstance(obj.get("message"), dict) else None
        # a subagent's record kept in the session's own file: its text is the session's prompt to it
        sidechain = obj.get("isSidechain") is True
        if rec.first_prompt is None and not obj.get("isMeta") and not sidechain:
            prompt = first_text(content)
            # a summary kept without its mark is told by how it opens, and is no prompt either
            if prompt.strip() and not prompt.lstrip().startswith(COMPACTION_SUMMARY_START):
                rec.first_prompt = bool(_ENVELOPE_START_RE.match(prompt))
        if isinstance(content, str):
            if not sidechain:
                scan_user_text(rec, content)
        elif isinstance(content, list):
            for block in content:
                if not isinstance(block, dict):
                    continue
                if block.get("type") == "text":
                    if not sidechain:
                        scan_user_text(rec, block.get("text"))
                elif block.get("type") == "tool_result":
                    rec.result(block.get("tool_use_id"), block.get("is_error") is True, flat_text(block.get("content")))
    elif kind == "assistant":
        content = (obj.get("message") or {}).get("content") if isinstance(obj.get("message"), dict) else None
        for block in content if isinstance(content, list) else []:
            if isinstance(block, dict) and block.get("type") == "tool_use":
                classify_tool(rec, block.get("name"), block.get("input"), block.get("id"))
                if block.get("name") == "Bash" and isinstance(block.get("input"), dict):
                    flag_clone_outside_start(rec, block["input"].get("command"))


def first_text(content: object) -> str:
    """The text a user record opens with: its string, or its first text block."""
    if isinstance(content, str):
        return content
    for block in content if isinstance(content, list) else []:
        if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
            return block["text"]
    return ""


def wanted(rec: Record, number: int, raw: bytes) -> bool:
    """Whether a transcript line is worth a JSON parse.

    The head, a needle, a waited-for tool result, and every user record until
    the session's first prompt has been read.
    """
    if number < _HEAD_LINES or any(n in raw for n in _LINE_NEEDLES):
        return True
    if rec.first_prompt is None and b'"user"' in raw:
        return True
    return any(tool_id.encode() in raw for tool_id in rec.pending)


def scan_transcript(task: tuple[str, str]) -> Record:
    path, side = task
    parts = norm(path).split("/")
    name = parts[-1]
    is_subagent = "subagents" in parts or name.startswith("agent-")
    rec = Record("transcript", path, name[: -len(".jsonl")], side)
    rec.subagent = is_subagent
    try:
        with Path(path).open("rb") as handle:
            for number, raw in enumerate(handle):
                if not wanted(rec, number, raw):
                    continue
                try:
                    _apply_transcript_line(rec, json.loads(raw))
                except (ValueError, RecursionError):
                    continue
    except OSError:
        rec.flags.add("unreadable")
    rec.settle_all()
    project = not is_subagent and side != "desktop-app" and is_project_session(rec)
    rec.surface = local_surface(side, rec.entrypoint, project, is_subagent)
    if side == "windows" and (rec.first_cwd or "").startswith("/"):
        # The desktop app's copy of a session it ran on another host (WSL or SSH): not a Windows session.
        rec.side = "remote-host"
        rec.flags.add("remote_host_copy")
    return rec


def walk_files(root: str | Path) -> Iterator[Path]:
    """Files under ``root``, folder by folder: a folder's files by name, then its subfolders by name.

    Symlinked folders are listed but not entered, as ``os.walk`` does; an
    unreadable folder is skipped.
    """
    try:
        entries = sorted(Path(root).iterdir(), key=lambda entry: entry.name)
    except OSError:
        return
    folders = [entry for entry in entries if entry.is_dir()]
    folder_set = set(folders)
    yield from (entry for entry in entries if entry not in folder_set)
    for folder in folders:
        if not folder.is_symlink():
            yield from walk_files(folder)


def find_transcripts(root: str | Path, side: str) -> list[tuple[str, str]]:
    found = []
    for path in walk_files(root):
        if not path.name.endswith(".jsonl"):
            continue
        # The desktop app's folder holds other JSONL too; Cowork's
        # transcripts are the ones under a nested .claude/projects.
        if side == "desktop-app" and "/.claude/projects/" not in norm(str(path)):
            continue
        found.append((str(path), side))
    return found


# ---------- cloud extract ----------

def load_cloud_list(path: str) -> dict[str, dict[str, Any]]:
    sessions = {}
    with Path(path).open(encoding="utf-8") as handle:
        for line in handle:
            try:
                row = json.loads(line)
            except ValueError:
                continue
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                sessions[row["id"]] = {
                    "tags": row.get("tags") if isinstance(row.get("tags"), list) else [],
                    "origin_kind": row.get("origin_kind"),
                    "environment_kind": row.get("environment_kind"),
                    "cc_version": row.get("cc_version"),
                    "created_at": row.get("created_at"),
                    "memory_mode": row.get("f.cfg.memory_mode"),
                    "chat_project": bool(row.get("f.chat_project_id")),
                }
    return sessions


def scan_cloud_events(task: tuple[str, dict[str, Any] | None]) -> list[Record]:
    """A session's compact extract: the session's record, then its subagents' if the extract has any.

    The extract marks a subagent's event with ``sc``; those go to a second
    record on surface ``subagent``, as with the API transcripts.
    """
    path, meta = task
    name = Path(path).name
    session_id = name.split(".jsonl")[0]
    main = Record("cloud-extract", path, session_id, "cloud-unknown")
    subs = Record("cloud-extract-subagents", path, session_id, "cloud-unknown")
    subs.subagent = True
    opener = gzip.open if path.endswith(".gz") else open
    try:
        with opener(path, "rt", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    event = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(event, dict):
                    continue
                rec = subs if event.get("sc") else main
                rec.records += 1
                if rec.timestamp is None and event.get("ts") is not None:
                    rec.timestamp = event["ts"]
                kind = event.get("k")
                if kind == "u":
                    scan_user_text(rec, event.get("text"))
                    if event.get("origin") == "peer":
                        rec.flags.add("peer_message")
                elif kind == "t":
                    classify_tool(rec, event.get("name"), event.get("inp"), event.get("id"))
                elif kind == "r":
                    main.has_results = subs.has_results = True
                    rec.result(event.get("id"), event.get("err") is True, str(event.get("out") or ""))
                elif kind == "h":
                    if event.get("event") == "SessionStart" and event.get("type") in (
                            None, "hook_success", "hook_additional_context"):
                        out = str(event.get("out") or "")
                        session_start_hook(rec, out if event.get("type") == "hook_additional_context"
                                           else model_visible(out, cut=True))
                elif kind == "c":
                    rec.flags.add("compaction")
    except (OSError, EOFError):
        main.flags.add("unreadable")
    main.settle_all()
    subs.settle_all()
    apply_cloud_meta(main, meta)
    return [main] + _subagent_record(subs, meta)


def _subagent_record(subs: Record, meta: dict[str, Any] | None) -> list[Record]:
    """A cloud session's subagent record, classified: same side, surface ``subagent``; nothing when it saw no record."""
    if not subs.records:
        return []
    apply_cloud_meta(subs, meta)
    subs.flags.intersection_update({"compaction", "made_in_temp_folder"})
    subs.surface = "subagent"
    return [subs]


def apply_cloud_meta(rec: Record, meta: dict[str, Any] | None) -> None:
    if meta is None:
        rec.surface = "cloud-unlisted"
        return
    rec.surface = cloud_surface(meta.get("tags"), meta.get("origin_kind"))
    rec.side = cloud_side(meta.get("environment_kind"))
    if meta.get("environment_kind") == "bridge":
        rec.flags.add("remote_control")
    if isinstance(meta.get("cc_version"), str):
        rec.cc_version = meta["cc_version"]
    if isinstance(meta.get("created_at"), str):
        rec.timestamp = meta["created_at"]
    for tag in meta.get("tags") or []:
        if tag in CLOUD_TAG_FLAGS:
            rec.flags.add(CLOUD_TAG_FLAGS[tag])
    if meta.get("memory_mode") == "MEMORY_MODE_ENABLED":
        rec.flags.add("memory_mode_enabled")
    if meta.get("chat_project"):
        rec.flags.add("linked_chat_project")


def listed_record(session_id: str, meta: dict[str, Any]) -> Record:
    """A listed cloud session with no event extract: its list entry only."""
    rec = Record("cloud-list", "", session_id, "cloud-unknown")
    rec.flags.add("no_event_extract")
    apply_cloud_meta(rec, meta)
    return rec


def find_cloud_events(root: str | Path) -> list[str]:
    return [str(path) for path in walk_files(root) if path.name.endswith((".jsonl", ".jsonl.gz"))]


# ---------- desktop app metadata ----------

def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _text_of(value: object) -> str:
    return value if isinstance(value, str) else json.dumps(value, sort_keys=True) if value else ""


def scan_cowork_meta(path: Path) -> Record | None:
    """A Cowork session's metadata file: what its system prompt carried.

    The file also holds a file-memory template and a switch for it. Neither is
    a load: the template is flagged as stored, and a prompt that really gives
    the session a memory folder says so itself (``scan_system_prompt``).
    """
    data = _read_json(path)
    if data is None:
        return None
    session_id = data.get("cliSessionId") if isinstance(data.get("cliSessionId"), str) else path.stem
    rec = Record("desktop-metadata", str(path), session_id, "desktop-app")
    rec.surface = "cowork"
    if isinstance(data.get("createdAt"), (str, int, float)):
        rec.timestamp = data["createdAt"]
    prompt = _text_of(data.get("systemPrompt"))
    scan_system_prompt(rec, prompt)
    template = _text_of(data.get("memoryGuidelinesTemplate"))
    if data.get("memoryEnabled") is True and template:
        # The app keeps the template beside the session; only the prompt shows whether a session got it.
        rec.flags.add("cowork_memory_template_stored")
    if data.get("globalMemoryBaselineHash"):
        rec.flags.add("global_memory_baseline")
    if data.get("userSelectedProjectUuids"):
        rec.flags.add("linked_chat_project")
    if data.get("sessionType") == "dispatch_child":
        rec.flags.add("dispatch_child")
    return rec


def scan_desktop_code_meta(path: Path) -> Record | None:
    """A desktop Code session's metadata file: scheduling and Remote Control.

    ``remote_control`` says the session was connected to Remote Control (it has
    a bridge session), not that anyone steered it from elsewhere; the app's own
    ``steeredByRemoteClient`` and ``remoteControlSpawn`` fields say that.
    """
    data = _read_json(path)
    if data is None:
        return None
    session_id = data.get("cliSessionId") if isinstance(data.get("cliSessionId"), str) else path.stem
    cwd = data.get("cwd") if isinstance(data.get("cwd"), str) else ""
    side = "wsl" if data.get("wslConfig") or cwd.startswith("/") else "windows"
    rec = Record("desktop-metadata", str(path), session_id, side)
    rec.surface = "desktop-code"
    if isinstance(data.get("createdAt"), (str, int, float)):
        rec.timestamp = data["createdAt"]
    if data.get("scheduledTaskId"):
        rec.flags.add("desktop_scheduled_task")
    if data.get("bridgeSessionIds") or data.get("remoteControlUserEnabled") is True:
        rec.flags.add("remote_control")
    if data.get("steeredByRemoteClient") is True:
        rec.flags.add("steered_by_remote_client")
    if data.get("remoteControlSpawn"):
        rec.flags.add("remote_control_spawn")
    if data.get("wslConfig") or data.get("sshRemoteProcessId"):
        rec.flags.add("desktop_app_remote_host")
    if data.get("adoptedFromOtherSurface"):
        rec.flags.add("adopted_from_other_surface")
    return rec


def find_desktop_meta(root: str) -> list[Record]:
    """Metadata records from the desktop app's data folder, sorted by path."""
    base = Path(root)
    recs: list[Record] = []
    cowork = base / "local-agent-mode-sessions"
    if cowork.is_dir():
        for path in sorted(cowork.rglob("local_*.json")):
            if "/.claude/" in path.as_posix():
                continue
            rec = scan_cowork_meta(path)
            if rec is not None:
                recs.append(rec)
    code = base / "claude-code-sessions"
    if code.is_dir():
        for path in sorted(code.rglob("local_*.json")):
            rec = scan_desktop_code_meta(path)
            if rec is not None:
                recs.append(rec)
    return recs


def merge_metadata(recs: list[Record], meta: list[Record]) -> list[Record]:
    """Fold each metadata record into the transcript of the same session.

    The transcript's own surface stands: the desktop app also keeps a metadata
    file for a project session it ran and for a CLI session it adopted, and
    neither is a second, desktop Code session. A metadata file whose session
    has no transcript in this run stays a record of its own, so its facts are
    not lost.
    """
    by_key = {(r.session_id, r.surface): r for r in recs if r.source == "transcript"}
    by_id: dict[str, Record] = {}
    for r in recs:
        if r.source == "transcript" and r.surface != "subagent":
            by_id.setdefault(r.session_id, r)
    extra = []
    for m in meta:
        target = by_key.get((m.session_id, m.surface)) or by_id.get(m.session_id)
        if target is None:
            extra.append(m)
            continue
        for store, modes in m.stores.items():
            target.stores[store].update(modes)
        target.flags.update(m.flags)
    return recs + extra


# ---------- claude.ai data export ----------

# Chat tools that touch memory, and the store each one reaches.
CHAT_MEMORY_TOOLS = {
    "memory_read": ("chat_memory_files", "read"),
    "memory_list": ("chat_memory_files", "read"),
    "memory_write": ("chat_memory_files", "wrote"),
    "memory_append": ("chat_memory_files", "wrote"),
    "conversation_search": ("past_chat_search", "read"),
    "recent_chats": ("past_chat_search", "read"),
    "project_knowledge_search": ("chat_project_knowledge", "read"),
}
# Injected sources and tool names that mark a conversation run with the agent
# harness (a task) rather than plain chat.
TASK_INJECTIONS = ("agent_listing", "deferred_tools_delta", "mcp_instructions_delta")
TASK_TOOLS = ("Bash", "Read", "Write", "Edit", "Agent", "Task", "TaskUpdate", "ToolSearch")


def _load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return None


def _chat_tool(rec: Record, name: str, tool_input: object, tool_id: object) -> None:
    """One chat tool call; with an id, its access waits for the result (``Record.settle``)."""
    def access(store: str, mode: str) -> None:
        if isinstance(tool_id, str) and tool_id:
            rec.pending.setdefault(tool_id, []).append((store, mode, "\0", ""))
        else:
            rec.add(store, mode)

    base = name.rsplit("__", 1)[-1] if name.startswith("mcp__") else name
    if base == "memory_user_edits":
        command = tool_input.get("command") if isinstance(tool_input, dict) else None
        access("chat_memory_edits", "read" if command == "view" else "wrote")
    elif base in CHAT_MEMORY_TOOLS:
        access(*CHAT_MEMORY_TOOLS[base])
    if name in TASK_TOOLS or name.startswith("mcp__claude-in-chrome__"):
        rec.flags.add("agent_tools")


def scan_conversation(conv: dict[str, Any]) -> Record:
    """One claude.ai conversation: injected memory blocks and memory tools."""
    session_id = conv.get("uuid") if isinstance(conv.get("uuid"), str) else ""
    rec = Record("claude-export-chat", "", session_id, "claude-ai")
    rec.timestamp = conv.get("created_at") if isinstance(conv.get("created_at"), str) else None
    for message in conv.get("chat_messages") or []:
        if not isinstance(message, dict):
            continue
        for block in message.get("content") or []:
            if not isinstance(block, dict):
                continue
            kind = block.get("type")
            if kind == "injected_prompt_block":
                source = block.get("injection_source")
                prompt = block.get("prompt") if isinstance(block.get("prompt"), str) else ""
                if "<user_memory_snapshot" in prompt:
                    rec.add("chat_memory_snapshot", "loaded")
                    for part in ("profile", "preferences", "memory_listing"):
                        if "<" + part in prompt:
                            rec.flags.add("snapshot_" + part)
                if "<memory_updates" in prompt:
                    rec.add("chat_memory_updates", "loaded")
                if source in TASK_INJECTIONS:
                    rec.flags.add("agent_harness")
                if isinstance(source, str):
                    rec.attachment_types.add(safe_token(source))
            elif kind == "tool_use" and isinstance(block.get("name"), str):
                _chat_tool(rec, block["name"], block.get("input"), block.get("id"))
            elif kind == "tool_result":
                rec.result(block.get("tool_use_id"), block.get("is_error") is True, "")
            elif kind == "voice_note":
                rec.flags.add("voice")
    rec.settle_all()
    rec.surface = "claude-ai-task" if rec.flags & {"agent_harness", "agent_tools"} else "claude-ai-chat"
    return rec


def scan_export_account(root: Path) -> Record:
    """The account's stored memory, chat projects and Projects settings, as flags."""
    rec = Record("claude-export-account", str(root), "account", "export")
    rec.surface = "claude-ai-account"
    for path in sorted((root / "memories").glob("*.json")):
        data = _load_json(path)
        if not isinstance(data, dict):
            continue
        if isinstance(data.get("conversations_memory"), str) and data["conversations_memory"].strip():
            rec.flags.add("account_memory_summary")
        if any(isinstance(v, str) and v.strip() for v in (data.get("project_memories") or {}).values()):
            rec.flags.add("chat_project_memory")
        for item in data.get("memory_files") or []:
            if isinstance(item, dict) and isinstance(item.get("path"), str):
                rec.flags.add("chat_memory_files")
                top = item["path"].strip("/").split("/")[0]
                if top in ("profile.md", "preferences.md"):
                    rec.flags.add("chat_memory_file_" + top[: -len(".md")])
    for path in sorted((root / "projects").glob("*.json")):
        data = _load_json(path)
        if not isinstance(data, dict):
            continue
        if isinstance(data.get("prompt_template"), str) and data["prompt_template"].strip():
            rec.flags.add("chat_project_instructions")
        if data.get("docs"):
            rec.flags.add("chat_project_docs")
    cloud = root / "claude_code_cloud"
    memory_files = _load_json(cloud / "channel_memory_files.json")
    if isinstance(memory_files, dict) and memory_files.get("claude_code_cloud"):
        rec.flags.add("projects_memory_files")
    channels = _load_json(cloud / "channels" / "channels.json")
    channel_rows = channels.get("claude_code_cloud") if isinstance(channels, dict) else None
    for channel in channel_rows or []:
        if isinstance(channel, dict):
            if channel.get("memory_enabled") is True:
                rec.flags.add("projects_memory_enabled")
            if channel.get("memory_sensitive_topic_filter_enabled") is True:
                rec.flags.add("projects_memory_sensitive_filter")
    for name, flag in (("routines.json", "routines"), ("agents.json", "agents")):
        data = _load_json(cloud / name)
        if isinstance(data, dict) and data.get("claude_code_cloud"):
            rec.flags.add(flag)
    return rec


def scan_export_transcripts(root: Path) -> list[Record]:
    """Projects session transcripts from the export's cloud parts: tool calls only.

    The export names every part file ``channel_session_transcripts.json``, so
    each zip is extracted into its own folder; every copy under ``root`` is read.
    Its rows do not say whether a subagent or the session itself made a call.
    """
    by_id: dict[str, Record] = {}
    for path in sorted(root.rglob("channel_session_transcripts.json")):
        data = _load_json(path)
        rows = data.get("claude_code_cloud") if isinstance(data, dict) else None
        for row in rows or []:
            if not isinstance(row, dict) or not isinstance(row.get("session_id"), str):
                continue
            rec = by_id.get(row["session_id"])
            if rec is None:
                rec = by_id[row["session_id"]] = Record("claude-export-cloud", "", row["session_id"], "cloud-unknown")
            for block in row.get("content") or []:
                if not isinstance(block, dict):
                    continue
                if block.get("type") == "tool_use":
                    tool_input = block.get("input")
                    if isinstance(tool_input, str):
                        try:
                            tool_input = json.loads(tool_input)
                        except ValueError:
                            pass
                    classify_tool(rec, block.get("name"), tool_input, block.get("id"))
                elif block.get("type") == "tool_result":
                    rec.result(block.get("tool_use_id"), block.get("is_error") is True, flat_text(block.get("content")))
                elif block.get("type") == "text" and row.get("role") == "user":
                    scan_user_text(rec, block.get("text"))
    for rec in by_id.values():
        rec.settle_all()
    return [by_id[k] for k in sorted(by_id)]


def collect_export(root: str, recs: list[Record], listed: dict[str, dict[str, Any]]) -> list[Record]:
    """Chats and the account record from the export, plus its cloud transcripts
    folded into the cloud record of the same session (or kept on their own)."""
    base = Path(root)
    out = list(recs)
    conversations = _load_json(base / "conversations.json")
    for conv in conversations if isinstance(conversations, list) else []:
        if isinstance(conv, dict):
            out.append(scan_conversation(conv))
    out.append(scan_export_account(base))
    by_id = {r.session_id: r for r in out if r.source in ("cloud-extract", "cloud-list", "cloud-transcript")}
    for rec in scan_export_transcripts(base):
        target = by_id.get(rec.session_id)
        if target is None:
            apply_cloud_meta(rec, listed.get(rec.session_id))
            if rec.surface == "cloud-unlisted":
                # Only Projects (and Duet) sessions are in this file of the export.
                rec.surface = "projects-unlisted"
            rec.flags.update({"export_transcript", "thread_kind_unknown"})
            out.append(rec)
            continue
        target.flags.add("export_transcript")
        if target.source == "cloud-list":
            # the export is all there is for this session: its calls count, with the caveat flagged
            for store, modes in rec.stores.items():
                target.stores[store].update(modes)
            target.flags.update(rec.flags | {"thread_kind_unknown"})
            target.flags.discard("no_event_extract")
        # otherwise the session's own records say what its main thread did; the export cannot tell
        # a subagent's call from the session's, so its calls are not added
    return out


# ---------- aggregation ----------

def month_of(timestamp: object, tz: tzinfo) -> str | None:
    """YYYY-MM of an ISO string or epoch number, in the reporting time zone."""
    if timestamp is None:
        return None
    try:
        if isinstance(timestamp, (int, float)):
            seconds = timestamp / 1000 if timestamp > 1e11 else timestamp
            moment = datetime.fromtimestamp(seconds, timezone.utc)
        else:
            moment = datetime.fromisoformat(str(timestamp).replace("Z", "+00:00"))
            if moment.tzinfo is None:
                moment = moment.replace(tzinfo=timezone.utc)
        return moment.astimezone(tz).strftime("%Y-%m")
    except (ValueError, OverflowError, OSError):
        return None


def version_key(version: str) -> tuple[int, ...]:
    return tuple(int(p) if p.isdigit() else 0 for p in re.split(r"[.\-+]", version)[:4])


def cell(count: int) -> int | str:
    """Small cells are suppressed; zero is a fact about the group and stays."""
    return SUPPRESSED if 0 < count < SUPPRESS_BELOW else count


def build_counts(records: list[dict[str, Any]], tz: tzinfo) -> dict[str, Any]:
    groups = {}
    for rec in records:
        key = (rec["surface"], rec["side"])
        group = groups.setdefault(key, {"sessions": 0, "months": [], "versions": [], "stores": {}, "flags": {}, "attachments": {}})
        group["sessions"] += 1
        if rec["month"]:
            group["months"].append(rec["month"])
        if rec["cc_version"] and re.match(r"^\d+(\.\d+){1,3}$", rec["cc_version"]):
            group["versions"].append(rec["cc_version"])
        for store, modes in rec["stores"].items():
            counts = group["stores"].setdefault(store, {"loaded": 0, "read": 0, "wrote": 0})
            for mode in modes:
                counts[mode] += 1
        for flag in rec["flags"]:
            group["flags"][flag] = group["flags"].get(flag, 0) + 1
        for att in rec["attachment_types"]:
            group["attachments"][att] = group["attachments"].get(att, 0) + 1
    out = []
    for (surface, side) in sorted(groups):
        group = groups[(surface, side)]
        small = 0 < group["sessions"] < SUPPRESS_BELOW
        versions = sorted(set(group["versions"]), key=version_key)
        entry = {
            "surface": surface,
            "side": side,
            "sessions": cell(group["sessions"]),
            "first_month": None if small or not group["months"] else min(group["months"]),
            "last_month": None if small or not group["months"] else max(group["months"]),
            "cc_version_min": None if small or not versions else versions[0],
            "cc_version_max": None if small or not versions else versions[-1],
            "stores": {s: {m: cell(n) for m, n in sorted(c.items())} for s, c in sorted(group["stores"].items())},
            "flags": {f: cell(n) for f, n in sorted(group["flags"].items())},
            "attachment_types": {a: cell(n) for a, n in sorted(group["attachments"].items())},
        }
        out.append(entry)
    return {
        "schema_version": COUNTS_SCHEMA_VERSION,
        "collector_version": COLLECTOR_VERSION,
        "time_zone": str(tz),
        "suppression": {"below": SUPPRESS_BELOW, "marker": SUPPRESSED},
        "modes": MODES,
        "groups": out,
    }


def _seen(value: object, where: str) -> bool:
    """A counts cell as a fact: ``"<3"`` and 1 or more are observed, 0 is not."""
    if value == SUPPRESSED:
        return True
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value > 0
    raise ValueError("counts file: " + where + " is neither a count nor '" + SUPPRESSED + "'")


def _seen_map(value: object, where: str) -> dict[str, bool]:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise ValueError("counts file: " + where + " is not an object")
    return {str(k): _seen(v, where + "." + str(k)) for k, v in value.items()}


def presence_from_counts(counts: dict[str, Any]) -> dict[str, Any]:
    """The public presence-only file, built from a counts aggregate."""
    if not isinstance(counts, dict) or not isinstance(counts.get("groups"), list):
        raise ValueError("counts file: no 'groups' list")
    groups = []
    for index, group in enumerate(counts["groups"]):
        where = "groups[" + str(index) + "]"
        if not isinstance(group, dict):
            raise ValueError("counts file: " + where + " is not an object")
        if not _seen(group.get("sessions", 0), where + ".sessions"):
            continue
        stores = {}
        raw_stores = group.get("stores") or {}
        if not isinstance(raw_stores, dict):
            raise ValueError("counts file: " + where + ".stores is not an object")
        for store, modes in sorted(raw_stores.items()):
            seen = _seen_map(modes, where + ".stores." + store)
            if any(seen.values()):
                stores[store] = {m: seen.get(m, False) for m in sorted(MODES)}
        flags = {k: True for k, v in sorted(_seen_map(group.get("flags"), where + ".flags").items()) if v}
        attachments = {
            k: True for k, v in sorted(_seen_map(group.get("attachment_types"), where + ".attachment_types").items()) if v
        }
        groups.append({
            "surface": str(group.get("surface")),
            "side": str(group.get("side")),
            "stores": stores,
            "flags": flags,
            "attachment_types": attachments,
        })
    groups.sort(key=lambda g: (g["surface"], g["side"]))
    return {
        "schema_version": SCHEMA_VERSION,
        "collector_version": COLLECTOR_VERSION,
        "time_zone": str(counts.get("time_zone")),
        "modes": MODES,
        "groups": groups,
    }


# The columns of the findings table in docs/observed-memory.md, in order.
TABLE_STORES = (
    ("user_claude_md", "User CLAUDE.md"),
    ("user_agents_md", "User AGENTS.md"),
    ("project_claude_md", "Project CLAUDE.md"),
    ("project_agents_md", "Project AGENTS.md"),
    ("auto_memory_index", "Auto memory index"),
    ("auto_memory_files", "Auto memory files"),
    ("nested_claude_md", "Nested CLAUDE.md"),
    ("session_start_hook_context", "SessionStart hook"),
    ("session_start_hook_names_claude_md", "Hook names CLAUDE.md"),
    ("skills_listing", "Skills listing"),
    ("user_preferences_block", "Instructions for Claude in prompt"),
    ("user_memory_block", "Account memory section in prompt"),
    ("session_context", "Session-context block"),
    ("project_instructions_block", "Project instructions block"),
    ("project_memory_block", "Project-memory block"),
    ("project_memory_recall", "Project memory recalled"),
    ("project_memory_tool", "Project memory tool"),
    ("memory_tool_channel_private", "Memory tool /channel_private/"),
    ("memory_tool_account", "Memory tool /account/"),
    ("project_files", "Project files"),
    ("sandbox_team_memory", "Team memory folder"),
    ("chat_memory_snapshot", "Chat memory snapshot"),
    ("chat_memory_files", "Chat memory files"),
    ("past_chat_search", "Past-chat search"),
    ("chat_project_knowledge", "Chat project knowledge"),
    ("recent_chat_tool", "Recent-chat tool"),
)
TABLE_MODES = (("loaded", "L"), ("read", "R"), ("wrote", "W"))
NOT_OBSERVED = "\u00b7"


def markdown_table(public: dict[str, Any]) -> str:
    """The surface-by-store table of the findings page, from the public file.

    Presence only: a cell lists the modes observed (L loaded, R read,
    W wrote), or a middle dot when none was. No count of any kind.
    """
    rows = [
        "| Surface | Side | " + " | ".join(label for _, label in TABLE_STORES) + " |",
        "|" + "---|" * (len(TABLE_STORES) + 2),
    ]
    for group in public["groups"]:
        cells = []
        for store, _ in TABLE_STORES:
            modes = group["stores"].get(store) or {}
            cells.append(" ".join(letter for mode, letter in TABLE_MODES if modes.get(mode) is True) or NOT_OBSERVED)
        rows.append(f"| {group['surface']} | {group['side']} | " + " | ".join(cells) + " |")
    return "\n".join(rows)


def update_doc(path: Path, table: str) -> None:
    """Replace the text between the observed-table markers with ``table``."""
    text = path.read_text(encoding="utf-8")
    start, end = text.find(TABLE_START), text.find(TABLE_END)
    if start < 0 or end < start:
        raise SystemExit("observe_memory: " + path.name + " has no observed-table markers")
    head = text[: start + len(TABLE_START)]
    path.write_text(head + "\n" + table + "\n" + text[end:], encoding="utf-8")


# ---------- command line ----------

def parse_roots(values: list[str]) -> list[tuple[str, str]]:
    roots = []
    for value in values:
        side, sep, path = value.partition("=")
        if not sep or side not in SIDES or not path:
            raise SystemExit(
                "observe_memory: --transcripts takes SIDE=PATH with SIDE one of "
                + ", ".join(SIDES) + "; got '" + value + "'")
        if not Path(path).is_dir():
            raise SystemExit("observe_memory: transcript root for '" + side + "' is not a directory")
        roots.append((side, path))
    return roots


def repo_root() -> str:
    return str(Path(__file__).absolute().parent.parent)


def default_private_path() -> str:
    state = os.environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return str(Path(state) / "claude-memory-map" / "observed-memory-private.jsonl")


def default_private_counts_path() -> str:
    return str(Path(default_private_path()).parent / "observed-memory-counts-private.json")


def inside_repo(path: str) -> bool:
    """True when ``path`` resolves (symlinks followed) to the repository or below."""
    root = Path(repo_root()).resolve()
    target = Path(path).resolve()
    return target == root or root in target.parents


def write_json(path: str, data: dict[str, Any]) -> None:
    out = Path(path)
    out.absolute().parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=1, sort_keys=True)
        handle.write("\n")


def load_time_zone(name: str) -> tzinfo:
    if name.upper() == "UTC":
        return timezone.utc
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo(name)
    except (ImportError, KeyError, ValueError, OSError):
        raise SystemExit("observe_memory: time zone '" + name + "' is not available on this machine") from None


LAYOUT_PREFIX = b'{"type": "fetch_layout"'
SECTION_PREFIX = b'{"source": "'
MAIN_SECTION = "teleport-events"
SUBAGENT_SECTION = "teleport-events-subagents"
# The marker of the fetcher's first layout: a file that held the event stream only.
LEGACY_EVENTS_SECTION = "events-fallback"


def scan_cloud_transcript(task: tuple[str, dict[str, Any] | None]) -> list[Record]:
    """A cloud session's saved streams: the session's record, then its subagents' if it had any.

    A record is the main thread's unless its section is the subagents' or it
    says so itself (``isSidechain`` in a transcript, a ``parent_tool_use_id``
    in the event stream), so the same rule reads the current layout and the
    files saved before it. An empty file is a session the API did not serve:
    it is reported as listed only.
    """
    path, meta = task
    session_id = Path(path).stem
    main = Record("cloud-transcript", path, session_id, "cloud-unknown")
    subs = Record("cloud-subagents", path, session_id, "cloud-unknown")
    subs.subagent = True
    sections: set[str] = set()
    section = ""
    layout = 0
    in_section = 0
    try:
        with Path(path).open("rb") as handle:
            for number, raw in enumerate(handle):
                if number == 0 and raw.startswith(LAYOUT_PREFIX):
                    layout = 2
                    continue
                if raw.startswith(SECTION_PREFIX) and b'"fetch_source"' in raw[:160]:
                    try:
                        section = str(json.loads(raw).get("source"))
                    except ValueError:
                        section = ""
                    sections.add(section)
                    in_section = 0
                    continue
                in_section += 1
                if not (wanted(main, in_section - 1, raw) or wanted(subs, _HEAD_LINES, raw)):
                    continue
                try:
                    obj = json.loads(raw)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(obj, dict):
                    continue
                side_thread = (section == SUBAGENT_SECTION or obj.get("isSidechain") is True
                               or obj.get("parent_tool_use_id") is not None)
                _apply_transcript_line(subs if side_thread else main, obj)
    except OSError:
        main.flags.add("unreadable")
    main.settle_all()
    subs.settle_all()
    if not main.records and not subs.records and "unreadable" not in main.flags:
        rec = Record("cloud-list", "", session_id, "cloud-unknown")
        rec.flags.add("transcript_unserved")
        apply_cloud_meta(rec, meta)
        return [rec]
    if (layout == 2 and MAIN_SECTION not in sections) or (layout == 0 and (LEGACY_EVENTS_SECTION in sections or not main.records)):
        main.flags.add("no_main_transcript")
    if "memory_saved_notice" in main.stores and not any(
            "wrote" in modes for store, modes in main.stores.items() if store.startswith(("memory_tool_", "project_memory_tool"))):
        # memory was saved in a session whose own tool calls wrote none: the save came from outside its turns
        main.flags.add("memory_saved_without_session_write")
    main.has_thread = "no_main_transcript" not in main.flags
    subs.has_thread = SUBAGENT_SECTION in sections or (layout == 0 and main.has_thread)
    apply_cloud_meta(main, meta)
    return [main] + _subagent_record(subs, meta)


def merge_same_session(recs: list[Record]) -> list[Record]:
    """Fold a compact-extract record into the cloud transcript record of the same session and thread kind.

    An extract with no result lines cannot show that a call failed, so where the
    transcript holds that thread, only what the extract saw loaded is added.
    """
    pair = {"cloud-extract": "cloud-transcript", "cloud-extract-subagents": "cloud-subagents"}
    transcripts = {(r.session_id, r.source): r for r in recs if r.source in pair.values()}
    out = []
    for rec in recs:
        target = transcripts.get((rec.session_id, pair.get(rec.source, "")))
        if target is None:
            out.append(rec)
            continue
        unsettled = target.has_thread and not rec.has_results
        for store, modes in rec.stores.items():
            kept = modes & {"loaded"} if unsettled else modes
            if kept:
                target.stores[store].update(kept)
        target.flags.update(rec.flags - {"path_probe_unverified"} if unsettled else rec.flags)
    return out


def drop_local_noise(recs: list[Record]) -> list[Record]:
    """Local transcripts worth a record: not an empty file, not a second copy of a remote-host session."""
    here = {(r.session_id, r.surface) for r in recs if r.side != "remote-host"}
    return [
        r for r in recs
        if (r.records or "unreadable" in r.flags) and not (r.side == "remote-host" and (r.session_id, r.surface) in here)
    ]


def collect(
    roots: list[tuple[str, str]], cloud_events: str | None, cloud_list: str | None, tz: tzinfo, jobs: int = 1,
    desktop_app: str | None = None, claude_export: str | None = None, cloud_transcripts: str | None = None,
) -> list[dict[str, Any]]:
    """Per-session dicts, sorted by source, path and session id."""
    transcript_tasks = []
    for side, path in roots:
        transcript_tasks.extend(find_transcripts(path, side))
    listed = load_cloud_list(cloud_list) if cloud_list else {}
    cloud_tasks = []
    seen = set()
    for path in find_cloud_events(cloud_events) if cloud_events else []:
        session_id = Path(path).name.split(".jsonl")[0]
        seen.add(session_id)
        cloud_tasks.append((path, listed.get(session_id)))
    api_tasks = []
    for path in sorted(Path(cloud_transcripts).glob("*.jsonl")) if cloud_transcripts else []:
        seen.add(path.stem)
        api_tasks.append((str(path), listed.get(path.stem)))
    if jobs > 1:
        with Pool(jobs) as pool:
            recs = drop_local_noise(pool.map(scan_transcript, transcript_tasks, chunksize=16))
            cloud = pool.map(scan_cloud_events, cloud_tasks, chunksize=16)
            cloud += pool.map(scan_cloud_transcript, api_tasks, chunksize=16)
    else:
        recs = drop_local_noise([scan_transcript(t) for t in transcript_tasks])
        cloud = [scan_cloud_events(t) for t in cloud_tasks]
        cloud += [scan_cloud_transcript(t) for t in api_tasks]
    recs += [rec for found in cloud for rec in found]
    recs = merge_same_session(recs)
    recs += [listed_record(session_id, meta) for session_id, meta in sorted(listed.items()) if session_id not in seen]
    if desktop_app:
        recs = merge_metadata(recs, find_desktop_meta(desktop_app))
    if claude_export:
        recs = collect_export(claude_export, recs, listed)
    return sorted((r.as_dict(tz) for r in recs), key=lambda r: (r["source"], r["path"], r["session_id"]))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--transcripts", action="append", default=[], metavar="SIDE=PATH",
                        help="a Claude Code transcript root; repeatable. Also read from $" + ENV_TRANSCRIPTS + " (os.pathsep-separated)")
    parser.add_argument("--cloud-events", default=os.environ.get(ENV_CLOUD_EVENTS),
                        help="folder of the compact cloud extract (or $" + ENV_CLOUD_EVENTS + ")")
    parser.add_argument("--cloud-session-list", default=os.environ.get(ENV_CLOUD_LIST),
                        help="session list JSONL for the cloud extract (or $" + ENV_CLOUD_LIST + ")")
    parser.add_argument("--desktop-app-data", default=os.environ.get(ENV_DESKTOP_APP),
                        help="the Claude desktop app's data folder, holding local-agent-mode-sessions and "
                             "claude-code-sessions (or $" + ENV_DESKTOP_APP + ")")
    parser.add_argument("--cloud-transcripts", default=os.environ.get(ENV_CLOUD_TRANSCRIPTS),
                        help="folder of cloud session transcripts from fetch_cloud_sessions.py (or $"
                             + ENV_CLOUD_TRANSCRIPTS + ")")
    parser.add_argument("--update-doc", metavar="MARKDOWN", default=None,
                        help="rewrite the findings table between the observed-table markers in this file")
    parser.add_argument("--claude-export", default=os.environ.get(ENV_CLAUDE_EXPORT),
                        help="an extracted claude.ai data export folder (or $" + ENV_CLAUDE_EXPORT + ")")
    parser.add_argument("--public-out", default=str(Path(repo_root()) / "data" / "observed-memory.json"),
                        help="the presence-only public file (no counts)")
    parser.add_argument("--private-out", default=default_private_path(),
                        help="per-session report with ids and paths; must be outside the repository")
    parser.add_argument("--private-counts-out", default=default_private_counts_path(),
                        help="counts aggregate; must be outside the repository")
    parser.add_argument("--presence-from", metavar="COUNTS_JSON", default=None,
                        help="write --public-out from a counts aggregate and read no transcripts")
    parser.add_argument("--table-from", metavar="PUBLIC_JSON", default=None,
                        help="print the findings table of a public presence file and stop")
    parser.add_argument("--tz", default="America/New_York")
    parser.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    args = parser.parse_args(argv)

    if args.table_from:
        try:
            public = json.loads(Path(args.table_from).read_text(encoding="utf-8"))
        except (OSError, ValueError) as err:
            raise SystemExit("observe_memory: cannot read --table-from: " + str(err)) from None
        if args.update_doc:
            update_doc(Path(args.update_doc), markdown_table(public))
        else:
            print(markdown_table(public))
        return 0

    if args.presence_from:
        try:
            with Path(args.presence_from).open(encoding="utf-8") as handle:
                counts = json.load(handle)
            public = presence_from_counts(counts)
        except (OSError, ValueError) as err:
            raise SystemExit("observe_memory: cannot read --presence-from: " + str(err)) from None
        write_json(args.public_out, public)
        print("observe_memory: " + str(len(public["groups"])) + " groups, presence only")
        return 0

    values = list(args.transcripts)
    if not values and os.environ.get(ENV_TRANSCRIPTS):
        values = [v for v in os.environ[ENV_TRANSCRIPTS].split(os.pathsep) if v]
    roots = parse_roots(values)
    if not (roots or args.cloud_events or args.cloud_session_list or args.desktop_app_data or args.claude_export
            or args.cloud_transcripts):
        raise SystemExit(
            "observe_memory: no input. Give --transcripts SIDE=PATH (or $" + ENV_TRANSCRIPTS
            + "), --cloud-events DIR (or $" + ENV_CLOUD_EVENTS + "), --cloud-session-list FILE (or $"
            + ENV_CLOUD_LIST + "), --desktop-app-data DIR (or $" + ENV_DESKTOP_APP + ") and/or --claude-export DIR (or $"
            + ENV_CLAUDE_EXPORT + ") and/or --cloud-transcripts DIR (or $" + ENV_CLOUD_TRANSCRIPTS + ").")
    if args.cloud_transcripts and not Path(args.cloud_transcripts).is_dir():
        raise SystemExit("observe_memory: --cloud-transcripts is not a directory")
    if args.claude_export and not (Path(args.claude_export) / "conversations.json").is_file():
        raise SystemExit("observe_memory: --claude-export must be an extracted export folder holding conversations.json")
    if args.desktop_app_data and not Path(args.desktop_app_data).is_dir():
        raise SystemExit("observe_memory: --desktop-app-data is not a directory")
    if args.cloud_events and not Path(args.cloud_events).is_dir():
        raise SystemExit("observe_memory: --cloud-events is not a directory")
    if args.cloud_session_list and not Path(args.cloud_session_list).is_file():
        raise SystemExit("observe_memory: --cloud-session-list is not a file")
    private = str(Path(args.private_out).absolute())
    if inside_repo(private):
        raise SystemExit("observe_memory: the private report holds session ids and paths; --private-out must be outside the repository")
    counts_out = str(Path(args.private_counts_out).absolute())
    if inside_repo(counts_out):
        raise SystemExit("observe_memory: the counts are private; --private-counts-out must be outside the repository")

    tz = load_time_zone(args.tz)
    records = collect(roots, args.cloud_events, args.cloud_session_list, tz, args.jobs, args.desktop_app_data,
                      args.claude_export, args.cloud_transcripts)

    Path(private).parent.mkdir(parents=True, exist_ok=True)
    with Path(private).open("w", encoding="utf-8") as handle:
        handle.writelines(json.dumps(rec, sort_keys=True) + "\n" for rec in records)
    counts = build_counts(records, tz)
    write_json(counts_out, counts)
    public = presence_from_counts(counts)
    write_json(args.public_out, public)
    if args.update_doc:
        update_doc(Path(args.update_doc), markdown_table(public))
    print("observe_memory: " + str(len(records)) + " sessions in " + str(len(public["groups"])) + " groups")
    return 0


if __name__ == "__main__":
    sys.exit(main())
