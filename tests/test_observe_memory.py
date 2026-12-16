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


def tool_use(name: str, tool_input: dict[str, Any]) -> dict[str, Any]:
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": name, "input": tool_input}]}}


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
        user = {"type": "user", "message": {"content": [{"type": "text", "text": "<project-memory>x</project-memory> <wake reason=\"mention\">"}]}}
        echoed = {"type": "user", "message": {"content": [{"type": "tool_result", "content": "<user_memory>not injected</user_memory>"}]}}
        rec = self.scan(transcript_rows(extra=[user, echoed]))
        self.assertEqual(rec["stores"]["project_memory_block"], ["loaded"])
        self.assertNotIn("user_memory_block", rec["stores"])
        self.assertIn("project_wake_envelope", rec["flags"])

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

    def test_surface_rules_for_local_sessions(self) -> None:
        self.assertEqual(self.scan(transcript_rows("claude-desktop"))["surface"], "desktop-code")
        self.assertEqual(self.scan(transcript_rows("sdk-cli"))["surface"], "entrypoint:sdk-cli")
        self.assertEqual(self.scan(transcript_rows("Has Spaces/And Slashes"))["surface"], "entrypoint:other")
        self.assertEqual(self.scan(transcript_rows(), side="desktop-app")["surface"], "cowork")
        self.assertEqual(self.scan(transcript_rows(), name="agent-abc.jsonl", sub=SESSION + "/subagents")["surface"], "subagent")
        rows = transcript_rows("sdk-cli", extra=[{"type": "user", "projectsSession": True, "message": {"content": "x"}}])
        self.assertEqual(self.scan(rows)["surface"], "project-session-on-device")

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
                {"k": "u", "ts": "2026-12-01T12:00:00Z", "human": False, "origin": "peer", "text": "<project-instructions>x</project-instructions><session-context>y</session-context>"},
                {"k": "h", "ts": "2026-12-01T12:00:01Z", "type": "hook_success", "event": "SessionStart", "name": "SessionStart:startup", "out": "installed ~/.claude/CLAUDE.md"},
                {"k": "t", "ts": "2026-12-01T12:00:02Z", "id": "t1", "name": "mcp__hearthbot__read_memory", "inp": {}},
                {"k": "t", "ts": "2026-12-01T12:00:03Z", "id": "t2", "name": "Write", "inp": {"file_path": "/mnt/project-files/notes/log.md"}},
                {"k": "c", "ts": "2026-12-01T12:00:04Z"},
            ], compress=True)
            meta = {"tags": ["hearth-thread"], "origin_kind": "claude-in-hearth", "environment_kind": "bridge", "cc_version": "2.1.301", "created_at": "2026-11-30T23:00:00Z"}
            rec = om.scan_cloud_events((path, meta)).as_dict(timezone.utc)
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
        self.assertEqual(merged["stores"]["cowork_memory_rules"], ["loaded"])
        self.assertIn("linked_chat_project", merged["flags"])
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
        self.assertEqual(listed["stores"], {"project_files": ["wrote"]})
        self.assertEqual(listed["flags"], ["export_transcript"])
        self.assertEqual(by_id["cse_new"]["stores"], {"project_memory_tool": ["read"]})
        self.assertEqual(by_id["cse_new"]["surface"], "projects-unlisted")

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

    def test_a_fallback_transcript_is_flagged_events_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            listing = os.path.join(tmp, "sessions_list.jsonl")
            write_jsonl(listing, [{"id": "cse_f", "tags": ["hearth-thread"], "origin_kind": "claude-in-hearth",
                                   "environment_kind": "ccs"}, {"id": "cse_t", "environment_kind": "ccs"}])
            # The marker the fetch script writes, so the two scripts cannot drift apart.
            write_jsonl(os.path.join(tmp, "transcripts", "cse_f.jsonl"),
                        [json.loads(fetch_cloud_sessions.FALLBACK_MARKER)] + transcript_rows())
            write_jsonl(os.path.join(tmp, "transcripts", "cse_t.jsonl"), transcript_rows())
            records = om.collect([], None, listing, timezone.utc, cloud_transcripts=os.path.join(tmp, "transcripts"))
        by_id = {r["session_id"]: r for r in records}
        self.assertIn("events_fallback", by_id["cse_f"]["flags"])
        self.assertEqual(by_id["cse_f"]["side"], "cloud-ccs")
        self.assertNotIn("events_fallback", by_id["cse_t"]["flags"])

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
        month = re.compile(r"\b(19|20)\d\d[-/](0[1-9]|1[0-2])\b|\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b", re.I)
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
