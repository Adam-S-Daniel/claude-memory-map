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
  ``h`` hook, ``c`` compaction) plus the account's session list
  (``--cloud-session-list``, one JSON object per line with ``id``,
  ``origin_kind``, ``environment_kind``, ``tags``, ``cc_version``,
  ``created_at``, and the optional ``f.cfg.memory_mode`` and
  ``f.chat_project_id``). A listed session with no extract still counts: its
  tags say which memory features the product switched on for it.
* Cloud session transcripts (``--cloud-transcripts``): ``<dir>/<session id>.jsonl``
  in the Claude Code transcript shape, as ``fetch_cloud_sessions.py`` writes
  them from the sessions API. They are scanned like a local transcript and
  classified by the session list; where the compact extract has the same
  session, the two are merged. A transcript fetched from the fallback
  endpoint (it starts with an ``events-fallback`` marker) is flagged
  ``events_fallback``: it has no attachment or hook records, so a load seen
  only through those is not visible in it.
* The Claude desktop app's own data folder (``--desktop-app-data``): the
  per-session metadata files of Cowork (``local-agent-mode-sessions``) and of
  desktop Code sessions (``claude-code-sessions``). Cowork's file holds the
  system prompt the session ran with, which is the one place on the machine
  that shows what the system prompt carried (user preferences, memory rules).

* An extracted claude.ai data export (``--claude-export``): the folder that
  holds ``conversations.json``, ``memories/``, ``projects/`` and
  ``claude_code_cloud/``. Each chat becomes a session on side ``claude-ai``
  (``claude-ai-chat``, or ``claude-ai-task`` when it ran with the agent
  harness), seen through the blocks injected into it and its tool calls. The
  account's stored memory, projects and Projects settings become one
  ``claude-ai-account`` group of flags. The cloud parts' Projects session
  transcripts add tool calls to the cloud sessions of the same id.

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

Surface rules are vendored from Adam-S-Daniel/ai-usage-dashboard
``collector/Timeline.psm1`` (``Get-SessionSurface`` for local transcripts,
``Get-CloudKind`` for the cloud session list); see ``local_surface`` and
``cloud_surface`` below.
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
from typing import Any, Iterator

COLLECTOR_VERSION = "0.5.0"
SCHEMA_VERSION = 2
COUNTS_SCHEMA_VERSION = 1
SUPPRESS_BELOW = 3
SUPPRESSED = "<3"
SIDES = ("wsl", "windows", "linux", "macos", "desktop-app")
MODES = {
    "loaded": "the harness injected it (an instructions attachment, a hook, a wrapped block)",
    "read": "a tool call in the session read it",
    "wrote": "a tool call in the session wrote it",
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

# Text the harness wraps injected context in. Matched only in user-role text
# blocks, never in tool results or assistant output.
TEXT_STORES = (
    ("<user_memory", "user_memory_block"),
    ("<userMemories", "user_memory_block"),
    ("<userPreferences", "user_preferences_block"),
    ("<user_preferences", "user_preferences_block"),
    ("<project-instructions", "project_instructions_block"),
    ("<project_instructions", "project_instructions_block"),
    ("<coordinator-context", "project_instructions_block"),
    ("<project-memory", "project_memory_block"),
    ("<other-project-memory", "other_project_memory_block"),
    ("<session-context", "session_context"),
    ("<untrusted-uploads", "project_uploads_block"),
)
TEXT_FLAGS = (
    ("<wake ", "project_wake_envelope"),
    ("<relay ", "coordinator_relay"),
    ("<cross-session-message", "cross_session_message"),
    ("<routine-fire-payload", "routine_fire_payload"),
    ("<system-note", "system_note"),
)
MEMORY_FOLDER_CLASSES = ("channel_private", "channel_public", "account")
AUTO_MEMORY_RE = r"\.claude/projects/[^/\"'\s]+/memory/"
PROJECT_FILES_RE = r"/mnt/project-files"
TEAM_MEMORY_RE = r"/memory/team/"
INSTRUCTION_NAMES = ("CLAUDE.md", "AGENTS.md", "CLAUDE.local.md")

# Lines of a Claude Code transcript worth a JSON parse. Everything else is
# skipped unparsed, which is what lets the scan cope with many gigabytes.
_LINE_NEEDLES = tuple(
    n.encode()
    for n in (
        '"attachment"', "compact", "bridge", "mcp__", "memory", "CLAUDE", "AGENTS.md",
        "/mnt/project-files", ".claude/rules", '"init"', "git clone",
    )
) + tuple(t.encode() for t, _ in TEXT_STORES + TEXT_FLAGS)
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
        # cwd of the first SDK init event (events-fallback transcripts); None when there is none
        self.start_cwd = None

    def add(self, store: str, mode: str) -> None:
        self.stores[store].add(mode)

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
    elif kind == "Local" or base == "CLAUDE.local.md":
        rec.add("claude_local_md", "loaded")
    elif kind == "User":
        rec.add("user_claude_md", "loaded")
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


def bash_mode(command: str, needle_re: str) -> str:
    """`wrote` when the command redirects, tees, copies or moves INTO the path."""
    target = r"[\"']?[^\s|;&\"']*" + needle_re
    if re.search(r"(>>?|\btee\b(\s+-a)?)\s*" + target, command):
        return "wrote"
    if re.search(r"\b(cp|mv|rsync|install)\b[^|;&]*\s" + target + r"[^\s|;&]*\s*($|[|;&])", command):
        return "wrote"
    return "read"


def classify_tool(rec: Record, name: object, tool_input: object) -> None:
    """One tool call: which store it names and whether it reads or writes."""
    if not isinstance(name, str):
        return
    serialized = norm(tool_input if isinstance(tool_input, str) else json.dumps(tool_input, sort_keys=True))
    if name.startswith("mcp__"):
        parts = name.split("__")
        server = parts[1] if len(parts) > 1 else ""
        tool = "__".join(parts[2:]).lower()
        if "memory" in server.lower() or "memory" in tool:
            mode = "read" if re.search(r"read|list|view|search|get", tool) else "wrote"
            if server == "memory":
                classes = [c for c in MEMORY_FOLDER_CLASSES if "/" + c + "/" in serialized]
                for folder in classes:
                    rec.add("memory_tool_" + folder, mode)
                if not classes:
                    rec.add("memory_tool_unscoped", mode)
            elif server == "hearthbot":
                rec.add("project_memory_tool", mode)
            else:
                rec.add("memory_tool_other_server", mode)
        if "project_file" in tool:
            rec.add("project_files", "read" if re.search(r"read|list|get", tool) else "wrote")
        return
    if name in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        mode = "wrote"
    elif name in ("Read", "Grep", "Glob"):
        mode = "read"
    elif name == "Bash":
        mode = None
    else:
        return
    for needle_re, store in (
        (AUTO_MEMORY_RE, "auto_memory_files"),
        (PROJECT_FILES_RE, "project_files"),
        (TEAM_MEMORY_RE, "sandbox_team_memory"),
    ):
        if re.search(needle_re, serialized):
            rec.add(store, mode or bash_mode(serialized, needle_re))
    if mode is None or not isinstance(tool_input, dict):
        return
    path = norm(str(tool_input.get("file_path") or tool_input.get("path") or tool_input.get("_s") or ""))
    base = path.rstrip('"} ').rsplit("/", 1)[-1]
    if "/.claude/rules/" in path:
        rec.add("claude_rules", mode)
    elif base in INSTRUCTION_NAMES:
        if base == "CLAUDE.local.md":
            rec.add("claude_local_md", mode)
        elif path.endswith("/.claude/" + base):
            rec.add("user_claude_md", mode)
        else:
            rec.add("project_agents_md" if base == "AGENTS.md" else "project_claude_md", mode)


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
    if not isinstance(text, str) or "<" not in text:
        return
    for needle, store in TEXT_STORES:
        if needle in text:
            rec.add(store, "loaded")
    for needle, flag in TEXT_FLAGS:
        if needle in text:
            rec.flags.add(flag)


# ---------- Claude Code transcripts ----------

def _apply_transcript_line(rec: Record, obj: object) -> None:
    if not isinstance(obj, dict):
        return
    if rec.entrypoint is None and isinstance(obj.get("entrypoint"), str):
        rec.entrypoint = obj["entrypoint"]
    if rec.cc_version is None and isinstance(obj.get("version"), str):
        rec.cc_version = obj["version"]
    if rec.timestamp is None and isinstance(obj.get("timestamp"), str):
        rec.timestamp = obj["timestamp"]
    if obj.get("projectsSession") is True:
        rec.projects_session = True
    kind = obj.get("type")
    if kind == "attachment" and isinstance(obj.get("attachment"), dict):
        att = obj["attachment"]
        att_type = att.get("type")
        if isinstance(att_type, str):
            rec.attachment_types.add(safe_token(att_type))
        if att_type == "instructions":
            for entry in att.get("files") or []:
                classify_instruction_file(rec, entry)
        elif att_type == "nested_memory":
            rec.add("nested_claude_md", "loaded")
        elif att_type == "skill_listing":
            rec.add("skills_listing", "loaded")
        elif att_type in ("hook_success", "hook_additional_context", "hook_system_message"):
            if att.get("hookEvent") == "SessionStart":
                rec.add("session_start_hook_context", "loaded")
                shown = str(att.get("content") or "") + str(att.get("stdout") or "")
                if "CLAUDE.md" in shown:
                    rec.add("session_start_hook_names_claude_md", "loaded")
            elif att_type == "hook_additional_context":
                rec.add("other_hook_context", "loaded")
    elif kind == "system":
        if obj.get("subtype") == "compact_boundary":
            rec.flags.add("compaction")
        elif obj.get("subtype") == "bridge_status":
            rec.flags.add("remote_control")
        elif obj.get("subtype") == "init" and isinstance(obj.get("cwd"), str):
            if rec.start_cwd is None:
                rec.start_cwd = obj["cwd"]
            if not obj["cwd"]:
                # Claude Code loads CLAUDE.md and AGENTS.md from the working folder up; with none, nothing.
                rec.flags.add("no_start_folder")
    elif kind == "bridge-session":
        rec.flags.add("remote_control")
    elif kind == "fetch_source" and obj.get("source") == "events-fallback":
        # fetch_cloud_sessions.py's marker: this endpoint has no attachment or hook records.
        rec.flags.add("events_fallback")
    elif kind == "user":
        if obj.get("isCompactSummary"):
            rec.flags.add("compaction")
        content = (obj.get("message") or {}).get("content") if isinstance(obj.get("message"), dict) else None
        if isinstance(content, str):
            scan_user_text(rec, content)
        elif isinstance(content, list):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "text":
                    scan_user_text(rec, block.get("text"))
    elif kind == "assistant":
        content = (obj.get("message") or {}).get("content") if isinstance(obj.get("message"), dict) else None
        for block in content if isinstance(content, list) else []:
            if isinstance(block, dict) and block.get("type") == "tool_use":
                classify_tool(rec, block.get("name"), block.get("input"))
                if block.get("name") == "Bash" and isinstance(block.get("input"), dict):
                    flag_clone_outside_start(rec, block["input"].get("command"))


def scan_transcript(task: tuple[str, str]) -> Record:
    path, side = task
    parts = norm(path).split("/")
    name = parts[-1]
    is_subagent = "subagents" in parts or name.startswith("agent-")
    rec = Record("transcript", path, name[: -len(".jsonl")], side)
    try:
        with Path(path).open("rb") as handle:
            for number, raw in enumerate(handle):
                if number >= _HEAD_LINES and not any(n in raw for n in _LINE_NEEDLES):
                    continue
                try:
                    _apply_transcript_line(rec, json.loads(raw))
                except (ValueError, RecursionError):
                    continue
    except OSError:
        rec.flags.add("unreadable")
    rec.surface = local_surface(side, rec.entrypoint, rec.projects_session, is_subagent)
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


def scan_cloud_events(task: tuple[str, dict[str, Any] | None]) -> Record:
    path, meta = task
    name = Path(path).name
    session_id = name.split(".jsonl")[0]
    rec = Record("cloud-extract", path, session_id, "cloud-unknown")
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
                if rec.timestamp is None and event.get("ts") is not None:
                    rec.timestamp = event["ts"]
                kind = event.get("k")
                if kind == "u":
                    scan_user_text(rec, event.get("text"))
                    if event.get("origin") == "peer":
                        rec.flags.add("peer_message")
                elif kind == "t":
                    classify_tool(rec, event.get("name"), event.get("inp"))
                elif kind == "h":
                    if event.get("event") == "SessionStart":
                        rec.add("session_start_hook_context", "loaded")
                        if "CLAUDE.md" in str(event.get("out") or ""):
                            rec.add("session_start_hook_names_claude_md", "loaded")
                elif kind == "c":
                    rec.flags.add("compaction")
    except (OSError, EOFError):
        rec.flags.add("unreadable")
    apply_cloud_meta(rec, meta)
    return rec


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

_PREFS_RE = re.compile(r"<user_preferences>(.*?)</user_preferences>", re.S)


def _read_json(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeDecodeError):
        return None
    return data if isinstance(data, dict) else None


def _text_of(value: object) -> str:
    return value if isinstance(value, str) else json.dumps(value, sort_keys=True) if value else ""


def scan_cowork_meta(path: Path) -> Record | None:
    """A Cowork session's metadata file: what its system prompt carried."""
    data = _read_json(path)
    if data is None:
        return None
    session_id = data.get("cliSessionId") if isinstance(data.get("cliSessionId"), str) else path.stem
    rec = Record("desktop-metadata", str(path), session_id, "desktop-app")
    rec.surface = "cowork"
    if isinstance(data.get("createdAt"), (str, int, float)):
        rec.timestamp = data["createdAt"]
    prompt = _text_of(data.get("systemPrompt"))
    prefs = _PREFS_RE.search(prompt)
    if prefs and prefs.group(1).strip():
        rec.add("user_preferences_block", "loaded")
    if "<userMemories" in prompt or "<user_memory" in prompt:
        rec.add("user_memory_block", "loaded")
    if "<userStyle" in prompt or "<user_style" in prompt:
        rec.add("user_style_block", "loaded")
    template = _text_of(data.get("memoryGuidelinesTemplate"))
    if data.get("memoryEnabled") is True and template:
        rec.add("cowork_memory_rules", "loaded")
    if data.get("globalMemoryBaselineHash"):
        rec.flags.add("global_memory_baseline")
    if data.get("userSelectedProjectUuids"):
        rec.flags.add("linked_chat_project")
    if data.get("sessionType") == "dispatch_child":
        rec.flags.add("dispatch_child")
    return rec


def scan_desktop_code_meta(path: Path) -> Record | None:
    """A desktop Code session's metadata file: scheduling and Remote Control."""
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

    A metadata file whose session has no transcript in this run stays a
    record of its own, so its facts are not lost.
    """
    by_key = {(r.session_id, r.surface): r for r in recs if r.source == "transcript"}
    extra = []
    for m in meta:
        target = by_key.get((m.session_id, m.surface))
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


def _chat_tool(rec: Record, name: str, tool_input: object) -> None:
    base = name.rsplit("__", 1)[-1] if name.startswith("mcp__") else name
    if base == "memory_user_edits":
        command = tool_input.get("command") if isinstance(tool_input, dict) else None
        rec.add("chat_memory_edits", "read" if command == "view" else "wrote")
    elif base in CHAT_MEMORY_TOOLS:
        store, mode = CHAT_MEMORY_TOOLS[base]
        rec.add(store, mode)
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
                _chat_tool(rec, block["name"], block.get("input"))
            elif kind == "voice_note":
                rec.flags.add("voice")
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
                    classify_tool(rec, block.get("name"), tool_input)
                elif block.get("type") == "text" and row.get("role") == "user":
                    scan_user_text(rec, block.get("text"))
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
            rec.flags.add("export_transcript")
            out.append(rec)
            continue
        for store, modes in rec.stores.items():
            target.stores[store].update(modes)
        target.flags.update(rec.flags | {"export_transcript"})
        target.flags.discard("no_event_extract")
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
    ("project_claude_md", "Project CLAUDE.md"),
    ("project_agents_md", "Project AGENTS.md"),
    ("auto_memory_index", "Auto memory index"),
    ("auto_memory_files", "Auto memory files"),
    ("nested_claude_md", "Nested CLAUDE.md"),
    ("session_start_hook_context", "SessionStart hook"),
    ("session_start_hook_names_claude_md", "Hook names CLAUDE.md"),
    ("skills_listing", "Skills listing"),
    ("session_context", "Session-context block"),
    ("project_instructions_block", "Project instructions block"),
    ("project_memory_block", "Project-memory block"),
    ("project_memory_tool", "Project memory tool"),
    ("memory_tool_channel_private", "Memory tool /channel_private/"),
    ("memory_tool_account", "Memory tool /account/"),
    ("project_files", "Project files"),
    ("sandbox_team_memory", "Team memory folder"),
    ("chat_memory_snapshot", "Chat memory snapshot"),
    ("chat_memory_files", "Chat memory files"),
    ("past_chat_search", "Past-chat search"),
    ("chat_project_knowledge", "Chat project knowledge"),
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


def scan_cloud_transcript(task: tuple[str, dict[str, Any] | None]) -> Record:
    """A cloud session's transcript from the sessions API, classified by the list."""
    path, meta = task
    rec = scan_transcript((path, "cloud-unknown"))
    rec.source = "cloud-transcript"
    apply_cloud_meta(rec, meta)
    return rec


def merge_same_session(recs: list[Record]) -> list[Record]:
    """Fold a compact-extract record into the cloud transcript of the same session."""
    transcripts = {r.session_id: r for r in recs if r.source == "cloud-transcript"}
    out = []
    for rec in recs:
        target = transcripts.get(rec.session_id) if rec.source == "cloud-extract" else None
        if target is None:
            out.append(rec)
            continue
        for store, modes in rec.stores.items():
            target.stores[store].update(modes)
        target.flags.update(rec.flags)
    return out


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
            recs = pool.map(scan_transcript, transcript_tasks, chunksize=16)
            recs += pool.map(scan_cloud_events, cloud_tasks, chunksize=16)
            recs += pool.map(scan_cloud_transcript, api_tasks, chunksize=16)
    else:
        recs = [scan_transcript(t) for t in transcript_tasks] + [scan_cloud_events(t) for t in cloud_tasks]
        recs += [scan_cloud_transcript(t) for t in api_tasks]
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
        for rec in records:
            handle.write(json.dumps(rec, sort_keys=True) + "\n")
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
