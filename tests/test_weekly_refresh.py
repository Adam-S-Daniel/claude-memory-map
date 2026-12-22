"""Tests for scripts/weekly_refresh.py: no real git, gh, fetch or collector runs."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Sequence
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import weekly_refresh  # noqa: E402


class FakeRunner:
    def __init__(self, changed: bool = True, open_prs: str = "0", fail: str | None = None,
                 fetch: tuple[int, str] = (0, "cloud fetch: complete\n"), collected: str | None = None) -> None:
        self.changed = changed
        self.collected = collected  # the public file the collector leaves, as text
        self.fetch = fetch
        self.open_prs = open_prs
        self.fail = fail
        self.calls: list[list[str]] = []

    def __call__(self, cmd: Sequence[str], cwd: Path) -> subprocess.CompletedProcess[str]:
        cmd = list(cmd)
        self.calls.append(cmd)
        joined = " ".join(cmd)
        out, rc = "", 0
        if "fetch_cloud_sessions.py" in joined:
            rc, out = self.fetch
        elif "observe_memory.py" in joined:
            out = "observe_memory: 123 sessions in 9 groups\n"
            if self.collected is not None:
                Path(cmd[cmd.index("--public-out") + 1]).write_text(self.collected, encoding="utf-8")
        elif cmd[:2] == ["git", "status"]:
            out = " M data/observed-memory.json\n" if self.changed else ""
        elif cmd[:3] == ["gh", "pr", "list"]:
            out = self.open_prs + "\n"
        if self.fail and self.fail in joined:
            rc = 1
        return subprocess.CompletedProcess(cmd, rc, out, "")


def run_main(runner: FakeRunner, *extra: str, committed: str | None = None) -> tuple[int, str, Path]:
    tmp = Path(tempfile.mkdtemp())
    repo, state = tmp / "repo", tmp / "state"
    (repo / "data").mkdir(parents=True)
    if committed is not None:
        (repo / "data" / "observed-memory.json").write_text(committed, encoding="utf-8")
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = weekly_refresh.main(["--repo", str(repo), "--state", str(state), *extra], runner=runner,
                                 now=lambda: datetime(2026, 12, 20, 12, tzinfo=timezone.utc))
    return rc, buf.getvalue(), state


def group(surface: str = "cli", side: str = "wsl", stores: dict[str, dict[str, bool]] | None = None,
          flags: dict[str, bool] | None = None, attachments: dict[str, bool] | None = None) -> dict[str, object]:
    return {"surface": surface, "side": side, "stores": stores or {}, "flags": flags or {},
            "attachment_types": attachments or {}}


def public(*groups: dict[str, object]) -> str:
    return json.dumps({"schema_version": 1, "groups": list(groups)})


def pr_body_of(runner: FakeRunner) -> str:
    create = next(c for c in runner.calls if c[:3] == ["gh", "pr", "create"])
    return create[create.index("--body") + 1]


class WeeklyRefresh(unittest.TestCase):
    def test_change_opens_pr_on_fresh_branch_never_main(self) -> None:
        runner = FakeRunner()
        rc, out, _ = run_main(runner)
        self.assertEqual(rc, 0)
        self.assertIn("opened a pull request", out)
        push = [c for c in runner.calls if c[:2] == ["git", "push"]]
        self.assertEqual(push, [["git", "push", "-q", "-u", "origin",
                                 "HEAD:refs/heads/observed-memory/refresh-2026-12-20"]])
        create = next(c for c in runner.calls if c[:3] == ["gh", "pr", "create"])
        self.assertEqual(create[create.index("--base") + 1], "main")
        body = create[create.index("--body") + 1]
        self.assertTrue(body.startswith("## TLDR"))
        self.assertIn("Cloud fetch: complete", body)

    def test_the_pull_request_lists_what_went_away_and_what_is_new(self) -> None:
        runner = FakeRunner(collected=public(group(stores={"project_claude_md": {"loaded": True, "read": True}},
                                                   flags={"system_note": True}, attachments={"hook": True})))
        rc, out, _ = run_main(runner, committed=public(
            group(stores={"project_claude_md": {"loaded": True, "wrote": True}, "auto_memory": {"read": False}},
                  flags={"wake": True}),
            group(surface="routine", side="cloud-sandbox", stores={"user_claude_md": {"read": True}})))
        self.assertEqual(rc, 0)
        body = pr_body_of(runner)
        self.assertIn("**Went away: 3**\n\n"
                      "- `cli@wsl:flag.wake`\n"
                      "- `cli@wsl:project_claude_md.wrote`\n"
                      "- `routine@cloud-sandbox:user_claude_md.read`\n", body)
        self.assertIn("**New: 3**\n\n"
                      "- `cli@wsl:att.hook`\n"
                      "- `cli@wsl:flag.system_note`\n"
                      "- `cli@wsl:project_claude_md.read`\n", body)
        self.assertIn("Read why each one went away before merging.", body)
        self.assertNotIn("auto_memory", body)  # a cell that was never seen did not go away
        self.assertEqual(len(out.strip().splitlines()), 1)
        self.assertNotIn("cli@wsl", out)  # the task's log gets the status line only

    def test_a_refresh_that_only_adds_says_nothing_went_away(self) -> None:
        runner = FakeRunner(collected=public(group(flags={"wake": True, "system_note": True})))
        run_main(runner, committed=public(group(flags={"wake": True})))
        body = pr_body_of(runner)
        self.assertIn("**Went away: 0**", body)
        self.assertIn("**New: 1**\n\n- `cli@wsl:flag.system_note`\n", body)
        self.assertIn("Nothing went away.", body)
        self.assertNotIn("Read why", body)

    def test_a_name_the_map_could_not_cite_is_counted_but_not_printed(self) -> None:
        runner = FakeRunner(collected=public(group()))
        run_main(runner, committed=public(group(flags={"wake": True, "x` <b>@Someone": True})))
        body = pr_body_of(runner)
        self.assertIn("**Went away: 2**\n\n- `cli@wsl:flag.wake`\n- and 1 more: read the diff\n", body)
        self.assertNotIn("Someone", body)

    def test_a_long_list_is_cut(self) -> None:
        runner = FakeRunner(collected=public(group()))
        run_main(runner, committed=public(group(flags={"flag_%03d" % n: True for n in range(70)})))
        body = pr_body_of(runner)
        self.assertIn("**Went away: 70**", body)
        self.assertIn("- `cli@wsl:flag.flag_059`\n- and 10 more: read the diff\n", body)
        self.assertNotIn("flag_060", body)

    def test_a_public_file_that_cannot_be_read_is_said_not_guessed(self) -> None:
        for committed, collected, when in ((None, public(group()), "before"), ("{not json", public(group()), "before"),
                                           (public(group()), '{"groups": 3}', "after"),
                                           (public(group()), '{"groups": ["x"]}', "after")):
            with self.subTest(committed=committed, collected=collected):
                runner = FakeRunner(collected=collected)
                rc, _, _ = run_main(runner, committed=committed)
                self.assertEqual(rc, 0)
                body = pr_body_of(runner)
                self.assertIn("Not compared: the public file could not be read " + when + " the run.", body)
                self.assertNotIn("Went away", body)

    def test_output_never_carries_collector_counts(self) -> None:
        rc, out, _ = run_main(FakeRunner())
        self.assertEqual(rc, 0)
        self.assertNotIn("123", out)
        self.assertEqual(len(out.strip().splitlines()), 1)

    def test_no_change_pushes_nothing(self) -> None:
        runner = FakeRunner(changed=False)
        rc, out, _ = run_main(runner)
        self.assertEqual(rc, 0)
        self.assertIn("no change", out)
        self.assertFalse(any(c[0] == "gh" or c[:2] in (["git", "push"], ["git", "commit"]) for c in runner.calls))

    def test_dry_run_pushes_nothing(self) -> None:
        runner = FakeRunner()
        rc, out, _ = run_main(runner, "--dry-run")
        self.assertEqual(rc, 0)
        self.assertIn("dry run", out)
        self.assertFalse(any(c[:2] == ["git", "push"] for c in runner.calls))

    def test_open_refresh_pr_blocks_a_second(self) -> None:
        runner = FakeRunner(open_prs="1")
        rc, out, _ = run_main(runner)
        self.assertEqual(rc, 0)
        self.assertIn("still open", out)
        self.assertFalse(any(c[:2] == ["git", "push"] for c in runner.calls))

    def test_collector_failure_exits_1_without_git(self) -> None:
        runner = FakeRunner(fail="observe_memory.py")
        rc, out, _ = run_main(runner)
        self.assertEqual(rc, 1)
        self.assertIn("collector failed", out)
        self.assertFalse(any(c[0] in ("git", "gh") for c in runner.calls))

    def test_failed_push_exits_1(self) -> None:
        rc, out, _ = run_main(FakeRunner(fail="git push"))
        self.assertEqual(rc, 1)
        self.assertIn("could not push the branch", out)

    def test_fetch_failure_still_collects(self) -> None:
        runner = FakeRunner(fail="fetch_cloud_sessions.py")
        rc, out, _ = run_main(runner, "--dry-run")
        self.assertEqual(rc, 0)
        self.assertTrue(any("observe_memory.py" in " ".join(c) for c in runner.calls))

    def test_a_fetch_that_crashed_exits_1_but_still_opens_the_pr(self) -> None:
        rc, out, _ = run_main(FakeRunner(fetch=(1, "")))
        self.assertEqual(rc, 1)
        self.assertIn("opened a pull request; cloud fetch failed (exit 1)", out)
        self.assertEqual(run_main(FakeRunner(changed=False, fetch=(1, "")))[0], 1)

    def test_cloud_inputs_passed_when_present(self) -> None:
        tmp = Path(tempfile.mkdtemp())
        repo, state = tmp / "repo", tmp / "state"
        repo.mkdir()
        (state / "cloud" / "transcripts").mkdir(parents=True)
        (state / "cloud" / "sessions_list.jsonl").write_text("")
        runner = FakeRunner(changed=False)
        with redirect_stdout(io.StringIO()):
            weekly_refresh.main(["--repo", str(repo), "--state", str(state)], runner=runner)
        collect = next(c for c in runner.calls if "observe_memory.py" in " ".join(c))
        self.assertIn("--cloud-session-list", collect)
        self.assertIn("--cloud-transcripts", collect)
        self.assertIn("--update-doc", collect)

    def test_a_fetch_that_keeps_falling_behind_exits_4_but_still_opens_the_pr(self) -> None:
        line = "cloud fetch: partial (time budget), 3 runs in a row\n"
        runner = FakeRunner(fetch=(4, line))
        rc, out, _ = run_main(runner)
        self.assertEqual(rc, 4)
        self.assertIn("opened a pull request; cloud fetch partial (time budget), 3 runs in a row", out)
        body = next(c for c in runner.calls if c[:3] == ["gh", "pr", "create"])[-1]
        self.assertIn("Cloud fetch: partial (time budget), 3 runs in a row", body)
        rc, out, _ = run_main(FakeRunner(changed=False, fetch=(4, line)))
        self.assertEqual(rc, 4)
        self.assertIn("no change", out)

    def test_a_failed_step_still_exits_1_when_the_fetch_is_behind(self) -> None:
        rc, _, _ = run_main(FakeRunner(fail="git push", fetch=(4, "cloud fetch: partial (time budget), 3 runs in a row\n")))
        self.assertEqual(rc, 1)

    def test_fetch_limits_pass_through_only_when_given(self) -> None:
        runner = FakeRunner(changed=False)
        run_main(runner)
        fetch = next(c for c in runner.calls if "fetch_cloud_sessions.py" in " ".join(c))
        self.assertNotIn("--max-sessions", fetch)
        self.assertNotIn("--time-budget", fetch)
        runner = FakeRunner(changed=False)
        run_main(runner, "--time-budget", "600", "--max-sessions", "50")
        fetch = next(c for c in runner.calls if "fetch_cloud_sessions.py" in " ".join(c))
        self.assertEqual(fetch[-4:], ["--max-sessions", "50", "--time-budget", "600"])

    def test_state_inside_repo_refused(self) -> None:
        tmp = Path(tempfile.mkdtemp())
        with redirect_stdout(io.StringIO()):
            rc = weekly_refresh.main(["--repo", str(tmp), "--state", str(tmp / "state")], runner=FakeRunner())
        self.assertEqual(rc, 2)


if __name__ == "__main__":
    unittest.main()
