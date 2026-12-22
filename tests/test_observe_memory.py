"""Unit tests for scripts/observe_memory.py.

Every fixture is synthetic and written to a temporary folder by the test
itself; names use example.com only. Run with:

    python3 -m unittest discover -s tests -p 'test_observe_memory.py' -v
"""
import gzip
import json
import os
import re
import sys
import tempfile
import time
import unittest
from pathlib import Path
from collections.abc import Sequence
from datetime import timezone
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"))
import observe_memory as om  # noqa: E402
import fetch_cloud_sessions  # noqa: E402

SESSION = "11111111-2222-3333-4444-555555555555"


def write_jsonl(path: str, rows: list[dict[str, Any]], compress: bool = False) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    opener = gzip.open if compress else open
    with opener(path, "wt", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, separators=(",", ":")) + "\n")


def tool_use(name: str, tool_input: dict[str, Any], tool_id: str | None = None) -> dict[str, Any]:
    block = {"type": "tool_use", "name": name, "input": tool_input}
    if tool_id:
        block["id"] = tool_id
    return {"type": "assistant", "message": {"content": [block]}}


def tool_result(tool_id: str, content: str, is_error: bool = False) -> dict[str, Any]:
    return {"type": "user", "message": {"content": [
        {"type": "tool_result", "tool_use_id": tool_id, "is_error": is_error, "content": content}]}}


def attachment(kind: str, **fields: Any) -> dict[str, Any]:
    return {"type": "attachment", "attachment": dict(fields, type=kind)}


def transcript_rows(entrypoint: str = "cli", extra: Sequence[dict[str, Any]] = ()) -> list[dict[str, Any]]:
    head = {"type": "user", "sessionId": SESSION, "entrypoint": entrypoint, "version": "2.1.300",
            "timestamp": "2026-03-01T02:00:00.000Z", "message": {"content": "hello from user@example.com"}}
    return [head] + list(extra)


class TranscriptScan(unittest.TestCase):
    def scan(
        self, rows: list[dict[str, Any]], side: str = "wsl", name: str = SESSION + ".jsonl", sub: str = ""
    ) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "-home-example-repo", sub, name)
            write_jsonl(path, rows)
            return om.scan_transcript((path, side)).as_dict(om.load_time_zone("America/New_York"))

    def test_instructions_attachment_names_each_loaded_file(self) -> None:
        files = [
            {"type": "User", "path": "/home/example/.claude/CLAUDE.md", "content": "x"},
            {"type": "Project", "path": "/home/example/repo/CLAUDE.md", "content": "@AGENTS.md"},
            {"type": "Project", "path": "/home/example/repo/AGENTS.md", "content": "x"},
            {"type": "AutoMem", "path": "/home/example/.claude/projects/-home-example-repo/memory/MEMORY.md", "content": "x"},
            {"type": "Project", "path": "/home/example/repo/.claude/rules/style.md", "content": "x"},
            {"type": "Local", "path": "/home/example/repo/CLAUDE.local.md", "content": "x"},
        ]
        rec = self.scan(transcript_rows(extra=[{"type": "attachment", "attachment": {"type": "instructions", "files": files}}]))
        for store in ("user_claude_md", "project_claude_md", "project_agents_md", "auto_memory_index", "claude_rules", "claude_local_md"):
            self.assertEqual(rec["stores"][store], ["loaded"], store)
        self.assertEqual(rec["surface"], "cli")
        self.assertEqual(rec["cc_version"], "2.1.300")

    def test_month_is_reported_in_eastern_time(self) -> None:
        # 02:00 UTC on March 1 is still February in New York.
        self.assertEqual(self.scan(transcript_rows())["month"], "2026-02")

    def test_auto_memory_file_read_and_write(self) -> None:
        memory = "/home/example/.claude/projects/-home-example-repo/memory/note.md"
        rec = self.scan(transcript_rows(extra=[tool_use("Read", {"file_path": memory}), tool_use("Write", {"file_path": memory, "content": "x"})]))
        self.assertEqual(rec["stores"]["auto_memory_files"], ["read", "wrote"])

    def test_memory_tool_names_its_folder_class(self) -> None:
        rec = self.scan(transcript_rows(extra=[
            tool_use("mcp__memory__memory_str_replace", {"path": "/channel_private/notes.md", "old_str": "a", "new_str": "b"}),
            tool_use("mcp__memory__memory_read", {"path": "/account/profile.md"}),
            tool_use("mcp__hearthbot__update_memory", {"content": "x"}),
            tool_use("mcp__example_server__memory_list", {}),
        ]))
        self.assertEqual(rec["stores"]["memory_tool_channel_private"], ["wrote"])
        self.assertEqual(rec["stores"]["memory_tool_account"], ["read"])
        self.assertEqual(rec["stores"]["project_memory_tool"], ["wrote"])
        self.assertEqual(rec["stores"]["memory_tool_other_server"], ["read"])

    def test_project_files_bash_read_versus_write(self) -> None:
        rec = self.scan(transcript_rows(extra=[tool_use("Bash", {"command": "cat /mnt/project-files/log.md"})]))
        self.assertEqual(rec["stores"]["project_files"], ["read"])
        rec = self.scan(transcript_rows(extra=[tool_use("Bash", {"command": "echo done >> /mnt/project-files/log.md"})]))
        self.assertEqual(rec["stores"]["project_files"], ["wrote"])

    def test_injected_blocks_count_only_in_user_text(self) -> None:
        user = {"type": "user", "message": {"content": [{"type": "text", "text":
                "<project-memory nonce=\"0a1b2c3d4e5f6a7b\">x</project-memory> <wake reason=\"mention\">"}]}}
        echoed = {"type": "user", "message": {"content": [
            {"type": "tool_result", "content": "<session-context nonce=\"0a1b2c3d4e5f6a7b\">not injected</session-context>"}]}}
        rec = self.scan(transcript_rows(extra=[user, echoed]))
        self.assertEqual(rec["stores"]["project_memory_block"], ["loaded"])
        self.assertNotIn("session_context", rec["stores"])
        self.assertIn("project_wake_envelope", rec["flags"])

    def test_a_block_named_without_its_nonce_is_a_quotation(self) -> None:
        # A session that writes about these blocks names them; the harness's own always carry a nonce.
        said = {"type": "user", "message": {"content": "the <project-memory> block and <coordinator-context> "
                                                       "and <user_memory>x</user_memory> and the wake reason"}}
        rec = self.scan(transcript_rows(extra=[said]))
        self.assertEqual(rec["stores"], {})
        self.assertEqual(rec["flags"], [])
        real = {"type": "user", "message": {"content": "<coordinator-context nonce=\"ff00aa11\" untrusted=\"true\">x"}}
        self.assertEqual(self.scan(transcript_rows(extra=[real]))["stores"], {"project_instructions_block": ["loaded"]})

    def test_a_block_with_a_placeholder_for_its_nonce_is_a_quotation(self) -> None:
        # Writing about a block's shape names the attribute too; the harness's own value is a long hex string.
        for value in ("…", "...", "X", "", "'", "NONCE", "ff"):
            said = {"type": "user", "message": {"content": f"blocks look like `<project-memory nonce=\"{value}\">`"}}
            self.assertEqual(self.scan(transcript_rows(extra=[said]))["stores"], {}, value)

    def test_a_compaction_summary_is_not_evidence(self) -> None:
        # The summary is the model's own account of the session, kept as a user record. Whatever it
        # quotes (a block with a real nonce, an envelope) was not handed to the session there.
        quoted = ("This session is being continued from a previous conversation that ran out of context.\n"
                  "<project-memory nonce=\"0123456789abcdef0123456789abcdef\">notes</project-memory>\n"
                  "<wake reason=\"mention\"> <relay from=\"coordinator\"> <cross-session-message from=\"x\"> "
                  "<routine-fire-payload> <system-note>")
        for content in (quoted, [{"type": "text", "text": quoted}]):
            summary = {"type": "user", "isCompactSummary": True, "message": {"content": content}}
            rec = self.scan(transcript_rows(extra=[summary]))
            self.assertEqual((rec["stores"], rec["flags"]), ({}, ["compaction"]))
        # the same blocks in an ordinary user turn are counted
        turn = {"type": "user", "message": {"content": quoted.split("\n", 1)[1]}}
        rec = self.scan(transcript_rows(extra=[turn]))
        self.assertEqual(rec["stores"], {"project_memory_block": ["loaded"]})
        self.assertIn("routine_fire_payload", rec["flags"])

    def test_a_compaction_summary_is_not_the_first_prompt(self) -> None:
        # A session carried on in a new file opens with its summary; the prompt is the message after it.
        # Some transcripts keep the summary without its mark: its opening sentence tells it.
        envelope = {"type": "user", "message": {"content":
                    '<wake reason="mention" current-time="2026-03-01T02:00:00Z">\n  <message>Go.</message>\n</wake>'}}
        plain = {"type": "user", "message": {"content": "an ordinary prompt"}}
        for mark in ({"isCompactSummary": True}, {}):
            summary = dict(mark, type="user", entrypoint="sdk-cli", message={"content":
                           "This session is being continued from a previous conversation that ran out of context."})
            self.assertEqual(self.scan([summary, envelope])["surface"], "project-session-on-device", mark)
            self.assertEqual(self.scan([summary, plain, envelope])["surface"], "entrypoint:sdk-cli", mark)

    def test_a_subagent_s_user_text_is_its_parent_s_words(self) -> None:
        # The session that starts a subagent writes its prompt. A block or an envelope quoted there,
        # even with its real nonce, was handed to that session if to any: never to the subagent.
        quoted = ("Check what this session was handed:\n"
                  "<project-memory nonce=\"0123456789abcdef0123456789abcdef\">notes</project-memory>\n"
                  "<wake reason=\"mention\"> <relay from=\"coordinator\"> <routine-fire-payload> <system-note>")
        memory = "/home/example/.claude/projects/-home-example-repo/memory/note.md"
        for content in (quoted, [{"type": "text", "text": quoted}]):
            prompt = dict(transcript_rows()[0], isSidechain=True, message={"content": content})
            rec = self.scan([prompt,
                             tool_use("Read", {"file_path": memory}, "toolu_gone"),
                             tool_result("toolu_gone", "File does not exist.", is_error=True),
                             tool_use("Read", {"file_path": "/mnt/project-files/a.md"}, "toolu_ok"),
                             tool_result("toolu_ok", "x")],
                            name="agent-a1b2c3.jsonl", sub=SESSION + "/subagents")
            # its tool results are still read: the failed call is dropped, the other is counted
            self.assertEqual((rec["surface"], rec["stores"], rec["flags"]), ("subagent", {"project_files": ["read"]}, []))
            # a subagent's record kept in the session's own file is treated the same
            rec = self.scan(transcript_rows(extra=[prompt]))
            self.assertEqual((rec["stores"], rec["flags"]), ({}, []))
        # the same text in the session's own thread is counted
        rec = self.scan(transcript_rows(extra=[{"type": "user", "message": {"content": quoted}}]))
        self.assertEqual(rec["stores"], {"project_memory_block": ["loaded"]})
        self.assertIn("coordinator_relay", rec["flags"])

    def test_hooks_skills_compaction_and_remote_control(self) -> None:
        rec = self.scan(transcript_rows(extra=[
            {"type": "attachment", "attachment": {"type": "hook_success", "hookEvent": "SessionStart", "stdout": "wrote ~/.claude/CLAUDE.md", "content": ""}},
            {"type": "attachment", "attachment": {"type": "skill_listing", "content": "x"}},
            {"type": "attachment", "attachment": {"type": "nested_memory", "path": "/home/example/repo/sub/CLAUDE.md", "content": "x"}},
            {"type": "system", "subtype": "compact_boundary"},
            {"type": "bridge-session"},
        ]))
        for store in ("session_start_hook_context", "session_start_hook_names_claude_md", "skills_listing", "nested_claude_md"):
            self.assertEqual(rec["stores"][store], ["loaded"], store)
        self.assertEqual(rec["flags"], ["compaction", "remote_control"])

    def test_a_session_start_hook_that_printed_nothing_added_nothing(self) -> None:
        silent = attachment("hook_success", hookEvent="SessionStart", stdout="", content="")
        rec = self.scan(transcript_rows(extra=[silent]))
        self.assertEqual((rec["stores"], rec["flags"]), ({}, ["session_start_hook_silent"]))
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "events", "cse_01EXAMPLE.jsonl")
            write_jsonl(path, [{"k": "h", "type": "hook_error", "event": "SessionStart", "out": "CLAUDE.md"},
                               {"k": "h", "type": "hook_success", "event": "SessionStart", "out": ""}])
            rec = om.scan_cloud_events((path, None))[0].as_dict(timezone.utc)
        self.assertEqual((rec["stores"], rec["flags"]), ({}, ["session_start_hook_silent"]))

    def test_surface_rules_for_local_sessions(self) -> None:
        self.assertEqual(self.scan(transcript_rows("claude-desktop"))["surface"], "desktop-code")
        self.assertEqual(self.scan(transcript_rows("sdk-cli"))["surface"], "entrypoint:sdk-cli")
        self.assertEqual(self.scan(transcript_rows("Has Spaces/And Slashes"))["surface"], "entrypoint:other")
        self.assertEqual(self.scan(transcript_rows(), side="desktop-app")["surface"], "cowork")
        self.assertEqual(self.scan(transcript_rows(), name="agent-abc.jsonl", sub=SESSION + "/subagents")["surface"], "subagent")
        rows = transcript_rows("sdk-cli", extra=[{"type": "user", "projectsSession": True, "message": {"content": "x"}}])
        self.assertEqual(self.scan(rows)["surface"], "project-session-on-device")

    def test_a_project_session_older_than_its_mark_is_told_by_its_prompt_or_first_message(self) -> None:
        remote = attachment("prompt_snapshot", systemPrompt=(
            "This session was started on this machine over Remote Control from a Claude Code project conversation."))
        thread = attachment("prompt_snapshot", systemPrompt="# Tools\n\n## Project memory\nNotes the project keeps.\n")
        for prompt, flag in ((remote, "prompt_remote_control_project"), (thread, "prompt_project_memory_section")):
            rec = self.scan(transcript_rows("sdk-cli", extra=[prompt]))
            self.assertEqual(rec["surface"], "project-session-on-device")
            self.assertEqual(rec["flags"], sorted([flag, "project_session_unmarked"]))
        envelope = '<wake reason="mention" current-time="2026-03-01T02:00:00Z">\n  <message>Go.</message>\n</wake>'
        first = [{"type": "user", "sessionId": SESSION, "entrypoint": "claude-desktop", "message": {"content": envelope}}]
        rec = self.scan(first)
        self.assertEqual(rec["surface"], "project-session-on-device")
        self.assertIn("project_session_unmarked", rec["flags"])
        relay = [{"type": "user", "entrypoint": "sdk-cli", "message": {"content": [
            {"type": "text", "text": '<relay from="coordinator">\n  <note>Go.</note>\n</relay>'}]}}]
        self.assertEqual(self.scan(relay)["surface"], "project-session-on-device")
        # the mark itself needs no second sign
        marked = transcript_rows("sdk-cli", extra=[{"type": "user", "projectsSession": True, "message": {"content": "x"}}])
        self.assertNotIn("project_session_unmarked", self.scan(marked)["flags"])

    def test_an_envelope_quoted_later_or_only_named_does_not_make_a_project_session(self) -> None:
        envelope = '<wake reason="mention" current-time="2026-03-01T02:00:00Z">\n  <message>Go.</message>\n</wake>'
        later = transcript_rows("sdk-cli", extra=[{"type": "user", "message": {"content": envelope}}])
        self.assertEqual(self.scan(later)["surface"], "entrypoint:sdk-cli")
        named = [{"type": "user", "entrypoint": "sdk-cli", "message": {"content": 'What does <wake reason="mention"> mean?'}}]
        self.assertEqual(self.scan(named)["surface"], "entrypoint:sdk-cli")
        # a subagent's transcript and a Cowork one keep their own surface whatever they were handed
        self.assertEqual(self.scan([dict(named[0], message={"content": envelope})], name="agent-abc.jsonl",
                                   sub=SESSION + "/subagents")["surface"], "subagent")
        self.assertEqual(self.scan([dict(named[0], message={"content": envelope})], side="desktop-app")["surface"], "cowork")

    def test_the_first_prompt_is_found_past_the_head_of_the_file(self) -> None:
        envelope = '<relay from="coordinator">\n  <note>Go.</note>\n</relay>'
        filler = [{"type": "progress", "n": i} for i in range(om._HEAD_LINES + 5)]
        plain = {"type": "user", "entrypoint": "sdk-cli", "message": {"content": "an ordinary first prompt"}}
        quoted = {"type": "user", "message": {"content": envelope}}
        self.assertEqual(self.scan(filler + [plain, quoted])["surface"], "entrypoint:sdk-cli")
        self.assertEqual(self.scan(filler + [dict(plain, message={"content": envelope})])["surface"],
                         "project-session-on-device")

    def test_the_recent_chat_tool_is_a_read_of_the_conversation(self) -> None:
        rec = self.scan(transcript_rows(extra=[
            tool_use("mcp__hearthbot__recent_chat_messages", {"limit": 20}, "toolu_ok"),
            tool_use("mcp__hearthbot__post_message", {"text": "recent_chat_messages"}),
        ]))
        self.assertEqual(rec["stores"], {"recent_chat_tool": ["read"]})
        failed = self.scan(transcript_rows(extra=[
            tool_use("mcp__hearthbot__recent_chat_messages", {"limit": 20}, "toolu_bad"),
            tool_result("toolu_bad", "not available", is_error=True),
        ]))
        self.assertEqual(failed["stores"], {})

    def test_a_line_past_the_head_without_a_needle_is_skipped_but_a_late_one_is_read(self) -> None:
        filler = [{"type": "progress", "n": i} for i in range(om._HEAD_LINES + 5)]
        late = tool_use("Edit", {"file_path": "/home/example/.claude/CLAUDE.md", "old_string": "a", "new_string": "b"})
        rec = self.scan(transcript_rows(extra=filler + [late]))
        self.assertEqual(rec["stores"]["user_claude_md"], ["wrote"])


class CloudRules(unittest.TestCase):
    def test_cloud_surface_table(self) -> None:
        cases = [
            (["config:app:com.anthropic.aibo"], "ios", "duet"),
            (["config:aibo-routine-fire", "config:hearth-routine-fire"], "fire_routine", "duet"),
            (["config:aibo", "config:aibo-owners-own-chat", "config:hearth"], "fire_routine", "duet-own-chat"),
            (["hearth-overview"], "claude-in-hearth", "project-coordinator"),
            (["hearth-thread"], "claude-in-hearth", "project-thread"),
            (["cowork-remote"], None, "cowork-remote"),
            ([], "claude-in-hearth", "project-thread"),
            ([], "web_claude_ai", "cloud-from-web"),
            ([], "ios", "cloud-from-ios"),
            ([], "scheduled_trigger", "routine"),
            ([], None, "cloud-other"),
        ]
        for tags, origin, want in cases:
            self.assertEqual(om.cloud_surface(tags, origin), want, (tags, origin))

    def test_cloud_side(self) -> None:
        self.assertEqual(om.cloud_side("anthropic_cloud"), "cloud-sandbox")
        self.assertEqual(om.cloud_side("bridge"), "remote-control-device")
        self.assertEqual(om.cloud_side(None), "cloud-unknown")
        self.assertEqual(om.cloud_side("Not A Token"), "cloud-other")

    def test_cloud_extract_events(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "events", "cse_01", "cse_01EXAMPLE.jsonl.gz")
            write_jsonl(path, [
                {"k": "u", "ts": "2026-12-01T12:00:00Z", "human": False, "origin": "peer", "text":
                 "<project-instructions nonce=\"0a0a0a0a0a0a0a0a\">x</project-instructions><session-context nonce=\"0b0b0b0b0b0b0b0b\">y</session-context>"},
                {"k": "h", "ts": "2026-12-01T12:00:01Z", "type": "hook_success", "event": "SessionStart", "name": "SessionStart:startup", "out": "installed ~/.claude/CLAUDE.md"},
                {"k": "t", "ts": "2026-12-01T12:00:02Z", "id": "t1", "name": "mcp__hearthbot__read_memory", "inp": {}},
                {"k": "t", "ts": "2026-12-01T12:00:03Z", "id": "t2", "name": "Write", "inp": {"file_path": "/mnt/project-files/notes/log.md"}},
                {"k": "c", "ts": "2026-12-01T12:00:04Z"},
            ], compress=True)
            meta = {"tags": ["hearth-thread"], "origin_kind": "claude-in-hearth", "environment_kind": "bridge", "cc_version": "2.1.301", "created_at": "2026-11-30T23:00:00Z"}
            found = om.scan_cloud_events((path, meta))
            rec = found[0].as_dict(timezone.utc)
        self.assertEqual(len(found), 1)
        self.assertEqual((rec["surface"], rec["side"], rec["month"]), ("project-thread", "remote-control-device", "2026-11"))
        self.assertEqual(rec["stores"]["project_instructions_block"], ["loaded"])
        self.assertEqual(rec["stores"]["session_context"], ["loaded"])
        self.assertEqual(rec["stores"]["session_start_hook_names_claude_md"], ["loaded"])
        self.assertEqual(rec["stores"]["project_memory_tool"], ["read"])
        self.assertEqual(rec["stores"]["project_files"], ["wrote"])
        self.assertEqual(rec["flags"], ["compaction", "peer_message", "remote_control"])


    def test_session_list_memory_tags_become_fixed_flags(self) -> None:
        rec = om.Record("cloud-list", "", "cse_x", "cloud-unknown")
        om.apply_cloud_meta(rec, {"tags": ["config:aibo", "config:post-turn-memory", "config:memory-path-prefixes",
                                           "config:hearth-made-for-project:example"],
                                  "origin_kind": "fire_routine", "environment_kind": "ccs",
                                  "memory_mode": "MEMORY_MODE_ENABLED", "chat_project": True})
        self.assertEqual(sorted(rec.flags), ["linked_chat_project", "memory_mode_enabled", "memory_path_prefixes", "post_turn_memory"])
        self.assertEqual((rec.surface, rec.side), ("duet", "cloud-ccs"))

    def test_a_listed_session_without_an_extract_is_kept(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [{"id": "cse_listed", "tags": ["cowork-remote"], "origin_kind": "ios",
                                   "environment_kind": "anthropic_cloud", "f.cfg.memory_mode": "MEMORY_MODE_ENABLED",
                                   "f.chat_project_id": "example"}])
            records = om.collect([], None, listing, timezone.utc)
        self.assertEqual(len(records), 1)
        self.assertEqual((records[0]["source"], records[0]["surface"]), ("cloud-list", "cowork-remote"))
        self.assertEqual(records[0]["flags"], ["linked_chat_project", "memory_mode_enabled", "no_event_extract"])


class DesktopMetadata(unittest.TestCase):
    def layout(self, tmp: str) -> str:
        base = os.path.join(tmp, "claude_example")
        acct = os.path.join(base, "local-agent-mode-sessions", "org", "acct")
        os.makedirs(os.path.join(acct, "local_aaa", ".claude", "projects", "-sessions-x"))
        write_jsonl(os.path.join(acct, "local_aaa", ".claude", "projects", "-sessions-x", "cli-aaa.jsonl"),
                    transcript_rows(entrypoint="local-agent"))
        with open(os.path.join(acct, "local_aaa.json"), "w", encoding="utf-8") as handle:
            json.dump({"cliSessionId": "cli-aaa", "createdAt": 1764000000000, "memoryEnabled": True,
                       "memoryGuidelinesTemplate": "Keep notes in {{memoryDir}}/MEMORY.md",
                       "systemPrompt": "<user_preferences>Writes in American English, likes short answers.</user_preferences>",
                       "userSelectedProjectUuids": ["example"]}, handle)
        with open(os.path.join(acct, "local_bbb.json"), "w", encoding="utf-8") as handle:
            json.dump({"cliSessionId": "cli-bbb", "systemPrompt": "<user_preferences></user_preferences>"}, handle)
        code = os.path.join(base, "claude-code-sessions", "org", "acct")
        os.makedirs(code)
        with open(os.path.join(code, "local_ccc.json"), "w", encoding="utf-8") as handle:
            json.dump({"cliSessionId": "cli-ccc", "scheduledTaskId": "t", "bridgeSessionIds": ["b"]}, handle)
        return base

    def test_cowork_system_prompt_and_desktop_code_flags(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = self.layout(tmp)
            roots = [("desktop-app", os.path.join(base, "local-agent-mode-sessions"))]
            records = om.collect(roots, None, None, timezone.utc, desktop_app=base)
        by_id = {r["session_id"]: r for r in records}
        self.assertEqual(sorted(by_id), ["cli-aaa", "cli-bbb", "cli-ccc"])
        merged = by_id["cli-aaa"]
        self.assertEqual(merged["source"], "transcript")
        self.assertEqual(merged["stores"]["user_preferences_block"], ["loaded"])
        # the stored template is not a load: no recorded prompt of the session holds it
        self.assertNotIn("cowork_memory_rules", merged["stores"])
        self.assertEqual(merged["flags"], ["cowork_memory_template_stored", "linked_chat_project"])
        self.assertNotIn("user_preferences_block", by_id["cli-bbb"]["stores"])
        self.assertEqual((by_id["cli-ccc"]["surface"], by_id["cli-ccc"]["side"]), ("desktop-code", "windows"))
        self.assertEqual(by_id["cli-ccc"]["flags"], ["desktop_scheduled_task", "remote_control"])

    def test_no_preference_text_reaches_the_public_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = self.layout(tmp)
            public = os.path.join(tmp, "out", "public.json")
            state = os.path.join(tmp, "state")
            self.assertEqual(om.main(["--desktop-app-data", base, "--public-out", public, "--jobs", "1",
                                      "--private-out", os.path.join(state, "p.jsonl"),
                                      "--private-counts-out", os.path.join(state, "c.json")]), 0)
            with open(public, encoding="utf-8") as handle:
                text = handle.read()
        for leak in ("American", "MEMORY.md", "memoryDir", "cli-", "example"):
            self.assertNotIn(leak, text)


class ClaudeExport(unittest.TestCase):
    def layout(self, tmp: str) -> str:
        root = os.path.join(tmp, "export")
        snapshot = ("<system-reminder><user_memory_snapshot version=\"1\"><profile>likes example.com</profile>"
                    "<preferences>short</preferences><memory_listing>/topics/a.md</memory_listing>"
                    "</user_memory_snapshot></system-reminder>")
        chat = {"uuid": "conv-chat", "created_at": "2026-12-01T12:00:00Z", "chat_messages": [
            {"sender": "human", "content": [
                {"type": "injected_prompt_block", "injection_source": "memory_block_head", "prompt": snapshot},
                {"type": "text", "text": "what did we say about example.com"}]},
            {"sender": "assistant", "content": [
                {"type": "tool_use", "name": "conversation_search", "input": {"query": "example"}},
                {"type": "tool_use", "name": "memory_user_edits", "input": {"command": "add", "control": "x"}},
                {"type": "tool_use", "name": "mcp__memory__memory_append", "input": {"path": "/topics/a.md"}},
                {"type": "tool_use", "name": "project_knowledge_search", "input": {"query": "x"}}]}]}
        task = {"uuid": "conv-task", "chat_messages": [
            {"sender": "human", "content": [
                {"type": "injected_prompt_block", "injection_source": "agent_listing", "prompt": "agents"},
                {"type": "voice_note", "title": "t", "text": "secret words"}]},
            {"sender": "assistant", "content": [{"type": "tool_use", "name": "memory_read", "input": {"path": "/profile.md"}}]}]}
        os.makedirs(os.path.join(root, "memories"))
        os.makedirs(os.path.join(root, "projects"))
        os.makedirs(os.path.join(root, "claude_code_cloud", "channels"))
        os.makedirs(os.path.join(root, "part-1", "claude_code_cloud"))
        files = {
            "conversations.json": [chat, task],
            "memories/acct.json": {"conversations_memory": "Works on example.com", "project_memories": {"p": "notes"},
                                   "memory_files": [{"path": "/profile.md", "content": "x"}, {"path": "/topics/a.md", "content": "y"}]},
            "projects/p.json": {"uuid": "p", "prompt_template": "Be brief.", "docs": []},
            "claude_code_cloud/channel_memory_files.json": {"claude_code_cloud": [{"path": "/MEMORY.md", "content": "z"}]},
            "claude_code_cloud/channels/channels.json": {"claude_code_cloud": [{"memory_enabled": True, "memory_sensitive_topic_filter_enabled": False}]},
            "part-1/claude_code_cloud/channel_session_transcripts.json": {"claude_code_cloud": [
                {"session_id": "cse_listed", "role": "assistant", "content": [
                    {"type": "tool_use", "name": "Write", "input": json.dumps({"file_path": "/mnt/project-files/a.md"})}]},
                {"session_id": "cse_new", "role": "assistant", "content": [
                    {"type": "tool_use", "name": "mcp__hearthbot__read_memory", "input": "{}"}]}]},
        }
        for name, data in files.items():
            with open(os.path.join(root, name), "w", encoding="utf-8") as handle:
                json.dump(data, handle)
        return root

    def test_chats_account_and_cloud_transcripts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.layout(tmp)
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [{"id": "cse_listed", "tags": ["hearth-thread"], "origin_kind": "claude-in-hearth",
                                   "environment_kind": "anthropic_cloud"}])
            records = om.collect([], None, listing, timezone.utc, claude_export=root)
        by_id = {r["session_id"]: r for r in records}
        chat = by_id["conv-chat"]
        self.assertEqual((chat["surface"], chat["side"]), ("claude-ai-chat", "claude-ai"))
        self.assertEqual(chat["stores"], {"chat_memory_edits": ["wrote"], "chat_memory_files": ["wrote"],
                                          "chat_memory_snapshot": ["loaded"], "chat_project_knowledge": ["read"],
                                          "past_chat_search": ["read"]})
        self.assertEqual(chat["flags"], ["snapshot_memory_listing", "snapshot_preferences", "snapshot_profile"])
        task = by_id["conv-task"]
        self.assertEqual(task["surface"], "claude-ai-task")
        self.assertEqual(task["stores"], {"chat_memory_files": ["read"]})
        self.assertIn("voice", task["flags"])
        account = by_id["account"]
        self.assertEqual(account["flags"], ["account_memory_summary", "chat_memory_file_profile", "chat_memory_files",
                                            "chat_project_instructions", "chat_project_memory", "projects_memory_enabled",
                                            "projects_memory_files"])
        listed = by_id["cse_listed"]
        self.assertEqual((listed["source"], listed["surface"]), ("cloud-list", "project-thread"))
        # the export is all there is for this session, so its calls count, flagged: its rows do not
        # say whether a subagent or the session made them
        self.assertEqual(listed["stores"], {"project_files": ["wrote"]})
        self.assertEqual(listed["flags"], ["export_transcript", "thread_kind_unknown"])
        self.assertEqual(by_id["cse_new"]["stores"], {"project_memory_tool": ["read"]})
        self.assertEqual(by_id["cse_new"]["surface"], "projects-unlisted")

    def test_the_export_s_calls_are_not_added_to_a_session_whose_own_records_are_at_hand(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.layout(tmp)
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [{"id": "cse_listed", "tags": ["hearth-thread"], "origin_kind": "claude-in-hearth",
                                   "environment_kind": "anthropic_cloud"}])
            write_jsonl(os.path.join(tmp, "transcripts", "cse_listed.jsonl"), transcript_rows())
            records = om.collect([], None, listing, timezone.utc, claude_export=root,
                                 cloud_transcripts=os.path.join(tmp, "transcripts"))
        listed = {r["session_id"]: r for r in records}["cse_listed"]
        self.assertEqual((listed["source"], listed["stores"], listed["flags"]), ("cloud-transcript", {}, ["export_transcript"]))

    def test_no_export_text_reaches_the_public_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = self.layout(tmp)
            public = os.path.join(tmp, "out", "public.json")
            state = os.path.join(tmp, "state")
            self.assertEqual(om.main(["--claude-export", root, "--public-out", public, "--jobs", "1",
                                      "--private-out", os.path.join(state, "p.jsonl"),
                                      "--private-counts-out", os.path.join(state, "c.json")]), 0)
            with open(public, encoding="utf-8") as handle:
                text = handle.read()
        for leak in ("example", "secret", "Be brief", "conv-", "cse_", "/topics", "notes"):
            self.assertNotIn(leak, text)

    def test_a_folder_without_conversations_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as raised:
                om.main(["--claude-export", tmp, "--public-out", os.path.join(tmp, "p.json")])
            self.assertIn("conversations.json", str(raised.exception))


class CloudTranscripts(unittest.TestCase):
    def test_api_transcripts_are_classified_by_the_list_and_merged_with_the_extract(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [{"id": "cse_a", "tags": ["hearth-thread"], "origin_kind": "claude-in-hearth",
                                   "environment_kind": "anthropic_cloud"}])
            files = [{"type": "User", "path": "/root/.claude/CLAUDE.md", "content": "x"}]
            write_jsonl(os.path.join(tmp, "transcripts", "cse_a.jsonl"),
                        transcript_rows(extra=[{"type": "attachment", "attachment": {"type": "instructions", "files": files}}]))
            write_jsonl(os.path.join(tmp, "events", "cse_a.jsonl"), [{"k": "c"}])
            write_jsonl(os.path.join(tmp, "transcripts", "cse_new.jsonl"), transcript_rows())
            records = om.collect([], os.path.join(tmp, "events"), listing, timezone.utc,
                                 cloud_transcripts=os.path.join(tmp, "transcripts"))
        by_id = {r["session_id"]: r for r in records}
        self.assertEqual(sorted(by_id), ["cse_a", "cse_new"])
        self.assertEqual((by_id["cse_a"]["source"], by_id["cse_a"]["surface"], by_id["cse_a"]["side"]),
                         ("cloud-transcript", "project-thread", "cloud-sandbox"))
        self.assertEqual(by_id["cse_a"]["stores"]["user_claude_md"], ["loaded"])
        self.assertIn("compaction", by_id["cse_a"]["flags"])
        self.assertEqual(by_id["cse_new"]["surface"], "cloud-unlisted")

    USER_FILE = [{"type": "User", "path": "/root/.claude/CLAUDE.md", "content": "x"}]
    REPO_FILE = [{"type": "Project", "path": "/home/user/repo/CLAUDE.md", "content": "x"}]

    def fetched(self, tmp: str, sessions: dict[str, dict[str, list[dict[str, Any]]]],
                listing: list[dict[str, Any]]) -> dict[tuple[str, str], dict[str, Any]]:
        """Run the collector on files laid out as the fetch script writes them; records by (id, surface)."""
        write_jsonl(os.path.join(tmp, "sessions_list.jsonl"), listing)
        folder = Path(tmp) / "transcripts"
        folder.mkdir()
        for sid, sections in sessions.items():
            lines = [fetch_cloud_sessions.LAYOUT_MARKER] if sections else []
            for name, rows in sections.items():
                # The markers the fetch script writes, so the two scripts cannot drift apart.
                lines.append(fetch_cloud_sessions.section_marker(name))
                lines += [json.dumps(row, separators=(",", ":")) for row in rows]
            (folder / (sid + ".jsonl")).write_text("".join(line + "\n" for line in lines), encoding="utf-8")
        records = om.collect([], None, os.path.join(tmp, "sessions_list.jsonl"), timezone.utc,
                             cloud_transcripts=str(folder))
        return {(r["session_id"], r["surface"]): r for r in records}

    def test_the_fetch_script_names_the_sections_this_script_reads(self) -> None:
        names = [name for name, _ in fetch_cloud_sessions.STREAMS]
        self.assertIn(om.MAIN_SECTION, names)
        self.assertIn(om.SUBAGENT_SECTION, names)
        self.assertTrue(fetch_cloud_sessions.LAYOUT_MARKER.encode().startswith(om.LAYOUT_PREFIX))
        self.assertTrue(fetch_cloud_sessions.section_marker(om.MAIN_SECTION).encode().startswith(om.SECTION_PREFIX))

    def test_what_a_subagent_loaded_is_not_what_the_session_loaded(self) -> None:
        side = dict(transcript_rows()[0], isSidechain=True)
        sessions = {"cse_a": {
            "teleport-events": transcript_rows(extra=[attachment("instructions", files=self.REPO_FILE)]),
            "teleport-events-subagents": [side, dict(attachment("instructions", files=self.USER_FILE), isSidechain=True),
                                          # a record of that section that does not say it is a sidechain
                                          attachment("skill_listing", content="x")],
            "events": [{"type": "system", "subtype": "init", "cwd": "/home/user/repo"}],
        }}
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, sessions, [{"id": "cse_a", "tags": ["hearth-thread"],
                                                "origin_kind": "claude-in-hearth", "environment_kind": "anthropic_cloud"}])
        self.assertEqual(sorted(got), [("cse_a", "project-thread"), ("cse_a", "subagent")])
        main, sub = got[("cse_a", "project-thread")], got[("cse_a", "subagent")]
        self.assertEqual((main["source"], main["side"]), ("cloud-transcript", "cloud-sandbox"))
        self.assertEqual(main["stores"], {"project_claude_md": ["loaded"]})
        self.assertNotIn("no_main_transcript", main["flags"])
        self.assertEqual((sub["source"], sub["side"]), ("cloud-subagents", "cloud-sandbox"))
        self.assertEqual(sub["stores"], {"skills_listing": ["loaded"], "user_claude_md": ["loaded"]})

    def test_a_cloud_subagent_that_made_a_stand_in_is_flagged(self) -> None:
        side = dict(transcript_rows()[0], isSidechain=True)
        made = dict(tool_use("Bash", {"command": "echo x > /tmp/fix/CLAUDE.md; cat /tmp/fix/CLAUDE.md"}), isSidechain=True)
        sessions = {"cse_a": {"teleport-events": transcript_rows(), "teleport-events-subagents": [side, made],
                              "events": [{"type": "system", "subtype": "init", "cwd": "/home/user/repo"}]}}
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, sessions, [{"id": "cse_a", "tags": ["hearth-thread"],
                                                "origin_kind": "claude-in-hearth", "environment_kind": "anthropic_cloud"}])
        sub = got[("cse_a", "subagent")]
        self.assertEqual((sub["stores"], sub["flags"]), ({}, ["made_in_temp_folder"]))

    def test_a_cloud_subagent_s_prompt_is_not_evidence(self) -> None:
        # As on a device: the prompt is the parent's words, whatever it quotes.
        quoted = "<project-memory nonce=\"0123456789abcdef0123456789abcdef\">notes</project-memory> <relay from=\"coordinator\">"
        sessions = {"cse_a": {
            "teleport-events": transcript_rows(extra=[{"type": "user", "message": {"content": quoted}}]),
            "teleport-events-subagents": [dict(transcript_rows()[0], isSidechain=True, message={"content": quoted}),
                                          # a record of that section that does not say it is a sidechain
                                          {"type": "user", "message": {"content": [{"type": "text", "text": quoted}]}}],
        }}
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, sessions, [{"id": "cse_a", "tags": ["hearth-thread"],
                                                "origin_kind": "claude-in-hearth", "environment_kind": "anthropic_cloud"}])
        main, sub = got[("cse_a", "project-thread")], got[("cse_a", "subagent")]
        self.assertEqual(main["stores"], {"project_memory_block": ["loaded"]})
        self.assertIn("coordinator_relay", main["flags"])
        self.assertEqual((sub["stores"], sub["flags"]), ({}, []))

    def test_a_subagent_in_the_event_stream_is_told_by_its_parent_tool_use(self) -> None:
        memory = "/tmp/claude/memory/team/silo/a.md"
        sessions = {"cse_a": {"events": [
            {"type": "system", "subtype": "init", "cwd": "/home/user/repo"},
            dict(tool_use("Read", {"file_path": memory}, "toolu_sub"), parent_tool_use_id="toolu_parent"),
            dict(tool_use("Write", {"file_path": memory, "content": "x"}, "toolu_main"), parent_tool_use_id=None),
        ]}}
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, sessions, [{"id": "cse_a", "environment_kind": "ccs"}])
        self.assertEqual(got[("cse_a", "cloud-other")]["stores"], {"sandbox_team_memory": ["wrote"]})
        self.assertEqual(got[("cse_a", "subagent")]["stores"], {"sandbox_team_memory": ["read"]})
        # no main-thread section was served for this session
        self.assertIn("no_main_transcript", got[("cse_a", "cloud-other")]["flags"])

    def test_an_empty_file_is_a_session_the_api_did_not_serve(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, {"cse_gone": {}}, [{"id": "cse_gone", "tags": ["cowork-remote"],
                                                        "environment_kind": "anthropic_cloud"}])
        self.assertEqual(sorted(got), [("cse_gone", "cowork-remote")])
        rec = got[("cse_gone", "cowork-remote")]
        self.assertEqual((rec["source"], rec["stores"], rec["flags"]), ("cloud-list", {}, ["transcript_unserved"]))

    def test_a_file_saved_before_the_layout_marker_is_read_record_by_record(self) -> None:
        # The first fetch saved the subagents' records only, with no marker at all.
        side = dict(transcript_rows()[0], isSidechain=True)
        with tempfile.TemporaryDirectory() as tmp:
            write_jsonl(os.path.join(tmp, "sessions_list.jsonl"), [{"id": "cse_old", "environment_kind": "anthropic_cloud"}])
            write_jsonl(os.path.join(tmp, "transcripts", "cse_old.jsonl"),
                        [side, dict(attachment("instructions", files=self.USER_FILE), isSidechain=True)])
            records = om.collect([], None, os.path.join(tmp, "sessions_list.jsonl"), timezone.utc,
                                 cloud_transcripts=os.path.join(tmp, "transcripts"))
        got = {r["surface"]: r for r in records}
        self.assertEqual(got["cloud-other"]["stores"], {})
        self.assertIn("no_main_transcript", got["cloud-other"]["flags"])
        self.assertEqual(got["subagent"]["stores"], {"user_claude_md": ["loaded"]})

    def test_the_event_stream_shows_hooks_memory_folders_and_recall(self) -> None:
        events = [
            {"type": "system", "subtype": "init", "cwd": "/home/user/repo",
             "memory_paths": {"auto": "/tmp/claude/memory/", "team": "/tmp/claude/memory/team/"}},
            {"type": "system", "subtype": "hook_response", "hook_event": "SessionStart", "outcome": "success",
             "exit_code": 0, "stdout": "installed ~/.claude/CLAUDE.md"},
            {"type": "system", "subtype": "hook_response", "hook_event": "UserPromptSubmit", "outcome": "success",
             "exit_code": 0, "stdout": "remember the example.com rule"},
            {"type": "system", "subtype": "memory_recall", "mode": "select", "memories": [
                {"path": "/tmp/claude/memory/team/silo/a.md", "scope": "team"}, {"path": "/account/profile.md"}]},
        ]
        failed = [{"type": "system", "subtype": "hook_response", "hook_event": "SessionStart", "outcome": "error",
                   "exit_code": 2, "stdout": "CLAUDE.md"},
                  {"type": "system", "subtype": "hook_response", "hook_event": "SessionStart", "outcome": "success",
                   "exit_code": 0, "stdout": "", "output": ""}]
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, {"cse_a": {"events": events}, "cse_b": {"events": failed}},
                               [{"id": "cse_a", "environment_kind": "ccs"}, {"id": "cse_b", "environment_kind": "ccs"}])
        rec = got[("cse_a", "cloud-other")]
        self.assertEqual(rec["stores"], {
            "account_memory_recall": ["loaded"], "other_hook_context": ["loaded"], "project_memory_recall": ["loaded"],
            "session_start_hook_context": ["loaded"], "session_start_hook_names_claude_md": ["loaded"]})
        self.assertEqual(rec["flags"], ["init_auto_memory_path", "init_team_memory_path", "no_main_transcript"])
        self.assertEqual(got[("cse_b", "cloud-other")]["stores"], {})
        self.assertEqual(got[("cse_b", "cloud-other")]["flags"], ["no_main_transcript", "session_start_hook_silent"])

    def test_a_memory_saved_notice_shows_a_save_the_session_s_own_calls_did_not_make(self) -> None:
        notice = {"type": "composer_notice", "notice_key": "memory_updated", "body": "Memory updated."}
        wrote = dict(tool_use("mcp__memory__memory_append", {"path": "/account/profile.md", "content": "x"}, "toolu_01"),
                     parent_tool_use_id=None)
        sessions = {"cse_a": {"events": [notice]}, "cse_b": {"events": [wrote, notice]},
                    "cse_c": {"events": [{"type": "composer_notice", "notice_key": "something_else"}]}}
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, sessions, [{"id": sid, "environment_kind": "ccs"} for sid in sessions])
        self.assertEqual(got[("cse_a", "cloud-other")]["stores"], {"memory_saved_notice": ["wrote"]})
        self.assertIn("memory_saved_without_session_write", got[("cse_a", "cloud-other")]["flags"])
        self.assertEqual(got[("cse_b", "cloud-other")]["stores"],
                         {"memory_saved_notice": ["wrote"], "memory_tool_account": ["wrote"]})
        self.assertNotIn("memory_saved_without_session_write", got[("cse_b", "cloud-other")]["flags"])
        self.assertEqual(got[("cse_c", "cloud-other")]["stores"], {})

    def test_a_sandbox_user_file_under_another_home_than_the_work_folder_is_still_loaded(self) -> None:
        # A cloud sandbox works under one home and keeps its user files under another.
        rows = [dict(row, cwd="/home/user/repo") for row in
                transcript_rows(extra=[attachment("instructions", files=self.USER_FILE)])]
        with tempfile.TemporaryDirectory() as tmp:
            got = self.fetched(tmp, {"cse_a": {"teleport-events": rows}}, [{"id": "cse_a", "environment_kind": "anthropic_cloud"}])
        self.assertEqual(got[("cse_a", "cloud-other")]["stores"], {"user_claude_md": ["loaded"]})
        self.assertEqual(got[("cse_a", "cloud-other")]["flags"], [])

    def test_start_folder_and_clones_outside_it_are_flagged(self) -> None:
        def init(cwd: str) -> dict[str, Any]:
            return {"type": "system", "subtype": "init", "cwd": cwd}

        def bash(command: str) -> dict[str, Any]:
            return tool_use("Bash", {"command": command})

        sessions = {
            # no start folder: any clone is outside it
            "cse_empty": [init(""), bash("cd /tmp && git clone https://example.com/a.git")],
            # absolute target outside the start folder
            "cse_out": [init("/home/user"), bash("git clone --depth 1 -b main https://example.com/a.git /home/claude/a")],
            # inside the start folder, or a relative target: not flagged
            "cse_in": [init("/home/user"), bash("git clone https://example.com/a.git /home/user/a && git clone x.git b"),
                       bash("git clone https://example.com/b.git")],
            # a prefix of the start folder's name is not inside it
            "cse_prefix": [init("/home/user"), bash("git clone https://example.com/a.git /home/user2/a")],
            # no init event: the start folder is unknown, so nothing is flagged
            "cse_none": [bash("git clone https://example.com/a.git /home/claude/a")],
            # a start folder of "/" holds every absolute path
            "cse_root": [init("/"), bash("git clone https://example.com/a.git /work/a")],
        }
        with tempfile.TemporaryDirectory() as tmp:
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [{"id": sid, "environment_kind": "ccs"} for sid in sessions])
            for sid, rows in sessions.items():
                # past the head lines, so the line filter has to let these through
                write_jsonl(os.path.join(tmp, "transcripts", sid + ".jsonl"), [{"type": "user"}] * 45 + rows)
            records = om.collect([], None, listing, timezone.utc, cloud_transcripts=os.path.join(tmp, "transcripts"))
        flags = {r["session_id"]: {f for f in r["flags"] if f in ("no_start_folder", "repo_clone_outside_start_folder")}
                 for r in records}
        self.assertEqual(flags, {
            "cse_empty": {"no_start_folder", "repo_clone_outside_start_folder"},
            "cse_out": {"repo_clone_outside_start_folder"},
            "cse_in": set(), "cse_prefix": {"repo_clone_outside_start_folder"}, "cse_none": set(),
            "cse_root": set(),
        })

    def test_clone_targets_parses_the_shell_words(self) -> None:
        self.assertEqual(om.clone_targets("git clone -q --depth=1 https://example.com/a.git 'my dir'; ls"), ["my dir"])
        self.assertEqual(om.clone_targets("cd x&&git clone https://example.com/a.git|tee log"), [None])
        self.assertEqual(om.clone_targets("git clone --branch dev https://example.com/a.git"), [None])
        self.assertEqual(om.clone_targets("echo 'unbalanced"), [])
        self.assertEqual(om.clone_targets("git log"), [])

    def test_update_doc_rewrites_only_between_the_markers(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            doc = Path(tmp) / "page.md"
            doc.write_text("before\n" + om.TABLE_START + "\nold\n" + om.TABLE_END + "\nafter\n", encoding="utf-8")
            om.update_doc(doc, "| new |")
            om.update_doc(doc, "| new |")
            self.assertEqual(doc.read_text(encoding="utf-8"),
                             "before\n" + om.TABLE_START + "\n| new |\n" + om.TABLE_END + "\nafter\n")
            doc.write_text("no markers", encoding="utf-8")
            with self.assertRaises(SystemExit):
                om.update_doc(doc, "| new |")


class RedirectionTail(unittest.TestCase):
    """Redirections after a copy's destination are not arguments of the copy."""

    MEMORY = "/home/example/.claude/projects/-home-example-repo/memory/note.md"

    def test_a_destination_followed_by_redirections_is_a_write(self) -> None:
        for tail in ("", "\n", " ", " > out.log", " >out.log 2>>err.log", " &> all.log", " > a.log; echo done",
                     " | tee x", " && ls", " 2> err.log\necho next", " 2>&1", " > out.log 2>&1 | wc", " >&-"):
            with self.subTest(tail=tail):
                self.assertEqual(om.shell_accesses("cp draft.md " + self.MEMORY + tail)[0][1], "wrote")

    def test_a_path_with_another_argument_after_it_is_a_source(self) -> None:
        for tail in (" other.md", " > out.log other.md", " > a.log b.md | wc", " 2>&1 other.md"):
            with self.subTest(tail=tail):
                self.assertEqual(om.shell_accesses("cp " + self.MEMORY + tail)[0][1], "read")

    def test_a_long_run_of_redirection_like_text_is_walked_once(self) -> None:
        # a nested pattern once took four times as long for every two more repeats: seconds at 22, never at 5,000
        hostile = "cp a b >" + ">!" * 5000 + " x!" + "1" * 5000
        started = time.monotonic()
        om.shell_accesses(hostile)
        self.assertLess(time.monotonic() - started, 1.0)


class ShellAccesses(unittest.TestCase):
    """Only a known reader reads and only a known writer or a redirection writes."""

    FILE = "/mnt/project-files/x"

    def modes(self, command: str) -> set[str]:
        return {mode for path, mode, _ in om.shell_accesses(command) if path.startswith("/mnt/project-files")}

    def test_known_writers_and_redirections_write(self) -> None:
        for command in ("mkdir -p " + self.FILE, "touch " + self.FILE, "curl -sSL -o " + self.FILE + " https://example.com",
                        "wget --output-document=" + self.FILE + " https://example.com", "dd if=/dev/zero of=" + self.FILE,
                        "cp -t " + self.FILE + " a b", "cp --target-directory=" + self.FILE + " a b",
                        "echo hi>" + self.FILE, "cat <<\\EOF >" + self.FILE + "\nbody\nEOF", "ln -s a " + self.FILE):
            with self.subTest(command=command):
                self.assertEqual(self.modes(command), {"wrote"})

    def test_known_readers_read(self) -> None:
        for command in ("cd " + self.FILE + " && cat a.md", "wc -l < " + self.FILE, "for f in " + self.FILE + "/*; do cat $f; done",
                        "if [ -f " + self.FILE + " ]; then echo y; fi", "x=$(cat " + self.FILE + ")",
                        "$text = Get-Content " + self.FILE, "Select-String -Path " + self.FILE + " -Pattern a",
                        "python3 -V # don't\ncat " + self.FILE):
            with self.subTest(command=command):
                self.assertEqual(self.modes(command), {"read"})

    def test_anything_else_is_no_access(self) -> None:
        for command in ("OUT=" + self.FILE, "echo see " + self.FILE, "ls /tmp # note " + self.FILE,
                        "# note; cat " + self.FILE, "python3 gen.py --out " + self.FILE, "git add " + self.FILE,
                        "cat <<\\EOF >/tmp/x\n" + self.FILE + "\nEOF", "grep " + self.FILE + " docs/a.md",
                        "cat <<< " + self.FILE):
            with self.subTest(command=command):
                self.assertEqual(self.modes(command), set())

    def test_an_install_elsewhere_on_the_line_does_not_make_a_write(self) -> None:
        self.assertEqual(self.modes("npm install " + self.FILE + "/pkg.tgz"), set())
        self.assertEqual(self.modes("sudo install -m 600 a " + self.FILE), {"wrote"})

    def test_an_option_s_value_is_not_a_file_the_command_touches(self) -> None:
        for command in ("touch -r " + self.FILE + " a", "Set-Content -Path a.txt -Value " + self.FILE,
                        "Set-Content a.txt " + self.FILE, "New-Item -ItemType SymbolicLink -Path l -Target " + self.FILE,
                        "ln -s " + self.FILE, "rsync a b --exclude " + self.FILE, "grep -rn foo --include " + self.FILE + " .",
                        "grep -m 1 " + self.FILE + " docs/a.md", "grep -e " + self.FILE + " docs/a.md"):
            with self.subTest(command=command):
                self.assertEqual(self.modes(command), set())
        self.assertEqual(self.modes("Copy-Item -Destination D:/bk -Path " + self.FILE), {"read"})
        self.assertEqual(self.modes("Copy-Item -Path a -Destination " + self.FILE), {"wrote"})
        self.assertEqual(self.modes("rsync -t " + self.FILE + " b"), {"read"})
        self.assertEqual(self.modes("grep -m 1 foo " + self.FILE), {"read"})

    def test_a_wrapper_does_not_hide_the_command_it_runs(self) -> None:
        for command in ("timeout -k 1 5 cat ", "nohup cat ", "sudo -u bob cat ", "time -p cat ", "nice -n 5 cat ", "find -L "):
            with self.subTest(command=command):
                self.assertEqual(self.modes(command + self.FILE), {"read"})
        self.assertEqual(self.modes("command -v cat " + self.FILE), set())
        self.assertEqual(self.modes("echo hi >| " + self.FILE), {"wrote"})
        self.assertIn((self.FILE, "wrote", "hidden"), om.shell_accesses("echo hi 2>/dev/null >| " + self.FILE))

    def test_a_powershell_backslash_escapes_nothing(self) -> None:
        for between in ("; ", "\n"):
            command = "cd C:\\r\\" + between + "cat CLAUDE.md"
            self.assertIn(("C:/r/CLAUDE.md", "read", "", "", "r"),
                          om.shell_instruction_accesses(om.shell_text("PowerShell", command)))
        self.assertEqual(om.shell_text("Bash", "a\\ b"), "a\\ b")

    def test_a_relative_instruction_name_is_read_from_the_folder_the_command_moved_to(self) -> None:
        cases = [
            ("cd /repo/sub && cat CLAUDE.md", [("/repo/sub/CLAUDE.md", "read")]),
            ("cd ~/.claude; cat CLAUDE.md", [("~/.claude/CLAUDE.md", "read")]),
            ('D=/work/x; cd "$D"\nprintf x > t/CLAUDE.md', [("/work/x/t/CLAUDE.md", "wrote")]),
            ("cd /a/b; cd ..; cat ./AGENTS.md", [("/a/AGENTS.md", "read")]),
            ("cd /a/b\ncd c/d\ncat ../AGENTS.md", [("/a/b/c/AGENTS.md", "read")]),
            ("mkdir -p /a && cd /a && cat x/CLAUDE.md", [("/a/x/CLAUDE.md", "read")]),
            # a cd after && is taken to have run: in the records that is how a test project is built
            ("mkdir -p /a && cd /a\ncat CLAUDE.md", [("/a/CLAUDE.md", "read")]),
            ("cd /a && builtin cd /b && cat CLAUDE.md", [("/b/CLAUDE.md", "read")]),
            # above the home folder is nowhere this can name
            ("cd ~/..; cat example/.claude/CLAUDE.md", [("~/../example/.claude/CLAUDE.md", "read")]),
            # a subshell's cd ends with the subshell
            ("cd /a && (cd b && cat CLAUDE.md); cat AGENTS.md", [("/a/b/CLAUDE.md", "read"), ("/a/AGENTS.md", "read")]),
            ("x=$(cd /b && pwd); cat CLAUDE.md", [("CLAUDE.md", "read")]),
            ("x=`cd /b && pwd`; cat CLAUDE.md", [("CLAUDE.md", "read")]),
            # a path that says where it is needs no folder
            ("cd /a; cat /other/CLAUDE.md ~/r/AGENTS.md", [("/other/CLAUDE.md", "read"), ("~/r/AGENTS.md", "read")]),
            # from an unknown start a relative cd leads nowhere known
            ("cd sub && cat CLAUDE.md", [("CLAUDE.md", "read")]),
            # a cd that may not run, may fail unseen, or goes somewhere the command does not state
            *((command, [("CLAUDE.md", "read")]) for command in (
                "if [ -d /a ]; then cd /a; fi; cat CLAUDE.md",
                "for d in x y; do cd /a/$d; done; cat CLAUDE.md",
                "f() { cd /a; }; cat CLAUDE.md",
                "{ cd /a; }; cat CLAUDE.md",
                "case $1 in a) cd /a ;; esac\ncat CLAUDE.md",
                "true || cd /a; cat CLAUDE.md",
                "echo x | cd /a; cat CLAUDE.md",
                "cd /a | true; cat CLAUDE.md",
                "cd /a & cat CLAUDE.md",
                "cd /a; eval cd /b; cat CLAUDE.md",
                "cd /a 2>/dev/null; cat CLAUDE.md",
                "cd /a && cd - && cat CLAUDE.md",
                "cd /a; cd; cat CLAUDE.md",
                'cd /a; cd "$(git rev-parse --show-toplevel)"; cat CLAUDE.md',
                "cd /a; cd $WHERE; cat CLAUDE.md",
                "cd /a; cd /b/*/c; cat CLAUDE.md",
                "cd /a; cd '$HOME/x'; cat CLAUDE.md",
                "pushd /a; cat CLAUDE.md",
                "cd /a; popd; cat CLAUDE.md",
            )),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                self.assertEqual([access[:2] for access in om.shell_instruction_accesses(command)], expected)

    def test_only_sed_in_place_edits_a_file_that_is_already_there(self) -> None:
        cases = [
            ("sed -i 's/a/b/' CLAUDE.md", [("wrote", "edit")]),
            ("sed -n 1,5p CLAUDE.md > AGENTS.md", [("wrote", "redirect"), ("read", "")]),
            ("sed -i 's/a/b/' x.md > CLAUDE.md", [("wrote", "redirect")]),
            ("echo hi > CLAUDE.md", [("wrote", "redirect")]),
            # an append makes the file when it is not there
            ("echo hi >> CLAUDE.md", [("wrote", "redirect")]),
            ("echo hi | tee -a CLAUDE.md", [("wrote", "")]),
            ("cp a.md CLAUDE.md; touch CLAUDE.md", [("wrote", "")] * 2),
        ]
        for command, expected in cases:
            with self.subTest(command=command):
                self.assertEqual([access[1::2] for access in om.shell_instruction_accesses(command)], expected)

    def test_taking_an_instruction_file_away_is_not_a_write_of_it(self) -> None:
        for command in ("rm CLAUDE.md README.md index.ts", "rm -f /home/example/repo/AGENTS.md; unlink CLAUDE.local.md",
                        "cd /home/example/repo && rm AGENTS.md"):
            with self.subTest(command=command):
                self.assertEqual(om.shell_instruction_accesses(command), [])
        self.assertEqual(om.shell_instruction_accesses(om.shell_text("PowerShell", "Remove-Item C:\\r\\CLAUDE.md")), [])
        # moving it aside reads it, and moving it back writes it
        self.assertEqual([access[:2] for access in om.shell_instruction_accesses("mv CLAUDE.md x.bak; mv x.bak CLAUDE.md")],
                         [("CLAUDE.md", "read"), ("CLAUDE.md", "wrote")])

    def test_hook_output_cut_short_counts_only_when_it_names_context(self) -> None:
        self.assertEqual(om.model_visible('{"systemMessage": "CLAUDE.md is lo', cut=True), "")
        context = '{"hookSpecificOutput": {"additionalContext": "rules'
        self.assertEqual(om.model_visible(context, cut=True), context)
        self.assertEqual(om.model_visible("plain", cut=True), "plain")


class FoundInReview(unittest.TestCase):
    """Inputs that once marked a store that was not reached, or missed one that was."""

    def scan(self, rows: list[dict[str, Any]]) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "-home-example-repo", SESSION + ".jsonl")
            write_jsonl(path, rows)
            return om.scan_transcript((path, "wsl")).as_dict(timezone.utc)

    def test_a_memory_folder_comes_from_the_call_s_path_never_its_content_or_query(self) -> None:
        rec = self.scan(transcript_rows(extra=[
            tool_use("mcp__memory__memory_write", {"path": "/channel_private/a.md", "content": "moved from /account/a.md"}),
            tool_use("mcp__memory__memory_search", {"query": "what is in /account/a.md", "path_prefix": "/channel_public/"}),
        ]))
        self.assertEqual(rec["stores"], {"memory_tool_channel_private": ["wrote"], "memory_tool_channel_public": ["read"]})

    def test_forget_is_not_a_read(self) -> None:
        rec = self.scan(transcript_rows(extra=[tool_use("mcp__example__forget_memory", {"id": 1})]))
        self.assertEqual(rec["stores"], {"memory_tool_other_server": ["wrote"]})

    def test_a_name_filter_does_not_read_an_instruction_file(self) -> None:
        rec = self.scan(transcript_rows(extra=[
            tool_use("Glob", {"pattern": "**/CLAUDE.md"}),
            tool_use("Grep", {"pattern": "x", "glob": "!**/CLAUDE.md"}),
            tool_use("Glob", {"pattern": "/home/example/repo/AGENTS.md"}),
        ]))
        self.assertEqual(rec["stores"], {})
        rec = self.scan(transcript_rows(extra=[tool_use("Grep", {"pattern": "x", "path": "/home/example/repo/CLAUDE.md"})]))
        self.assertEqual(rec["stores"], {"project_claude_md": ["read"]})

    def test_hook_output_shown_to_the_user_is_not_context(self) -> None:
        for row in (attachment("hook_success", hookEvent="SessionStart", stdout='{"suppressOutput": true}\n', content=""),
                    attachment("hook_success", hookEvent="SessionStart", stdout='{"systemMessage": "CLAUDE.md is long"}'),
                    attachment("hook_system_message", hookEvent="SessionStart", content="CLAUDE.md is long"),
                    {"type": "system", "subtype": "hook_response", "hook_event": "SessionStart",
                     "stdout": '{"systemMessage": "CLAUDE.md is long"}', "output": ""}):
            with self.subTest(row=row):
                self.assertEqual(self.scan(transcript_rows(extra=[row]))["stores"], {})
        answer = json.dumps({"systemMessage": "x", "hookSpecificOutput": {"additionalContext": "read CLAUDE.md"}})
        rec = self.scan(transcript_rows(extra=[attachment("hook_success", hookEvent="SessionStart", stdout=answer)]))
        self.assertEqual(sorted(rec["stores"]), ["session_start_hook_context", "session_start_hook_names_claude_md"])

    def test_a_nested_rules_file_is_a_rule(self) -> None:
        row = attachment("nested_memory", path="/home/example/repo/.claude/rules/py.md", content="x")
        self.assertEqual(self.scan(transcript_rows(extra=[row]))["stores"], {"claude_rules": ["loaded"]})

    def test_a_windows_rules_read_past_the_head_is_parsed(self) -> None:
        filler = [{"type": "progress", "n": i} for i in range(om._HEAD_LINES + 5)]
        call = tool_use("Read", {"file_path": "C:\\Users\\example\\repo\\.claude\\rules\\a.md"})
        rec = self.scan(transcript_rows(extra=filler + [call]))
        self.assertEqual(rec["stores"], {"claude_rules": ["read"]})

    def test_an_extract_without_results_does_not_override_the_transcript_s_failure(self) -> None:
        meta = {"tags": ["hearth-thread"], "origin_kind": "claude-in-hearth", "environment_kind": "anthropic_cloud"}
        call = {"file_path": "/mnt/project-files/x"}
        with tempfile.TemporaryDirectory() as tmp:
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [dict(meta, id="cse_01EXAMPLE")])
            write_jsonl(os.path.join(tmp, "events", "cse_01EXAMPLE.jsonl"), [
                {"k": "t", "id": "t1", "name": "Read", "inp": call},
                {"k": "h", "type": "hook_success", "event": "SessionStart", "out": "hello"}])
            write_jsonl(os.path.join(tmp, "transcripts", "cse_01EXAMPLE.jsonl"), [
                transcript_rows()[0], tool_use("Read", call, "t1"), tool_result("t1", "denied", is_error=True)])
            records = om.collect([], os.path.join(tmp, "events"), listing, timezone.utc,
                                 cloud_transcripts=os.path.join(tmp, "transcripts"))
        self.assertEqual([r["stores"] for r in records], [{"session_start_hook_context": ["loaded"]}])

    def test_a_failed_chat_or_export_call_is_not_counted(self) -> None:
        blocks = [{"type": "tool_use", "id": "a", "name": "memory_read", "input": {}},
                  {"type": "tool_result", "tool_use_id": "a", "is_error": True, "content": "no"},
                  {"type": "tool_use", "id": "b", "name": "memory_write", "input": {}},
                  {"type": "tool_result", "tool_use_id": "b", "is_error": False, "content": "ok"}]
        chat = om.scan_conversation({"uuid": "conv", "chat_messages": [{"content": blocks}]})
        self.assertEqual(dict(chat.stores), {"chat_memory_files": {"wrote"}})
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "channel_session_transcripts.json").write_text(json.dumps({"claude_code_cloud": [
                {"session_id": "cse_new", "role": "assistant", "content": [
                    {"type": "tool_use", "id": "a", "name": "mcp__hearthbot__read_memory", "input": "{}"}]},
                {"session_id": "cse_new", "role": "user", "content": [
                    {"type": "tool_result", "tool_use_id": "a", "is_error": True, "content": "no"}]}]}), encoding="utf-8")
            rec = om.scan_export_transcripts(Path(tmp))[0]
        self.assertEqual(dict(rec.stores), {})


class StrictMatching(unittest.TestCase):
    """A store is used when a tool call targets it and does not fail; text about a path is not a use."""

    MEMORY = "/home/example/.claude/projects/-home-example-repo/memory/note.md"

    def scan(self, extra: Sequence[dict[str, Any]], side: str = "wsl", head: dict[str, Any] | None = None) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "-home-example-repo", SESSION + ".jsonl")
            rows = transcript_rows(extra=extra)
            if head:
                rows = [dict(row, **head) for row in rows]
            write_jsonl(path, rows)
            return om.scan_transcript((path, side)).as_dict(timezone.utc)

    def test_a_path_inside_written_content_is_not_an_access(self) -> None:
        text = "see " + self.MEMORY + " and /mnt/project-files/log.md and /tmp/claude/memory/team/silo/a.md"
        rec = self.scan([
            tool_use("Write", {"file_path": "/home/example/repo/docs/notes.md", "content": text}),
            tool_use("Edit", {"file_path": "/home/example/repo/docs/notes.md", "old_string": "x", "new_string": text}),
            tool_use("Grep", {"pattern": "/mnt/project-files", "path": "/home/example/repo"}),
            tool_use("Bash", {"command": "cat > /home/example/repo/doc.md <<'EOF'\n" + text + "\nEOF"}),
            tool_use("Bash", {"command": "git commit -m \"explain /tmp/claude/memory/team and " + self.MEMORY + "\""}),
            tool_use("Bash", {"command": "echo 'notes on /mnt/project-files/log.md' | wc -c"}),
            # a program passed as a string: the quote opened lines before the path
            tool_use("Bash", {"command": "python3 -c \"\nimport re\nP = re.compile(r'/tmp/claude/memory/team(?:/|$)')\n"
                                         "print(open('/mnt/project-files/a.md').read())\n\""}),
            tool_use("Bash", {"command": "git commit -m \"docs\n\ncat CLAUDE.md shows the rules; see /mnt/project-files/x\""}),
        ])
        self.assertEqual(rec["stores"], {})

    def test_a_path_a_tool_targets_is_an_access(self) -> None:
        cases = [
            (tool_use("Bash", {"command": "ls /tmp/claude/memory/team/silo"}), "sandbox_team_memory", ["read"]),
            (tool_use("Bash", {"command": "cp notes.md /mnt/project-files/notes.md"}), "project_files", ["wrote"]),
            (tool_use("Bash", {"command": "cp /mnt/project-files/notes.md ."}), "project_files", ["read"]),
            (tool_use("Bash", {"command": "cat \"/mnt/project-files/a b.md\""}), "project_files", ["read"]),
            (tool_use("Bash", {"command": "rm /mnt/project-files/old.md"}), "project_files", ["wrote"]),
            (tool_use("Bash", {"command": "date | tee -a /mnt/project-files/log.md"}), "project_files", ["wrote"]),
            (tool_use("Bash", {"command": "grep -c x ~/.claude/projects/-home-example-repo/memory/MEMORY.md"}),
             "auto_memory_files", ["read"]),
            (tool_use("Glob", {"pattern": "*.md", "path": "/tmp/claude/memory/team"}), "sandbox_team_memory", ["read"]),
            (tool_use("Write", {"file_path": "C:\\Users\\example\\.claude\\projects\\D--repo\\memory\\a.md", "content": "x"}),
             "auto_memory_files", ["wrote"]),
        ]
        for row, store, modes in cases:
            self.assertEqual(self.scan([row])["stores"], {store: modes}, row)

    def test_a_memory_folder_set_somewhere_else_is_known_from_the_session_s_own_record(self) -> None:
        folder = "/home/example/repos/site/.claude/memory"
        loaded = attachment("instructions", files=[{"path": folder + "/MEMORY.md", "type": "AutoMem"}])
        calls = [tool_use("Write", {"file_path": folder + "/note.md", "content": "x"}),
                 tool_use("Bash", {"command": "cat " + folder + "/other.md"})]
        rec = self.scan([loaded] + calls)
        self.assertEqual(rec["stores"]["auto_memory_files"], ["read", "wrote"])
        # without the record the folder is only a folder of that name, and a sibling folder never counts
        self.assertNotIn("auto_memory_files", self.scan(calls)["stores"])
        beside = tool_use("Write", {"file_path": folder + "-notes/note.md", "content": "x"})
        self.assertNotIn("auto_memory_files", self.scan([loaded, beside])["stores"])

    def test_a_folder_that_only_looks_like_a_store_is_not_one(self) -> None:
        rec = self.scan([
            tool_use("Read", {"file_path": "/home/example/repo/tmp/claude/memory/team/a.md"}),
            tool_use("Read", {"file_path": "/home/example/repo/mnt/project-files/a.md"}),
            tool_use("Read", {"file_path": "/home/example/repo/memory/note.md"}),
            tool_use("Bash", {"command": "ls /mnt/project-files-old /tmp/claude/memory/teams"}),
        ])
        self.assertEqual(rec["stores"], {})

    def test_a_call_that_failed_is_not_counted(self) -> None:
        missing = "ls: cannot access '/mnt/project-files/': No such file or directory"
        rec = self.scan([
            tool_use("Bash", {"command": "ls /mnt/project-files/"}, "toolu_01"),
            tool_result("toolu_01", missing, is_error=True),
            # the shell went on, so the tool did not fail, but the path was not there
            tool_use("Bash", {"command": "ls /mnt/project-files/ 2>&1; echo done"}, "toolu_02"),
            tool_result("toolu_02", missing + "\ndone"),
            tool_use("Read", {"file_path": self.MEMORY}, "toolu_03"),
            tool_result("toolu_03", "File does not exist.", is_error=True),
        ])
        self.assertEqual(rec["stores"], {})

    def test_a_call_that_worked_or_has_no_result_is_counted(self) -> None:
        rec = self.scan([
            tool_use("Bash", {"command": "ls /mnt/project-files/"}, "toolu_01"),
            tool_result("toolu_01", "log.md\nnotes"),
            # no result in the file: nothing says it failed
            tool_use("Write", {"file_path": self.MEMORY, "content": "x"}, "toolu_02"),
        ])
        self.assertEqual(rec["stores"], {"auto_memory_files": ["wrote"], "project_files": ["read"]})

    def test_a_store_reported_missing_was_not_reached_by_the_calls_that_hid_their_errors(self) -> None:
        rec = self.scan([
            tool_use("Bash", {"command": "ls /mnt/project-files 2>/dev/null | head"}, "toolu_01"),
            tool_result("toolu_01", ""),
            tool_use("Bash", {"command": "ls -d /mnt/project-files/* 2>&1 | head"}, "toolu_02"),
            tool_result("toolu_02", "ls: cannot access '/mnt/project-files/*': No such file or directory"),
            # the project's own tool still reaches the files from this machine
            tool_use("mcp__hearthbot__read_project_file", {"path": "notes/a.md"}, "toolu_03"),
            tool_result("toolu_03", "saved"),
        ])
        self.assertEqual(rec["stores"], {"project_files": ["read"]})
        rec = self.scan([
            tool_use("Bash", {"command": "ls /mnt/project-files 2>/dev/null | head"}, "toolu_01"),
            tool_result("toolu_01", ""),
            tool_use("Bash", {"command": "ls /mnt/project-files/ /tmp/claude/memory/team"}, "toolu_02"),
            tool_result("toolu_02", "ls: cannot access '/mnt/project-files/': No such file or directory\n"
                                    "ls: cannot access '/tmp/claude/memory/team': No such file or directory", is_error=True),
        ])
        self.assertEqual(rec["stores"], {})
        # a missing file inside the store does not say the store is missing
        rec = self.scan([
            tool_use("Bash", {"command": "ls /mnt/project-files 2>/dev/null | head"}, "toolu_01"),
            tool_result("toolu_01", "notes"),
            tool_use("Bash", {"command": "cat /mnt/project-files/none.md"}, "toolu_02"),
            tool_result("toolu_02", "cat: /mnt/project-files/none.md: No such file or directory", is_error=True),
        ])
        self.assertEqual(rec["stores"], {"project_files": ["read"]})

    def test_a_probe_that_hides_its_errors_is_not_evidence_on_its_own(self) -> None:
        # among other commands, with its errors thrown away, nothing the call returns shows the folder was there
        probe = tool_use("Bash", {"command": "ls docs | head; ls /mnt/project-files 2>/dev/null | head"}, "toolu_01")
        rec = self.scan([probe, tool_result("toolu_01", "README.md")])
        self.assertEqual((rec["stores"], rec["flags"]), ({}, ["path_probe_unverified"]))
        # a bare existence test shows nothing either
        test = tool_use("Bash", {"command": "[ -d /tmp/claude/memory/team ] && echo yes"}, "toolu_02")
        self.assertEqual(self.scan([test, tool_result("toolu_02", "")])["stores"], {})
        # alone, a command that prints only what it read shows a read by printing anything
        alone = tool_use("Bash", {"command": "cat /mnt/project-files/notes.md 2>/dev/null | head -5"}, "toolu_03")
        self.assertEqual(self.scan([alone, tool_result("toolu_03", "# Notes")])["stores"], {"project_files": ["read"]})
        self.assertEqual(self.scan([alone, tool_result("toolu_03", "")])["stores"], {})
        counted = tool_use("Bash", {"command": "cat /mnt/project-files/notes.md 2>/dev/null | wc -l"}, "toolu_04")
        self.assertEqual(self.scan([counted, tool_result("toolu_04", "0")])["stores"], {})
        # errors thrown away by another command of the line do not hide this one's
        other = tool_use("Bash", {"command": "ls /mnt/project-files; ls /nowhere 2>/dev/null"}, "toolu_05")
        self.assertEqual(self.scan([other, tool_result("toolu_05", "notes.md")])["stores"], {"project_files": ["read"]})

    def test_a_hidden_probe_counts_once_the_session_shows_the_store_is_there(self) -> None:
        seen = [tool_use("Read", {"file_path": "/mnt/project-files/notes.md"}, "toolu_01"), tool_result("toolu_01", "text")]
        copy = [tool_use("Bash", {"command": "cd /tmp && cp out.md /mnt/project-files/ 2>/dev/null"}, "toolu_02"),
                tool_result("toolu_02", "")]
        self.assertEqual(self.scan(seen + copy)["stores"], {"project_files": ["read", "wrote"]})
        self.assertEqual(self.scan(copy)["stores"], {})
        # the project's own tool reaching the files does not show that the folder is on this machine
        tool = [tool_use("mcp__hearthbot__read_project_file", {"path": "notes.md"}, "toolu_03"), tool_result("toolu_03", "text")]
        self.assertEqual(self.scan(tool + copy)["stores"], {"project_files": ["read"]})
        # the harness's own record of the auto memory folder vouches for a probe of it
        folder = "/home/example/.claude/projects/-home-example-repo/memory"
        loaded = attachment("instructions", files=[{"path": folder + "/MEMORY.md", "type": "AutoMem"}])
        probe = tool_use("Bash", {"command": "cd /tmp; cat " + folder + "/note.md 2>/dev/null"})
        self.assertEqual(self.scan([loaded, probe])["stores"]["auto_memory_files"], ["read"])
        self.assertNotIn("auto_memory_files", self.scan([probe])["stores"])

    def test_an_instruction_file_read_with_its_errors_hidden_needs_the_same_proof(self) -> None:
        hidden = tool_use("Bash", {"command": "cd /tmp; cat /root/.claude/CLAUDE.md 2>/dev/null; cat AGENTS.md &>/dev/null"}, "toolu_01")
        self.assertEqual(self.scan([hidden, tool_result("toolu_01", "")])["stores"], {})
        alone = tool_use("Bash", {"command": "cat /root/.claude/CLAUDE.md 2>/dev/null | head -40"}, "toolu_02")
        self.assertEqual(self.scan([alone, tool_result("toolu_02", "# Rules")])["stores"], {"user_claude_md": ["read"]})
        self.assertEqual(self.scan([alone, tool_result("toolu_02", "")])["stores"], {})
        # a file the harness loaded is there, so a hidden read of it counts
        loaded = attachment("instructions", files=[{"path": "/root/.claude/CLAUDE.md", "type": "User"}])
        self.assertEqual(self.scan([loaded, hidden, tool_result("toolu_01", "")])["stores"],
                         {"user_claude_md": ["loaded", "read"]})
        merged = tool_use("Bash", {"command": "cd /tmp; cat AGENTS.md 2>&1 | head"}, "toolu_03")
        self.assertEqual(self.scan([merged, tool_result("toolu_03", "# Agents")])["stores"], {"project_agents_md": ["read"]})

    def test_a_missing_file_elsewhere_does_not_cancel_a_real_access(self) -> None:
        rec = self.scan([
            tool_use("Bash", {"command": "cat /mnt/project-files/log.md /home/example/none.txt"}, "toolu_01"),
            tool_result("toolu_01", "the log\ncat: /home/example/none.txt: No such file or directory"),
        ])
        self.assertEqual(rec["stores"], {"project_files": ["read"]})

    def test_a_result_far_into_the_file_is_still_matched_to_its_call(self) -> None:
        filler = [{"type": "progress", "n": i} for i in range(om._HEAD_LINES + 5)]
        rec = self.scan(filler + [
            tool_use("Bash", {"command": "ls /mnt/project-files/"}, "toolu_late"),
            tool_result("toolu_late", "denied", is_error=True),
        ])
        self.assertEqual(rec["stores"], {})

    def test_the_compact_extract_drops_failed_calls_and_reads_cut_inputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "events", "cse_01EXAMPLE.jsonl.gz")
            write_jsonl(path, [
                {"k": "t", "id": "t1", "name": "Bash", "inp": {"command": "ls /mnt/project-files"}},
                {"k": "r", "id": "t1", "err": True, "out": "ls: cannot access '/mnt/project-files': No such file or directory"},
                {"k": "t", "id": "t2", "name": "Read", "inp": {"file_path": "/tmp/claude/memory/team/silo/a.md"}},
                {"k": "r", "id": "t2", "err": False, "out": "x"},
                # a long input the extract stored as serialized text, cut before its end
                {"k": "t", "id": "t3", "name": "Write", "inp": {
                    "_keys": ["file_path", "content"],
                    "_s": "{\"file_path\": \"/tmp/claude/memory/team/silo/b.md\", \"content\": \"about /mnt/project-fi"}},
            ], compress=True)
            rec = om.scan_cloud_events((path, None))[0].as_dict(timezone.utc)
        self.assertEqual(rec["stores"], {"sandbox_team_memory": ["read", "wrote"]})

    def test_the_compact_extract_skips_a_compaction_summary(self) -> None:
        # The extract keeps a summary as a user event with no mark; its opening sentence tells it.
        summary = ("This session is being continued from a previous conversation that ran out of context. "
                   "<project-memory nonce=\"0123456789abcdef0123456789abcdef\">notes</project-memory> <routine-fire-payload>")
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "events", "cse_01EXAMPLE.jsonl")
            write_jsonl(path, [{"k": "u", "text": summary}])
            rec = om.scan_cloud_events((path, None))[0].as_dict(timezone.utc)
            self.assertEqual((rec["stores"], rec["flags"]), ({}, []))
            write_jsonl(path, [{"k": "u", "text": summary.split(". ", 1)[1]}])
            rec = om.scan_cloud_events((path, None))[0].as_dict(timezone.utc)
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_memory_block": ["loaded"]}, ["routine_fire_payload"]))

    def test_the_compact_extract_skips_a_subagent_s_user_text(self) -> None:
        block = "<project-memory nonce=\"0123456789abcdef0123456789abcdef\">notes</project-memory>"
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "events", "cse_01EXAMPLE.jsonl")
            write_jsonl(path, [{"k": "u", "sc": 1, "text": block}, {"k": "u", "text": block}])
            main, sub = (rec.as_dict(timezone.utc) for rec in om.scan_cloud_events((path, None)))
        self.assertEqual((main["stores"], sub["surface"], sub["stores"]), ({"project_memory_block": ["loaded"]}, "subagent", {}))

    def test_the_compact_extract_keeps_a_subagent_s_calls_apart(self) -> None:
        meta = {"tags": ["hearth-thread"], "origin_kind": "claude-in-hearth", "environment_kind": "anthropic_cloud"}
        with tempfile.TemporaryDirectory() as tmp:
            write_jsonl(os.path.join(tmp, "sessions_list.jsonl"), [dict(meta, id="cse_01EXAMPLE")])
            write_jsonl(os.path.join(tmp, "events", "cse_01EXAMPLE.jsonl"), [
                {"k": "t", "id": "t1", "sc": 1, "name": "Read", "inp": {"file_path": "/mnt/project-files/a.md"}},
                {"k": "r", "id": "t1", "sc": 1, "err": False, "out": "x"},
                {"k": "t", "id": "t2", "name": "Read", "inp": {"file_path": "/tmp/claude/memory/team/silo/a.md"}},
            ])
            records = om.collect([], os.path.join(tmp, "events"), os.path.join(tmp, "sessions_list.jsonl"), timezone.utc)
            # with the API transcript of the same session, each folds into the record of its own thread kind
            side = dict(transcript_rows()[0], isSidechain=True)
            write_jsonl(os.path.join(tmp, "transcripts", "cse_01EXAMPLE.jsonl"), [transcript_rows()[0], side])
            merged = om.collect([], os.path.join(tmp, "events"), os.path.join(tmp, "sessions_list.jsonl"), timezone.utc,
                                cloud_transcripts=os.path.join(tmp, "transcripts"))
        self.assertEqual({(r["source"], r["surface"], r["side"]): r["stores"] for r in records}, {
            ("cloud-extract", "project-thread", "cloud-sandbox"): {"sandbox_team_memory": ["read"]},
            ("cloud-extract-subagents", "subagent", "cloud-sandbox"): {"project_files": ["read"]}})
        self.assertEqual({(r["source"], r["surface"]): r["stores"] for r in merged}, {
            ("cloud-transcript", "project-thread"): {"sandbox_team_memory": ["read"]},
            ("cloud-subagents", "subagent"): {"project_files": ["read"]}})

    def test_a_shell_command_reads_or_writes_an_instruction_file_only_as_an_argument(self) -> None:
        cases = [
            ("cd /home/example/repo && cat CLAUDE.md; sed -n 1,80p AGENTS.md", {"project_agents_md": ["read"], "project_claude_md": ["read"]}),
            ("grep -rn graduat docs/*.md AGENTS.md README.md | head", {"project_agents_md": ["read"]}),
            # with its errors thrown away, output from several files does not say which of them were there
            ("grep -rn graduat docs/*.md AGENTS.md README.md 2>/dev/null | head", {}),
            ("cat ~/.claude/CLAUDE.md 2>/dev/null | head -300", {"user_claude_md": ["read"]}),
            ("echo '# rules' > CLAUDE.md && printf x >> ./sub/AGENTS.md", {"project_agents_md": ["wrote"], "project_claude_md": ["wrote"]}),
            ("sed -i 's/a/b/' AGENTS.md", {"project_agents_md": ["wrote"]}),
            ("cp AGENTS.md /tmp/x && cp /tmp/x CLAUDE.md", {"project_agents_md": ["read"], "project_claude_md": ["wrote"]}),
            ("cat > CLAUDE.md <<EOF\nsee AGENTS.md\nEOF", {"project_claude_md": ["wrote"]}),
            ("Get-Content C:\\Users\\example\\.claude\\CLAUDE.md", {"user_claude_md": ["read"]}),
            # a pattern, a commit message, a name passed to a command that does not read it
            ("grep -c \"AGENTS.md\" /opt/cli.js; grep -n CLAUDE.md -r scripts/", {}),
            ("git add CLAUDE.md && git commit -m \"edit CLAUDE.md\"; ls AGENTS.md; echo AGENTS.md", {}),
            ("git diff origin/main...HEAD -- AGENTS.md", {}),
            ("python3 - <<'P'\nopen('CLAUDE.md').read()\nP", {}),
        ]
        for command, want in cases:
            call = [tool_use("Bash", {"command": command}, "toolu_01"), tool_result("toolu_01", "some output")]
            self.assertEqual(self.scan(call)["stores"], want, command)

    def test_a_heredoc_cut_before_its_terminator_is_still_a_body(self) -> None:
        # The compact extract keeps the first few thousand characters of a command. A cut inside a
        # heredoc leaves no terminator line; the shell would read on to the end, and so does this.
        cases = [
            ("cat > /tmp/report.md <<'EOF'\nthe hook installed it -> /root/.claude/CLAUDE.md\nit also wrote > AGENTS.md", {}),
            ("python3 - <<'PY'\ntext = \"\"\"so the block lands in\n`<scratch>/CLAUDE.md` as a session gets it, then > /mnt/project-files/log.md", {}),
            ("cat > /tmp/a <<-EOF\n\tprose > AGENTS.md", {}),
            # the opening line still redirects the command
            ("cat > CLAUDE.md <<EOF\nsee > AGENTS.md", {"project_claude_md": ["wrote"]}),
            ("cat >> /mnt/project-files/log.md <<'EOF'\nnotes > ~/.claude/CLAUDE.md", {"project_files": ["wrote"]}),
            # a delimiter can hold a hyphen
            ("cat > /tmp/report.md <<'END-DOC'\nprose > AGENTS.md", {}),
            ("cat > /tmp/report.md <<'END-DOC'\nprose > AGENTS.md\nEND-DOC\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            # with its terminator, what follows the heredoc is read as before
            ("cat > /tmp/report.md <<'EOF'\nprose > AGENTS.md\nEOF\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            # a closed heredoc, then a cut one
            ("cat > /tmp/a <<A\nx\nA\ncat CLAUDE.md\ncat <<B\nprose > AGENTS.md", {"project_claude_md": ["read"]}),
            # the usual shape of a commit message or a pull request text: a heredoc inside "$( )"
            ("gh pr create --title t --body \"$(cat <<'EOF'\nprose > AGENTS.md\nsee ~/.claude/CLAUDE.md", {}),
            ("git commit -m \"$(cat <<EOF\nfix > CLAUDE.md\nand > /mnt/project-files/log.md", {}),
            ("echo $'it\\'s'\ncat > /tmp/r.md <<'E'\nprose > AGENTS.md", {}),
        ]
        for command, want in cases:
            with self.subTest(command=command):
                call = [tool_use("Bash", {"command": command}, "toolu_01"), tool_result("toolu_01", "some output")]
                self.assertEqual(self.scan(call)["stores"], want)

    def test_only_a_heredoc_the_shell_would_open_hides_what_follows(self) -> None:
        # "<<" and a word also stand in arithmetic, in a quoted program or sentence and in a comment.
        # None of those opens a heredoc, so with no terminator after it the commands that follow still count.
        cases = [
            ("echo $(( 1 << n ))\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            ("(( flags = 1 << shift ))\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            ("python3 -c \"print(1 << n)\nprint(2)\"\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            ("echo \"use cat <<EOF here\"\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            ("echo 'x <<EOF'\ncat ~/.claude/CLAUDE.md", {"user_claude_md": ["read"]}),
            ("# write it with <<EOF later\necho hi > AGENTS.md", {"project_agents_md": ["wrote"]}),
            # an apostrophe in a comment opens no quote: the cut heredoc after it is still a body
            ("# don't skip this\ncat > /tmp/r.md <<'E'\nprose > AGENTS.md", {}),
            # a cut heredoc after a quoted "<<" is still a body
            ("echo \"x <<EOF\"\ncat > /tmp/r.md <<'E'\nprose > AGENTS.md", {}),
            # arithmetic over several lines, and in its older spelling
            ("echo $((\n 1 << n\n))\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            ("echo $[1<<n]\ncat CLAUDE.md", {"project_claude_md": ["read"]}),
            # two heredocs opened on one line both close: what follows them is read
            ("cat > /tmp/a <<'A' && python3 - <<'B'\nx > AGENTS.md\nA\nopen('CLAUDE.md')\nB\ncat ~/.claude/CLAUDE.md", {"user_claude_md": ["read"]}),
        ]
        for command, want in cases:
            with self.subTest(command=command):
                call = [tool_use("Bash", {"command": command}, "toolu_01"), tool_result("toolu_01", "some output")]
                self.assertEqual(self.scan(call)["stores"], want)

    def test_a_variable_the_command_opens_by_setting_to_one_path_is_followed(self) -> None:
        read, wrote = {"project_claude_md": ["read"]}, {"project_claude_md": ["wrote"]}
        f, to_d = "F=/repo/CLAUDE.md", "echo hi > $D/CLAUDE.md"
        cases = [
            (f + '; cat "$F"', read),
            ("# look\n" + f + "\ncat ${F}", read),
            (f + "\nsed -n '1,50p' \"$F\"", read),
            ("cd /tmp; D='/repo' && echo hi > \"$D/CLAUDE.md\"", wrote),
            ("set -e\nexport D=/repo\n" + to_d, wrote),
            ("F=$HOME/.claude/CLAUDE.md; cat $F", {"user_claude_md": ["read"]}),
            ("L=/mnt/project-files/log.md; echo hi >> $L", {"project_files": ["wrote"]}),
            # a value the command does not state could be anything
            *((value + "; " + to_d, {}) for value in (
                "D=$(mktemp -d)", 'D="$(mktemp -d)"', "D=`mktemp -d`", "D=/repo/`date +%F`", "D=$X/sub", "true",
                "D=/repo; D=$(mktemp -d)", 'D=/repo; export "D=$(mktemp -d)"', 'D=/repo; eval "D=/tmp/y"',
                "D=/repo; . ./env.sh", "D=/repo; read -r <&3 D", "D=/repo; D[0]=/tmp/x")),
            ("export HOME=$(mktemp -d); D=$HOME/.claude; echo hi > $D/CLAUDE.md", {}),
            ("D=$HOME/.claude; export HOME=$(mktemp -d); echo hi > $D/CLAUDE.md", {}),
            ("export HOME=/tmp/h; F=~/.claude/CLAUDE.md; echo hi > $F", {}),
            ("D=/repo; if [ -f env.sh ]; then . ./env.sh; fi; " + to_d, {}),
            ("D=/repo; { . ./env.sh; }; " + to_d, {}),
            ("cd $P; P=/mnt/project-files; ls x", {}),
            # an assignment that may not reach the word that uses it
            *((before + "\n" + to_d, {}) for before in (
                "(export D=/repo; make)", "x=$(D=/repo; ls $D)", "echo a | D=/repo", "D=/repo &",
                "setup() {\nlocal D=/repo\nls $D\n}", "if [ -d /nope ]; then\nD=/repo\nfi",
                "[ -d /nope ] && D=/repo", "cd /nope && D=/repo", "D=/repo true")),
            (f + "; for F in a b; do cat $F; done", {}),
            (f + "; while getopts 'f:' F; do cat $F; done", {}),
            ("cat $F; " + f, {}),
            (f + " cat $F", {}),
            # quotes that keep the text as it is
            (f + "; cat '$F'", {}),
            ("F='$HOME/.claude/CLAUDE.md'; cat \"$F\"", {}),
            ('F="~/.claude/CLAUDE.md"; cat "$F"', {}),
            # text to search for, a label, an option, a list: not a file the command touches
            (f + '; grep -F "$F" notes.txt', {}),
            (f + '; grep -rnA 3 "$F" docs', {}),
            (f + '; diff --label "$F" x y', {}),
            ('O="--exclude=docs/CLAUDE.md"; grep -rn z $O docs', {}),
            ('F="/repo/README.md /root/.claude/CLAUDE.md"; cat $F', {}),
            (f + "; echo $F", {}),
            (f + "; cat $FILE", {}),
        ]
        for command, want in cases:
            call = [tool_use("Bash", {"command": command}, "toolu_01"), tool_result("toolu_01", "some output")]
            self.assertEqual(self.scan(call)["stores"], want, command)

    def test_the_text_a_fixed_string_grep_looks_for_is_not_a_read(self) -> None:
        for option in ("-F", "-E"):
            call = [tool_use("Bash", {"command": f"grep -rn {option} /mnt/project-files src"}, "toolu_01"),
                    tool_result("toolu_01", "some output")]
            self.assertEqual(self.scan(call)["stores"], {}, option)

    def test_shell_context_tells_code_from_quotes_comments_and_arithmetic(self) -> None:
        code = [
            "(( x )); cat <<E", "( (cd x); cat <<E", "# don't\ncat <<E", "f() { cat <<E", "case $x in a) cat <<E",
            "for ((i=0; i<3; i++)); do cat <<E", "echo \\\" ; cat <<E", "diff <(cat a) <(cat <<E", "echo $'it\\'s'; cat <<E",
            # a command substitution is code again, also inside a double-quoted string
            "git commit -m \"$(cat <<E", "x=\"$(printf '%s' \"$(cat <<E", "echo `cat <<E", "echo \"`cat <<E",
        ]
        not_code = [
            "bash -c 'cat <<E", "echo \"a <<E", "echo 'a' \"b\" 'c <<E", "# x <<E", "echo $((\n1 <<E", "echo \"$((1 <<E", "echo $[1 <<E",
            # "((" straight after a reserved word is arithmetic too
            "while((x=1 <<E", "for((i=1 <<E", "if((1 <<E",
        ]
        for text in code:
            self.assertIn(om.shell_context(text, text.index("<<E")), ("", "$(", "(", "`"), text)
        for text in not_code:
            self.assertNotIn(om.shell_context(text, text.index("<<E")), ("", "$(", "(", "`"), text)

    def test_a_command_is_scanned_once_however_many_openers_it_quotes(self) -> None:
        # A quoted text can hold any number of "<<word" lines. Each is asked about, in one pass over the command.
        command = "echo \"" + "".join(f"line <<W{n}\n" for n in range(300)) + "\"\ncat CLAUDE.md"
        calls: list[int] = []
        real = om.shell_contexts

        def counting(text: str, stops: Sequence[int]) -> list[str]:
            calls.append(len(stops))
            return real(text, stops)

        om.shell_contexts = counting
        try:
            self.assertEqual(om.without_heredoc_bodies(command), command)
        finally:
            om.shell_contexts = real
        self.assertEqual(calls, [300])

    def test_a_user_file_reached_through_cd_is_the_user_file(self) -> None:
        rec = self.scan([tool_use("Bash", {"command": "cd /home/example/.claude && wc -c CLAUDE.md && echo x >> AGENTS.md"})])
        self.assertEqual(rec["stores"], {"user_claude_md": ["read"], "user_agents_md": ["wrote"]})

    def test_a_file_the_session_made_in_a_temp_folder_is_a_stand_in(self) -> None:
        scratch = "/tmp/claude-1000/-home-example-repo/" + SESSION + "/scratchpad"
        cases = [
            [tool_use("Bash", {"command": "mkdir -p /tmp/fix/proj && printf 'The magic word is X.' > /tmp/fix/proj/CLAUDE.md"})],
            # reading it back, or editing it after, is still the session's own stand-in
            [tool_use("Write", {"file_path": "/tmp/fix/CLAUDE.md", "content": "x"}),
             tool_use("Bash", {"command": "cat /tmp/fix/CLAUDE.md"}),
             tool_use("Read", {"file_path": "/tmp/fix/./CLAUDE.md"}),
             tool_use("Edit", {"file_path": "/tmp/fix/CLAUDE.md", "old_string": "x", "new_string": "y"}),
             tool_use("Bash", {"command": "sed -i s/y/z/ /tmp/fix/CLAUDE.md"})],
            # a test project in the scratch folder, named through a variable and through cd
            [tool_use("Bash", {"command": "S=" + scratch + "; mkdir -p $S/t1 && cd $S/t1 && printf '@AGENTS.md' > CLAUDE.md"
                                          " && printf y > AGENTS.md && claude -p hi; cat CLAUDE.md"})],
            [tool_use("Bash", {"command": 'SP="' + scratch + '"; cd "$SP"\nmkdir -p h1; echo x > h1/CLAUDE.md\n(cd h1 && cat CLAUDE.md)'})],
            # a stand-in home, and one of the other files of a project
            [tool_use("Bash", {"command": "mkdir -p /tmp/fauxhome/.claude; echo x > /tmp/fauxhome/.claude/CLAUDE.md; "
                                          "HOME=/tmp/fauxhome python3 -m unittest"})],
            [tool_use("Bash", {"command": "echo x > /tmp/p/CLAUDE.local.md; cat /tmp/p/CLAUDE.local.md"})],
            [tool_use("Write", {"file_path": "/tmp/p/.claude/rules/a.md", "content": "x"})],
            # the other temp folders
            [tool_use("Bash", {"command": "cp /home/example/repo/notes.md /var/folders/ab/T/x/AGENTS.md"})],
            [tool_use("Bash", {"command": "echo y > /home/example/.claude/jobs/ab12cd34/tmp/w/AGENTS.md"})],
            [tool_use("Write", {"file_path": "C:\\Users\\example\\AppData\\Local\\Temp\\t\\CLAUDE.md", "content": "x"})],
            [tool_use("PowerShell", {"command": "cd C:\\Users\\example\\AppData\\Local\\Temp\\t; 'x' > CLAUDE.md"})],
            [tool_use("Bash", {"command": "echo x > /private/tmp/p/CLAUDE.md"})],
            [tool_use("Bash", {"command": "echo x > /dev/shm/p/AGENTS.md"})],
            # Windows and macOS do not tell upper case from lower: this is one file
            [tool_use("Write", {"file_path": "C:\\Users\\example\\AppData\\Local\\Temp\\t\\CLAUDE.md", "content": "x"}),
             tool_use("Read", {"file_path": "c:\\users\\example\\appdata\\local\\temp\\t\\CLAUDE.md"})],
            # an append makes the file when it is not there, and so does one after a removal
            [tool_use("Bash", {"command": "mkdir -p /tmp/fix/h1 && echo '# rule' >> /tmp/fix/h1/AGENTS.md"}),
             tool_use("Bash", {"command": "cat /tmp/fix/h1/AGENTS.md"})],
            [tool_use("Bash", {"command": "rm -f /tmp/fix/CLAUDE.md"}),
             tool_use("Bash", {"command": "echo x > /tmp/fix/CLAUDE.md && cat /tmp/fix/CLAUDE.md"})],
            # with results: the write settles, and the file is still the session's own
            [tool_use("Bash", {"command": "echo x > /tmp/fix/CLAUDE.md"}, "toolu_01"), tool_result("toolu_01", ""),
             tool_use("Edit", {"file_path": "/tmp/fix/CLAUDE.md", "old_string": "x", "new_string": "y"}, "toolu_02"),
             tool_result("toolu_02", "ok")],
            # the file was not there: the read failed, and then the session made it
            [tool_use("Bash", {"command": "cat /tmp/fix/CLAUDE.md"}, "toolu_01"),
             tool_result("toolu_01", "cat: /tmp/fix/CLAUDE.md: No such file or directory", is_error=True),
             tool_use("Bash", {"command": "echo x > /tmp/fix/CLAUDE.md"}, "toolu_02"), tool_result("toolu_02", ""),
             tool_use("Bash", {"command": "cat /tmp/fix/CLAUDE.md"}, "toolu_03"), tool_result("toolu_03", "x")],
            # the order of the calls decides, not the order their results arrive in
            [tool_use("Write", {"file_path": "/tmp/fix/CLAUDE.md", "content": "x"}, "toolu_01"),
             tool_use("Read", {"file_path": "/tmp/fix/CLAUDE.md"}, "toolu_02"),
             tool_result("toolu_02", "x"), tool_result("toolu_01", "ok")],
        ]
        for extra in cases:
            with self.subTest(extra=extra):
                rec = self.scan(extra)
                self.assertEqual((rec["stores"], rec["flags"]), ({}, ["made_in_temp_folder"]))

    def test_a_file_that_was_already_in_a_temp_folder_is_a_repository_s(self) -> None:
        read, both = {"project_agents_md": ["read"]}, {"project_agents_md": ["read", "wrote"]}
        cases = [
            ([tool_use("Bash", {"command": "cd /tmp && git clone -q https://example.com/r.git r && cat r/AGENTS.md"})], read),
            ([tool_use("Read", {"file_path": "/tmp/r/AGENTS.md"}),
              tool_use("Edit", {"file_path": "/tmp/r/AGENTS.md", "old_string": "a", "new_string": "b"})], both),
            ([tool_use("Bash", {"command": "grep -n Repo /tmp/r/AGENTS.md"}),
              tool_use("Bash", {"command": "cd /tmp/r && bash build.sh > AGENTS.md"})], both),
            # an edit in place needs a file that is there
            ([tool_use("Bash", {"command": "cd /tmp/r && sed -i 's/a/b/' AGENTS.md"})], {"project_agents_md": ["wrote"]}),
            ([tool_use("Edit", {"file_path": "/tmp/r/AGENTS.md", "old_string": "a", "new_string": "b"})],
             {"project_agents_md": ["wrote"]}),
            # each file on its own: one found beside one made
            ([tool_use("Bash", {"command": "cd /tmp/r && cat AGENTS.md && echo x > sub/AGENTS.md && cat sub/AGENTS.md"})], read),
        ]
        for extra, stores in cases:
            with self.subTest(extra=extra):
                rec = self.scan(extra)
                self.assertEqual(rec["stores"], stores)
                self.assertEqual(rec["flags"], ["made_in_temp_folder"] if "sub/AGENTS.md" in str(extra) else [])

    def test_a_failed_shell_command_may_still_have_made_the_file(self) -> None:
        home = "/tmp/claude-0/sp/home/.claude/CLAUDE.md"
        # the script failed after it wrote the file: the write is not counted, and the later read finds the session's own file
        made = [tool_use("Bash", {"command": "set -e\nprintf 'stand-in' > " + home + "\npython3 check.py"}, "toolu_01"),
                tool_result("toolu_01", "Traceback (most recent call last): ...", is_error=True),
                tool_use("Bash", {"command": "cat " + home}, "toolu_02"), tool_result("toolu_02", "stand-in")]
        rec = self.scan(made)
        self.assertEqual((rec["stores"], rec["flags"]), ({}, ["made_in_temp_folder"]))
        # with nothing done to the file afterwards there is nothing to flag
        rec = self.scan(made[:2])
        self.assertEqual((rec["stores"], rec["flags"]), ({}, []))
        # a command that could not write it made nothing
        rec = self.scan([tool_use("Bash", {"command": "echo x > /tmp/r/AGENTS.md"}, "toolu_01"),
                         tool_result("toolu_01", "bash: /tmp/r/AGENTS.md: No such file or directory", is_error=True),
                         tool_use("Bash", {"command": "git clone -q https://example.com/r.git /tmp/r && cat /tmp/r/AGENTS.md"},
                                  "toolu_02"), tool_result("toolu_02", "# Repo")])
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_agents_md": ["read"]}, []))
        # the Write tool refuses a file it has not read: the file was there
        rec = self.scan([tool_use("Write", {"file_path": "/tmp/r/AGENTS.md", "content": "x"}, "toolu_01"),
                         tool_result("toolu_01", "File has not been read yet. Read it first before writing to it.", is_error=True),
                         tool_use("Read", {"file_path": "/tmp/r/AGENTS.md"}, "toolu_02"), tool_result("toolu_02", "# Repo"),
                         tool_use("Write", {"file_path": "/tmp/r/AGENTS.md", "content": "x"}, "toolu_03"),
                         tool_result("toolu_03", "ok")])
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_agents_md": ["read", "wrote"]}, []))
        # a command that read the file before it wrote it found it there, failed or not
        rec = self.scan([tool_use("Bash", {"command": "cat /tmp/r/AGENTS.md; python3 gen.py > /tmp/r/AGENTS.md"}, "toolu_01"),
                         tool_result("toolu_01", "# Repo\nTraceback (most recent call last): ...", is_error=True),
                         tool_use("Read", {"file_path": "/tmp/r/AGENTS.md"}, "toolu_02"), tool_result("toolu_02", "# Repo")])
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_agents_md": ["read"]}, []))
        # only a redirect makes its file whatever the command does: a copy that failed wrote nothing
        rec = self.scan([tool_use("Bash", {"command": "cp /home/example/none.md /tmp/r/AGENTS.md"}, "toolu_01"),
                         tool_result("toolu_01", "cp: cannot stat '/home/example/none.md': No such file or directory", is_error=True),
                         tool_use("Read", {"file_path": "/tmp/r/AGENTS.md"}, "toolu_02"), tool_result("toolu_02", "# Repo")])
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_agents_md": ["read"]}, []))

    def test_a_cd_the_result_shows_failing_takes_its_names_with_it(self) -> None:
        command = "cd /home/example/.claude; cat CLAUDE.md; cat /home/example/repo/AGENTS.md"
        for error in ("/bin/bash: line 1: cd: /home/example/.claude: No such file or directory",
                      "cd: no such file or directory: /home/example/.claude",
                      "cd: string not in pwd: /home/example/.claude",
                      "sh: 1: cd: can't cd to /home/example/.claude",
                      "cd: The directory '/home/example/.claude' does not exist",
                      "Set-Location : Cannot find path '/home/example/.claude' because it does not\nexist."):
            with self.subTest(error=error):
                rec = self.scan([tool_use("Bash", {"command": command}, "toolu_01"),
                                 tool_result("toolu_01", error + "\n# notes\n# Repo")])
                # the file named by its whole path was read wherever the command stood
                self.assertEqual(rec["stores"], {"project_agents_md": ["read"]})
        rec = self.scan([tool_use("Bash", {"command": command}, "toolu_01"), tool_result("toolu_01", "# notes\n# Repo")])
        self.assertEqual(rec["stores"], {"project_agents_md": ["read"], "user_claude_md": ["read"]})
        # the result came before its call: the line that shows the cd failing is kept for it
        rec = self.scan([tool_result("toolu_01", "sh: 1: cd: can't cd to /home/example/.claude\n# Repo"),
                         tool_use("Bash", {"command": command}, "toolu_01")])
        self.assertEqual(rec["stores"], {"project_agents_md": ["read"]})

    def test_a_cd_that_failed_takes_only_the_names_that_rested_on_it(self) -> None:
        cases = [
            # the read happened in the first folder; the cd that failed came after it
            ("cd /home/example/.claude && cat CLAUDE.md; cd /nope", "# notes\nbash: line 1: cd: /nope: No such file or directory"),
            # a line of the file's own text, and a step of a build, that only look like a cd failing
            ("cd /home/example/.claude && cat CLAUDE.md", "If cd: fails with Permission denied, check the mount."),
            ("cd /home/example/.claude && make && cat CLAUDE.md", "/bin/sh: 1: cd: can't cd to build\n# notes"),
        ]
        for command, output in cases:
            with self.subTest(command=command):
                rec = self.scan([tool_use("Bash", {"command": command}, "toolu_01"), tool_result("toolu_01", output)])
                self.assertEqual(rec["stores"], {"user_claude_md": ["read"]})
        # a cd to the root folder cannot fail
        rec = self.scan([tool_use("Bash", {"command": "cd / && cat CLAUDE.md; cd nope"}, "toolu_01"),
                         tool_result("toolu_01", "# notes\nbash: line 1: cd: nope: No such file or directory")])
        self.assertEqual(rec["stores"], {"project_claude_md": ["read"]})

    def test_a_path_that_climbs_out_of_a_temp_folder_is_not_in_it(self) -> None:
        rec = self.scan([tool_use("Write", {"file_path": "/tmp/../home/example/repo/CLAUDE.md", "content": "x"})])
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_claude_md": ["wrote"]}, []))

    def test_what_an_earlier_machine_made_says_nothing_of_this_one_s_files(self) -> None:
        # the cloud phase wrote a file in its own /tmp, before the first record that says where it ran;
        # the read on this machine is of this machine's file
        rec = self.scan([
            attachment("skill_listing", content="x"),
            tool_use("Write", {"file_path": "/tmp/r/AGENTS.md", "content": "x"}),
            attachment("environment", snapshot={"workingDirectory": "/home/user/repo", "platform": "linux"}),
            attachment("environment", snapshot={"workingDirectory": "/home/example/repo", "platform": "linux"}),
            tool_use("Read", {"file_path": "/tmp/r/AGENTS.md"}),
        ], head={"cwd": "/home/example/repo"})
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_agents_md": ["read"]}, ["moved_session_earlier_phase"]))

    def test_a_session_that_starts_in_a_temp_folder_has_it_as_its_project(self) -> None:
        own = [tool_use("Bash", {"command": "echo x > /tmp/workspace-ab12/CLAUDE.md; cd /tmp/workspace-ab12/sub && echo y > AGENTS.md"})]
        rec = self.scan(own, head={"cwd": "/tmp/workspace-ab12"})
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_claude_md": ["wrote"], "project_agents_md": ["wrote"]}, []))
        # another temp folder, and a start folder that is no temp folder, change nothing
        other = [tool_use("Bash", {"command": "echo x > /tmp/workspace-ab12-other/CLAUDE.md"})]
        self.assertEqual(self.scan(other, head={"cwd": "/tmp/workspace-ab12"})["stores"], {})
        self.assertEqual(self.scan(own, head={"cwd": "/"})["stores"], {})
        # the folder a scripted run says it started in, and a Windows one in another spelling
        started = [{"type": "system", "subtype": "init", "cwd": "/tmp/workspace-ab12"}] + own
        self.assertEqual(self.scan(started)["stores"], {"project_claude_md": ["wrote"], "project_agents_md": ["wrote"]})
        windows = [tool_use("Write", {"file_path": "c:\\users\\example\\appdata\\local\\temp\\ws\\CLAUDE.md", "content": "x"})]
        rec = self.scan(windows, head={"cwd": "C:\\Users\\example\\AppData\\Local\\Temp\\ws"})
        self.assertEqual((rec["stores"], rec["flags"]), ({"project_claude_md": ["wrote"]}, []))

    def test_a_session_that_only_takes_an_instruction_file_away_wrote_none(self) -> None:
        rec = self.scan([tool_use("Bash", {"command": "bun init -y && cat CLAUDE.md && rm CLAUDE.md README.md index.ts"})])
        self.assertEqual(rec["stores"], {"project_claude_md": ["read"]})

    def test_codex_s_user_file_is_no_project_s(self) -> None:
        rec = self.scan([
            tool_use("Bash", {"command": "cat ~/.codex/AGENTS.md; cd ~; wc -c .codex/AGENTS.md"}),
            tool_use("Read", {"file_path": "/home/example/.codex/AGENTS.md"}),
            tool_use("Edit", {"file_path": "C:\\Users\\example\\.codex\\AGENTS.md", "old_string": "a", "new_string": "b"}),
        ])
        self.assertEqual(rec["stores"], {})
        rec = self.scan([tool_use("Read", {"file_path": "/home/example/repo/.codex/AGENTS.md"})])
        self.assertEqual(rec["stores"], {"project_agents_md": ["read"]})

    def test_a_shell_read_of_a_missing_instruction_file_is_not_a_read(self) -> None:
        rec = self.scan([
            tool_use("Bash", {"command": "cat AGENTS.md; echo done"}, "toolu_01"),
            tool_result("toolu_01", "cat: AGENTS.md: No such file or directory\ndone"),
        ])
        self.assertEqual(rec["stores"], {})

    def test_user_level_files_are_told_from_a_repository_s_own(self) -> None:
        files = [{"type": "User", "path": "/home/example/.claude/CLAUDE.md", "content": "@AGENTS.md"},
                 {"type": "User", "path": "/home/example/.claude/AGENTS.md", "content": "x"}]
        rec = self.scan([
            attachment("instructions", files=files),
            tool_use("Edit", {"file_path": "/home/example/repo/.claude/CLAUDE.md", "old_string": "a", "new_string": "b"}),
            tool_use("Read", {"file_path": "/home/example/.claude/AGENTS.md"}),
        ])
        self.assertEqual(rec["stores"], {"project_claude_md": ["wrote"], "user_agents_md": ["loaded", "read"],
                                         "user_claude_md": ["loaded"]})

    def test_the_cloud_phase_of_a_session_moved_to_this_machine_is_not_this_side(self) -> None:
        cloud = [{"type": "User", "path": "/root/.claude/CLAUDE.md", "content": "x"},
                 {"type": "Project", "path": "/home/user/repo/CLAUDE.md", "content": "x"}]
        here = [{"type": "User", "path": "/home/example/.claude/CLAUDE.md", "content": "x"}]
        prompt = attachment("prompt_snapshot", systemPrompt="<user_preferences>Short answers.</user_preferences>")

        def environment(folder: str) -> dict[str, Any]:
            return attachment("environment", snapshot={"workingDirectory": folder, "platform": "linux"})

        # The moved records are rewritten with the local folder; their environment record still names the cloud's.
        rec = self.scan([
            attachment("skill_listing", content="x"),
            prompt,
            environment("/home/user/repo"),
            attachment("instructions", files=cloud),
            tool_use("Read", {"file_path": "/mnt/project-files/a.md"}),
            environment("/home/example/repo"),
            attachment("instructions", files=here),
            attachment("nested_memory", path="/home/example/repo/sub/CLAUDE.md", content="x"),
        ], head={"cwd": "/home/example/repo"})
        self.assertEqual(rec["stores"], {"nested_claude_md": ["loaded"], "user_claude_md": ["loaded"]})
        self.assertEqual(rec["flags"], ["moved_session_earlier_phase"])
        self.assertEqual(rec["attachment_types"], ["environment", "instructions", "nested_memory"])
        # with no environment record, the user-level files say where the records were written
        rec = self.scan([attachment("instructions", files=cloud), prompt, attachment("instructions", files=here)],
                        head={"cwd": "/home/example/repo"})
        self.assertEqual((rec["stores"], rec["flags"]), ({"user_claude_md": ["loaded"]}, ["moved_session_earlier_phase"]))
        # the same records on Windows: a POSIX folder is never this machine's
        rec = self.scan([environment("/home/user/repo"), prompt], side="windows", head={"cwd": "D:\\repos\\x"})
        self.assertEqual((rec["stores"], rec["flags"]), ({}, ["moved_session_earlier_phase"]))

    def test_a_session_that_never_left_this_machine_keeps_everything(self) -> None:
        here = [{"type": "User", "path": "/home/example/.claude/CLAUDE.md", "content": "x"}]
        rec = self.scan([
            attachment("skill_listing", content="x"),
            attachment("environment", snapshot={"workingDirectory": "/home/example/repo/sub"}),
            attachment("instructions", files=here),
            # work in another user's folder is still work on this machine
            attachment("environment", snapshot={"workingDirectory": "/srv/shared"}),
        ], head={"cwd": "/home/example/repo"})
        self.assertEqual(rec["stores"], {"skills_listing": ["loaded"], "user_claude_md": ["loaded"]})
        self.assertEqual(rec["flags"], [])

    def test_a_result_recorded_before_its_call_still_settles_it(self) -> None:
        rec = self.scan([
            tool_result("toolu_01", "ls: cannot access '/mnt/project-files/': No such file or directory", is_error=True),
            tool_use("Bash", {"command": "ls /mnt/project-files/"}, "toolu_01"),
            tool_result("toolu_02", "cat: /tmp/claude/memory/team/a.md: No such file or directory\nrest"),
            tool_use("Bash", {"command": "cat /tmp/claude/memory/team/a.md; echo rest"}, "toolu_02"),
            tool_result("toolu_03", "a note"),
            tool_use("Read", {"file_path": self.MEMORY}, "toolu_03"),
        ])
        self.assertEqual(rec["stores"], {"auto_memory_files": ["read"]})

    def test_the_desktop_app_s_copy_of_a_session_on_another_host_is_not_a_windows_session(self) -> None:
        files = [{"type": "User", "path": "/home/example/.claude/CLAUDE.md", "content": "x"}]
        rows = [dict(row, cwd="/home/example/repo") for row in
                transcript_rows("claude-desktop", extra=[attachment("instructions", files=files)])]
        with tempfile.TemporaryDirectory() as tmp:
            write_jsonl(os.path.join(tmp, "win", "ssh-example", SESSION + ".jsonl"), rows)
            write_jsonl(os.path.join(tmp, "win", "ssh-example", "empty.jsonl"), [])
            only_copy = om.collect([("windows", os.path.join(tmp, "win"))], None, None, timezone.utc)
            write_jsonl(os.path.join(tmp, "wsl", "-home-example-repo", SESSION + ".jsonl"), rows)
            both = om.collect([("windows", os.path.join(tmp, "win")), ("wsl", os.path.join(tmp, "wsl"))],
                              None, None, timezone.utc)
        self.assertEqual([(r["surface"], r["side"], r["flags"]) for r in only_copy],
                         [("desktop-code", "remote-host", ["remote_host_copy"])])
        self.assertEqual([(r["surface"], r["side"], r["stores"]) for r in both],
                         [("desktop-code", "wsl", {"user_claude_md": ["loaded"]})])


class RecordedPrompts(unittest.TestCase):
    """What a recorded system prompt, a context section and a recalled memory show."""

    def scan(self, extra: Sequence[dict[str, Any]]) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "-home-example-repo", SESSION + ".jsonl")
            write_jsonl(path, transcript_rows(extra=extra))
            return om.scan_transcript((path, "wsl")).as_dict(timezone.utc)

    def test_a_prompt_snapshot_shows_preferences_and_account_memory(self) -> None:
        parts = [{"type": "text", "text": "You are Claude."},
                 {"type": "text", "text": "<user_preferences>Short answers, example.com style.</user_preferences>\n"
                                          "<user_memory>Your memory is here. This session cannot write to it.</user_memory>\n"
                                          "\n## Project memory\nNotes follow."}]
        rec = self.scan([attachment("prompt_snapshot", systemPrompt=parts)])
        self.assertEqual(rec["stores"], {"user_memory_block": ["loaded"], "user_preferences_block": ["loaded"]})
        # a local session whose prompt carries the project's memory section is a project session
        self.assertEqual(rec["flags"], ["account_memory_read_only", "project_session_unmarked", "prompt_project_memory_section"])
        self.assertEqual(rec["surface"], "project-session-on-device")
        rec = self.scan([attachment("prompt_snapshot", systemPrompt="<user_memory>Read it and keep it current.</user_memory>")])
        self.assertEqual(rec["flags"], ["account_memory_writable"])

    def test_project_instructions_sent_as_their_own_record_are_a_load(self) -> None:
        sent = attachment("projects_instructions", changed=False, blocks=["<project-instructions>\nBe brief.\n</project-instructions>"])
        self.assertEqual(self.scan([sent])["stores"], {"project_instructions_block": ["loaded"]})
        # a project with no instructions sends the record empty
        for blocks in ([], ["  "], None):
            self.assertEqual(self.scan([attachment("projects_instructions", changed=False, blocks=blocks)])["stores"], {})

    def test_a_prompt_that_only_names_a_block_does_not_hold_one(self) -> None:
        prompt = ("Preferences arrive in a <user_preferences> element. <user_preferences></user_preferences> "
                  "<user_memory>  </user_memory> A <userMemories> block may follow, or <userStyle>.")
        self.assertEqual(self.scan([attachment("prompt_snapshot", systemPrompt=prompt)])["stores"], {})

    def test_a_prompt_names_the_memory_folder_it_gives_the_session(self) -> None:
        def prompt(folder: str) -> dict[str, Any]:
            return attachment("prompt_snapshot", systemPrompt="You have a persistent file-based memory at `" + folder + "`.")
        self.assertEqual(self.scan([prompt("/tmp/claude/memory/team/")])["flags"], ["prompt_team_memory_folder"])
        self.assertEqual(self.scan([prompt("/home/example/.claude/projects/-home-example-repo/memory/")])["flags"],
                         ["prompt_auto_memory_folder"])
        self.assertEqual(self.scan([prompt("/sessions/example/memory/")])["flags"], ["prompt_other_memory_folder"])

    def test_a_context_section_shows_the_team_memory_folder_and_its_index(self) -> None:
        intro = "# Memory\nYou have a persistent, file-based memory system at `/tmp/claude/memory/team/`.\n"
        rec = self.scan([attachment("context_sections", sections=[{"name": "memory", "text": intro}])])
        self.assertEqual((rec["stores"], rec["flags"]), ({}, ["prompt_team_memory_folder"]))
        index = intro + "<memory path=\"/tmp/claude/memory/team/silo/MEMORY.md\">- a note</memory>"
        rec = self.scan([attachment("context_sections", sections=[{"name": "memory", "text": index}])])
        self.assertEqual(rec["stores"], {"sandbox_team_memory": ["loaded"]})

    def test_recalled_memories_are_filed_by_the_store_their_path_names(self) -> None:
        memories = [
            {"path": "/channel_private/notes.md", "content": "<project-memory nonce=\"0a0a0a0a0a0a0a0a\">x</project-memory>"},
            {"path": "/account/profile.md", "content": "x"},
            {"path": "/home/example/.claude/projects/-home-example-repo/memory/a.md", "content": "x"},
            {"path": "/somewhere/else.md", "content": "x"},
        ]
        rec = self.scan([attachment("relevant_memories", memories=memories)])
        self.assertEqual(rec["stores"], {
            "account_memory_recall": ["loaded"], "auto_memory_recall": ["loaded"], "memory_recall_other": ["loaded"],
            "project_memory_block": ["loaded"], "project_memory_recall": ["loaded"]})


class DesktopCodeMetadata(unittest.TestCase):
    def test_metadata_joins_the_transcript_whatever_its_surface_and_shows_real_remote_steering(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp) / "claude_example"
            code = base / "claude-code-sessions" / "org" / "acct"
            code.mkdir(parents=True)
            metas = {
                # a project session the app ran: connected, steered from elsewhere
                "cli-proj": {"bridgeSessionIds": ["b"], "steeredByRemoteClient": True, "remoteControlSpawn": {"x": 1}},
                # a CLI session the app adopted
                "cli-term": {"adoptedFromOtherSurface": True},
                # the app's own session inside WSL: connected, not steered
                "cli-wsl": {"bridgeSessionIds": ["b"], "steeredByRemoteClient": False, "cwd": "/home/example/repo",
                            "wslConfig": {"distro": "Example"}},
            }
            for name, meta in metas.items():
                (code / ("local_" + name + ".json")).write_text(json.dumps(dict(meta, cliSessionId=name)), encoding="utf-8")
            win, wsl = Path(tmp) / "win", Path(tmp) / "wsl"
            project = transcript_rows("claude-desktop", extra=[{"type": "user", "projectsSession": True, "message": {"content": "x"}}])
            write_jsonl(str(win / "D--repos" / "cli-proj.jsonl"), project)
            write_jsonl(str(win / "D--repos" / "cli-term.jsonl"), transcript_rows("cli"))
            write_jsonl(str(wsl / "-home-example-repo" / "cli-wsl.jsonl"), transcript_rows("claude-desktop"))
            records = om.collect([("windows", str(win)), ("wsl", str(wsl))], None, None, timezone.utc, desktop_app=str(base))
        got = {r["session_id"]: (r["source"], r["surface"], r["side"], r["flags"]) for r in records}
        self.assertEqual(len(records), 3)
        self.assertEqual(got["cli-proj"], ("transcript", "project-session-on-device", "windows",
                                           ["remote_control", "remote_control_spawn", "steered_by_remote_client"]))
        self.assertEqual(got["cli-term"], ("transcript", "cli", "windows", ["adopted_from_other_surface"]))
        self.assertEqual(got["cli-wsl"], ("transcript", "desktop-code", "wsl", ["desktop_app_remote_host", "remote_control"]))


class PublicAggregate(unittest.TestCase):
    def run_cli(self, tmp: str, sessions: int = 4, jobs: int = 1) -> tuple[str, str, str]:
        root = os.path.join(tmp, "projects")
        files = [{"type": "User", "path": "/home/example/.claude/CLAUDE.md", "content": "x"}]
        for i in range(sessions):
            extra = [{"type": "attachment", "attachment": {"type": "instructions", "files": files}}]
            if i == 0:
                extra.append(tool_use("Write", {"file_path": "/home/example/.claude/projects/-p/memory/a.md"}))
            write_jsonl(os.path.join(root, "-home-example-repo", "sess-%d-secret-id.jsonl" % i), transcript_rows(extra=extra))
        public = os.path.join(tmp, "out", "public-%d.json" % jobs)
        private = os.path.join(tmp, "state", "private-%d.jsonl" % jobs)
        counts = os.path.join(tmp, "state", "counts-%d.json" % jobs)
        code = om.main(["--transcripts", "wsl=" + root, "--public-out", public, "--private-out", private,
                        "--private-counts-out", counts, "--jobs", str(jobs)])
        self.assertEqual(code, 0)
        with open(public, encoding="utf-8") as handle:
            text = handle.read()
        return text, private, counts

    def test_public_file_is_presence_only_and_no_identifier_leaks(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            text, private, _ = self.run_cli(tmp)
            data = json.loads(text)
            self.assertEqual(sorted(data), ["collector_version", "groups", "modes", "schema_version", "time_zone"])
            self.assertEqual((data["schema_version"], data["collector_version"]), (om.SCHEMA_VERSION, om.COLLECTOR_VERSION))
            group = data["groups"][0]
            self.assertEqual(sorted(group), ["attachment_types", "flags", "side", "stores", "surface"])
            self.assertEqual((group["surface"], group["side"]), ("cli", "wsl"))
            self.assertEqual(group["stores"]["user_claude_md"], {"loaded": True, "read": False, "wrote": False})
            self.assertEqual(group["stores"]["auto_memory_files"], {"loaded": False, "read": False, "wrote": True})
            self.assertEqual(group["attachment_types"], {"instructions": True})
            self.assertEqual(group["flags"], {})
            for leak in ("secret-id", tmp, "example", "/home/", SESSION):
                self.assertNotIn(leak, text)
            with open(private, encoding="utf-8") as handle:
                self.assertIn("secret-id", handle.read())

    def test_public_file_holds_no_number_and_no_month(self) -> None:
        month = re.compile(r"\b(19|20)\d\d[-/](0[1-9]|1[0-2])\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b", re.IGNORECASE)
        allowed = {"schema_version", "collector_version"}
        problems: list[str] = []

        def walk(value: object, key: str) -> None:
            if isinstance(value, dict):
                for k, v in value.items():
                    walk(k, "key")
                    walk(v, k)
            elif isinstance(value, list):
                for v in value:
                    walk(v, key)
            elif isinstance(value, bool) or value is None:
                return
            elif isinstance(value, (int, float)):
                if key not in allowed:
                    problems.append("number under " + key)
            elif isinstance(value, str):
                if key not in allowed and (re.search(r"\d", value) or month.search(value)):
                    problems.append("digit or month in string under " + key + ": " + value)

        with tempfile.TemporaryDirectory() as tmp:
            text, _, _ = self.run_cli(tmp, sessions=5)
        walk(json.loads(text), "root")
        self.assertEqual(problems, [])
        # The raw text carries no digit outside the two version fields either.
        stripped = re.sub(r'"(schema_version|collector_version)": ("?[0-9.]+"?)', "", text)
        self.assertIsNone(re.search(r"\d", stripped), stripped)

    def test_counts_go_to_the_private_counts_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            _, _, counts_path = self.run_cli(tmp)
            with open(counts_path, encoding="utf-8") as handle:
                group = json.load(handle)["groups"][0]
        self.assertEqual((group["surface"], group["side"], group["sessions"]), ("cli", "wsl", 4))
        self.assertEqual(group["stores"]["user_claude_md"]["loaded"], 4)
        self.assertEqual(group["stores"]["auto_memory_files"]["wrote"], "<3")
        self.assertEqual(group["stores"]["auto_memory_files"]["read"], 0)
        self.assertEqual(group["first_month"], "2026-02")

    def test_a_small_group_is_still_listed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            group = json.loads(self.run_cli(tmp, sessions=1)[0])["groups"][0]
            self.assertEqual((group["surface"], group["side"]), ("cli", "wsl"))
            self.assertTrue(group["stores"]["auto_memory_files"]["wrote"])

    def test_output_is_the_same_with_one_worker_or_two(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(self.run_cli(tmp, jobs=1)[0], self.run_cli(tmp, jobs=2)[0])


class PresenceFrom(unittest.TestCase):
    COUNTS = {
        "schema_version": 1, "collector_version": "0.0.1", "time_zone": "UTC",
        "suppression": {"below": 3, "marker": "<3"},
        "groups": [
            {"surface": "cli", "side": "wsl", "sessions": 40, "first_month": "2026-01", "last_month": "2026-02",
             "stores": {"a_store": {"loaded": 12, "read": "<3", "wrote": 0}, "never": {"loaded": 0, "read": 0, "wrote": 0}},
             "flags": {"compaction": "<3", "unused": 0}, "attachment_types": {"date": 9, "gone": 0}},
            {"surface": "tiny", "side": "wsl", "sessions": "<3", "stores": {}, "flags": {}, "attachment_types": {}},
            {"surface": "listed-only", "side": "wsl", "sessions": 0, "listed_without_transcript": 5,
             "stores": {}, "flags": {}, "attachment_types": {}},
        ],
    }

    def convert(self, counts: dict[str, Any]) -> dict[str, Any]:
        with tempfile.TemporaryDirectory() as tmp:
            source = os.path.join(tmp, "counts.json")
            out = os.path.join(tmp, "out", "public.json")
            with open(source, "w", encoding="utf-8") as handle:
                json.dump(counts, handle)
            self.assertEqual(om.main(["--presence-from", source, "--public-out", out]), 0)
            with open(out, encoding="utf-8") as handle:
                return json.load(handle)

    def test_suppressed_means_observed_and_zero_means_not(self) -> None:
        data = self.convert(self.COUNTS)
        self.assertEqual(data["schema_version"], om.SCHEMA_VERSION)
        self.assertEqual([(g["surface"], g["side"]) for g in data["groups"]], [("cli", "wsl"), ("tiny", "wsl")])
        group = data["groups"][0]
        self.assertEqual(group["stores"], {"a_store": {"loaded": True, "read": True, "wrote": False}})
        self.assertEqual(group["flags"], {"compaction": True})
        self.assertEqual(group["attachment_types"], {"date": True})
        self.assertEqual(data["groups"][1]["stores"], {})

    def test_a_bad_value_is_refused(self) -> None:
        bad = {"groups": [{"surface": "cli", "side": "wsl", "sessions": 3, "flags": {"x": "lots"}}]}
        with self.assertRaises(SystemExit) as raised:
            self.convert(bad)
        self.assertIn("--presence-from", str(raised.exception))


class FindingsTable(unittest.TestCase):
    def test_table_shows_modes_and_no_counts(self) -> None:
        public = {"groups": [
            {"surface": "cli", "side": "wsl", "stores": {"user_claude_md": {"loaded": True, "read": False, "wrote": True}}},
        ]}
        lines = om.markdown_table(public).split("\n")
        self.assertEqual(len(lines), 3)
        self.assertTrue(lines[2].startswith("| cli | wsl | L W | \u00b7 |"), lines[2])
        self.assertNotIn("Sessions", lines[0])
        self.assertFalse(re.search(r"\d", lines[2].replace("/", "")), lines[2])

    def test_the_committed_page_shows_the_committed_data(self) -> None:
        root = om.repo_root()
        with open(os.path.join(root, "data", "observed-memory.json"), encoding="utf-8") as handle:
            table = om.markdown_table(json.load(handle))
        with open(os.path.join(root, "docs", "observed-memory.md"), encoding="utf-8") as handle:
            self.assertIn(table, handle.read())


class CommandLine(unittest.TestCase):
    def test_no_input_fails_with_a_clear_message(self) -> None:
        with self.assertRaises(SystemExit) as raised:
            om.main(["--private-out", os.path.join(tempfile.gettempdir(), "never-written.jsonl")])
        self.assertIn("no input", str(raised.exception))

    def test_a_bad_side_is_refused(self) -> None:
        with self.assertRaises(SystemExit) as raised:
            om.main(["--transcripts", "nowhere=/tmp"])
        self.assertIn("SIDE=PATH", str(raised.exception))

    def test_private_report_inside_the_repository_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as raised:
                om.main(["--transcripts", "wsl=" + tmp, "--private-out", os.path.join(om.repo_root(), "data", "private.jsonl")])
        self.assertIn("outside the repository", str(raised.exception))

    def test_private_counts_inside_the_repository_are_refused(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as raised:
                om.main(["--transcripts", "wsl=" + tmp, "--private-out", os.path.join(tmp, "private.jsonl"),
                         "--private-counts-out", os.path.join(om.repo_root(), "data", "counts.json")])
        self.assertIn("--private-counts-out must be outside the repository", str(raised.exception))

    def test_default_counts_file_sits_beside_the_default_private_report(self) -> None:
        self.assertEqual(os.path.dirname(om.default_private_counts_path()), os.path.dirname(om.default_private_path()))


if __name__ == "__main__":
    unittest.main()
