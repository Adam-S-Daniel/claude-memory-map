"""Tests for scripts/weekly_refresh.py: no real git, gh, fetch or collector runs."""

from __future__ import annotations

import io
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
                 fetch: tuple[int, str] = (0, "cloud fetch: complete\n")) -> None:
        self.changed = changed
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
        elif cmd[:2] == ["git", "status"]:
            out = " M data/observed-memory.json\n" if self.changed else ""
        elif cmd[:3] == ["gh", "pr", "list"]:
            out = self.open_prs + "\n"
        if self.fail and self.fail in joined:
            rc = 1
        return subprocess.CompletedProcess(cmd, rc, out, "")


def run_main(runner: FakeRunner, *extra: str) -> tuple[int, str, Path]:
    tmp = Path(tempfile.mkdtemp())
    repo, state = tmp / "repo", tmp / "state"
    repo.mkdir()
    buf = io.StringIO()
    with redirect_stdout(buf):
        rc = weekly_refresh.main(["--repo", str(repo), "--state", str(state), *extra], runner=runner,
                                 now=lambda: datetime(2026, 12, 20, 12, tzinfo=timezone.utc))
    return rc, buf.getvalue(), state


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
