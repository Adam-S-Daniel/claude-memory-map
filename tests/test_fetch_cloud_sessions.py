"""Unit tests for scripts/fetch_cloud_sessions.py. No network: a fake fetch
stands in for the API. Run with:

    python3 -m unittest discover -s tests -p 'test_*.py' -v
"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fetch_cloud_sessions as fc  # noqa: E402


def session(sid: str, updated: str, **extra: Any) -> dict[str, Any]:
    row = {"id": sid, "updated_at": updated, "created_at": "2026-12-01T00:00:00Z", "environment_kind": "anthropic_cloud",
           "tags": ["hearth-thread"], "config": {"origin": "claude-in-hearth"},
           "external_metadata": {"container_cc_version": "2.1.300"}, "title": "secret title"}
    row.update(extra)
    return row


class FakeApi:
    def __init__(self, sessions: list[dict[str, Any]], throttle: int = 0) -> None:
        self.sessions = sessions
        self.throttle = throttle
        self.calls: list[str] = []

    def __call__(self, path: str) -> tuple[int, dict[str, str], bytes]:
        self.calls.append(path)
        if self.throttle:
            self.throttle -= 1
            return 429, {"Retry-After": "7"}, b""
        if path.startswith("v1/code/sessions?"):
            if "cursor=" not in path:
                return 200, {}, json.dumps({"data": self.sessions[:1], "next_cursor": "c2"}).encode()
            return 200, {}, json.dumps({"data": self.sessions[1:], "next_cursor": None}).encode()
        sid = path.split("/")[3]
        events = [{"payload": {"type": "user", "sessionId": sid, "message": {"content": "hi"}}}]
        return 200, {}, json.dumps({"data": events, "next_cursor": None}).encode()


class Refresh(unittest.TestCase):
    def test_list_pages_transcripts_and_incremental_runs(self) -> None:
        api = FakeApi([session("cse_a", "t1", config={"origin": "ios", "memory_mode": "MEMORY_MODE_ENABLED"},
                               chat_project_id="p"), session("cse_b", "t2")])
        waits: list[float] = []
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            self.assertEqual(fc.refresh(state, api, max_sessions=10, max_wait=60, sleep=waits.append), "complete")
            rows = [json.loads(line) for line in (state / "sessions_list.jsonl").read_text().splitlines()]
            self.assertEqual([r["id"] for r in rows], ["cse_a", "cse_b"])
            self.assertEqual((rows[0]["origin_kind"], rows[0]["f.cfg.memory_mode"], rows[0]["f.chat_project_id"]),
                             ("ios", "MEMORY_MODE_ENABLED", "p"))
            self.assertNotIn("title", rows[0])
            self.assertEqual(sorted(p.name for p in (state / "transcripts").iterdir()), ["cse_a.jsonl", "cse_b.jsonl"])
            api.calls.clear()
            self.assertEqual(fc.refresh(state, api, max_sessions=10, max_wait=60, sleep=waits.append), "complete")
            self.assertFalse(any("teleport-events" in c for c in api.calls), api.calls)
        self.assertEqual(waits, [])

    def test_four_listings_and_earlier_rows_kept(self) -> None:
        api = FakeApi([session("cse_a", "t1")])
        trigger = session("cse_r", "t3", config={"origin": "fire_routine"}, tags=[])
        real = api.__call__

        def fetch(path: str) -> tuple[int, dict[str, str], bytes]:
            if "only_trigger_sessions=true" in path:
                api.calls.append(path)
                return 200, {}, json.dumps({"data": [trigger], "next_cursor": None}).encode()
            return real(path)

        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp)
            (state / "sessions_list.jsonl").write_text(json.dumps({"id": "cse_old", "origin_kind": "ios"}) + "\n")
            fc.refresh(state, fetch, max_sessions=10, max_wait=1, sleep=lambda _s: None)
            ids = [json.loads(line)["id"] for line in (state / "sessions_list.jsonl").read_text().splitlines()]
        self.assertEqual(ids, ["cse_a", "cse_r", "cse_old"])
        lists = [c for c in api.calls if c.startswith("v1/code/sessions?") and "cursor=" not in c]
        self.assertEqual(len(lists), 4)
        self.assertTrue(any("tags=hearth-overview" in c for c in lists))

    def test_a_429_waits_then_continues(self) -> None:
        api = FakeApi([session("cse_a", "t1")], throttle=2)
        waits: list[float] = []
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(fc.refresh(Path(tmp), api, max_sessions=10, max_wait=5, sleep=waits.append), "complete")
        self.assertEqual(waits, [5, 5])

    def test_steady_429_stops_the_run(self) -> None:
        api = FakeApi([session("cse_a", "t1")], throttle=99)
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(fc.RateLimited):
            fc.refresh(Path(tmp), api, max_sessions=10, max_wait=1, sleep=lambda _s: None)

    def test_max_sessions_leaves_the_rest_for_next_run(self) -> None:
        api = FakeApi([session("cse_a", "t1"), session("cse_b", "t2")])
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(fc.refresh(Path(tmp), api, max_sessions=1, max_wait=1, sleep=lambda _s: None),
                             "partial (more next run)")
            self.assertEqual([p.name for p in (Path(tmp) / "transcripts").iterdir()], ["cse_b.jsonl"])

    def test_a_401_is_a_login_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, self.assertRaises(fc.LoginError):
            fc.refresh(Path(tmp), lambda _p: (401, {}, b""), 1, 1, lambda _s: None)

    def test_an_expired_login_is_refused_before_any_request(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cred, acct = Path(tmp) / "c.json", Path(tmp) / "a.json"
            cred.write_text(json.dumps({"claudeAiOauth": {"accessToken": "tok", "expiresAt": 1000}}))
            acct.write_text(json.dumps({"oauthAccount": {"organizationUuid": "org"}}))
            with self.assertRaises(fc.LoginError):
                fc.read_login(cred, acct, now_ms=2000)
            self.assertEqual(fc.read_login(cred, acct, now_ms=500), ("tok", "org"))

    def test_main_refuses_a_plain_http_base(self) -> None:
        self.assertEqual(fc.main(["--state", "/nonexistent", "--api-base", "http://example.com"]), 2)


if __name__ == "__main__":
    unittest.main()
