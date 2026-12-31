// Offline tests for the site watch (issue #156): how the site's checks become a status
// on the source PR, when a stale live copy opens or closes the issue, the API calls,
// and the workflow wiring. No network: GitHub is a fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const YAML = require('yaml');
const W = require('../scripts/site_watch.js');

const run = (name, id, status, conclusion) => ({ name, id, status, conclusion, html_url: `https://example.com/${id}` });
const HOUR = 3600e3, NOW = Date.parse('2026-12-21T20:00:00Z');

test('checks: the newest run of each name counts, skipped is fine, none yet is pending', () => {
  assert.equal(W.summarizeChecks([], []).state, 'pending');
  assert.equal(W.summarizeChecks([run('e2e', 1, 'completed', 'failure'), run('e2e', 2, 'completed', 'success')], []).state, 'success');
  assert.equal(W.summarizeChecks([run('e2e', 2, 'completed', 'failure'), run('e2e', 1, 'completed', 'success')], []).state, 'failure');
  assert.equal(W.summarizeChecks([run('vr', 1, 'completed', 'skipped'), run('e2e', 2, 'in_progress', null)], []).state, 'pending');
  const s = W.summarizeChecks([run('vr', 1, 'completed', 'skipped'), run('e2e', 2, 'completed', 'timed_out')], []);
  assert.deepEqual(s.failed, [{ name: 'e2e', url: 'https://example.com/2' }]);
});

test('checks: one name in two check suites is two checks', () => {
  const inSuite = (suite, r) => ({ ...r, check_suite: { id: suite } });
  const two = [inSuite(1, run('build', 1, 'completed', 'failure')), inSuite(2, run('build', 2, 'completed', 'success'))];
  assert.equal(W.summarizeChecks(two, []).state, 'failure');
  const rerun = [inSuite(1, run('build', 1, 'completed', 'failure')), inSuite(1, run('build', 2, 'completed', 'success'))];
  assert.equal(W.summarizeChecks(rerun, []).state, 'success');
  // a second run on the same commit cancels the first: only the newer one counts
  const cancelled = [inSuite(1, run('build', 1, 'completed', 'cancelled')), inSuite(2, run('build', 2, 'completed', 'success'))];
  assert.equal(W.summarizeChecks(cancelled, []).state, 'success');
  assert.equal(W.summarizeChecks(cancelled.slice(0, 1), []).state, 'failure');
});

test('checks: a legacy status alone is not a verdict while no check run exists yet', () => {
  assert.equal(W.summarizeChecks([], [{ context: 'deploy/preview', state: 'success' }]).state, 'pending');
});

test('checks: legacy statuses count too', () => {
  const ok = [run('e2e', 1, 'completed', 'success')];
  assert.equal(W.summarizeChecks(ok, [{ context: 'deploy/preview', state: 'pending' }]).state, 'pending');
  assert.equal(W.summarizeChecks(ok, [{ context: 'deploy/preview', state: 'error', target_url: 'u' }]).state, 'failure');
  assert.equal(W.summarizeChecks(ok, [{ context: 'deploy/preview', state: 'success' }]).state, 'success');
});

test('preview status: none without a mirror, pending until the mirror holds this build, then the checks verdict', () => {
  const mirror = { number: 5614, url: 'https://example.com/pr/5614' };
  assert.equal(W.previewStatus({ mirror: null }), null);
  assert.equal(W.previewStatus({ mirror, sameBuild: false, checks: null }).state, 'pending');
  const fail = W.previewStatus({ mirror, sameBuild: true, checks: W.summarizeChecks([run('e2e / e2e', 9, 'completed', 'failure')], []) });
  assert.equal(fail.state, 'failure');
  assert.equal(fail.target_url, 'https://example.com/9');
  assert.match(fail.description, /fail on preview mirror #5614: e2e \/ e2e/);
  assert.equal(W.previewStatus({ mirror, sameBuild: true, checks: { state: 'pending', failed: [] } }).state, 'pending');
  assert.equal(W.previewStatus({ mirror, sameBuild: true, checks: { state: 'success', failed: [] } }).state, 'success');
});

test('preview status: the description fits the 140-character limit', () => {
  const many = Array.from({ length: 20 }, (_, i) => run(`e2e / project (browser-${i})`, i + 1, 'completed', 'failure'));
  const s = W.previewStatus({ mirror: { number: 1, url: 'u' }, sameBuild: true, checks: W.summarizeChecks(many, []) });
  assert.ok(s.description.length <= 140);
});

const base = { sourceBlob: 'a', liveBlob: 'b', syncPr: null, lastRun: null, now: NOW, graceHours: 3 };

test('live: matching copies are ok whatever else is true', () => {
  assert.equal(W.syncDecision({ ...base, liveBlob: 'a', since: NOW - 99 * HOUR }).action, 'ok');
});

test('live: a fresh difference waits, one past the grace period is a problem', () => {
  assert.equal(W.syncDecision({ ...base, since: NOW - 1 * HOUR }).action, 'wait');
  const late = W.syncDecision({ ...base, since: NOW - 4 * HOUR });
  assert.equal(late.action, 'problem');
  assert.match(late.reasons[0], /4\.0 h \(limit 3 h\)/);
  assert.equal(W.syncDecision({ ...base, since: null }).action, 'problem');
});

test('live: a failed sync PR check, a failed sync run or a closed sync PR is a problem at once', () => {
  const since = NOW - 0.2 * HOUR;
  const failing = { url: 'https://example.com/pr/5917', state: 'open', merged: false,
    checks: W.summarizeChecks([run('e2e / e2e', 3, 'completed', 'failure')], []) };
  const d = W.syncDecision({ ...base, since, syncPr: failing });
  assert.equal(d.action, 'problem');
  assert.match(d.reasons[0], /\[e2e \/ e2e\]\(https:\/\/example\.com\/3\)/);
  assert.equal(W.syncDecision({ ...base, since, lastRun: { status: 'completed', conclusion: 'failure', html_url: 'r' } }).action, 'problem');
  assert.equal(W.syncDecision({ ...base, since, lastRun: { status: 'in_progress', conclusion: null } }).action, 'wait');
  assert.equal(W.syncDecision({ ...base, since, syncPr: { url: 'u', state: 'closed', merged: false } }).action, 'problem');
  assert.equal(W.syncDecision({ ...base, since, syncPr: { url: 'u', state: 'closed', merged: true } }).action, 'wait');
});

function fakeGh(responses){
  const calls = [];
  const gh = async (method, p, payload) => {
    calls.push([method, p, payload]);
    const hit = responses.find(([m, re]) => m === method && re.test(p));
    return hit ? hit[2] : null;
  };
  return { gh, calls };
}

const CFG = W.config({ GITHUB_REPOSITORY: 'o/tool', SITE_REPO: 'o/site', TOOL_SLUG: 'tool' });

test('config derives every site path from the slug', () => {
  assert.equal(CFG.assetDir, 'assets/tools/tool');
  assert.equal(CFG.previewPrefix, 'tool-preview/tool-pr-');
  assert.equal(CFG.syncBranch, 'tool-sync/tool');
  assert.throws(() => W.config({ GITHUB_REPOSITORY: 'o/tool', TOOL_SLUG: 'tool' }), /siteRepo is not set/);
});

test('watchPreviews sets the status on the source head, and skips an unchanged one', async () => {
  const responses = [
    ['GET', /^\/repos\/o\/tool\/pulls\/7\/files/, [{ filename: 'README.md' }, { filename: 'index.html' }]],
    ['GET', /^\/repos\/o\/tool\/pulls\?/, [{ number: 7, head: { sha: 'h7', repo: { full_name: 'o/tool' } } }]],
    ['GET', /^\/repos\/o\/site\/pulls\?state=open&head=o:tool-preview%2Ftool-pr-7$/, [{ number: 50, html_url: 'm50', head: { sha: 'm' } }]],
    ['GET', /^\/repos\/o\/tool\/contents\/\?ref=h7$/, [{ name: 'index.html', type: 'file', sha: 'blob1' }]],
    ['GET', /^\/repos\/o\/site\/contents\/assets\/tools\/tool\?ref=m$/, [{ name: 'index.html', type: 'file', sha: 'blob1' }]],
    ['GET', /^\/repos\/o\/site\/commits\/m\/check-runs/, { check_runs: [run('e2e', 1, 'completed', 'failure')] }],
    ['GET', /^\/repos\/o\/site\/commits\/m\/status$/, { statuses: [] }],
  ];
  const { gh, calls } = fakeGh([...responses, ['GET', /^\/repos\/o\/tool\/commits\/h7\/status$/, { statuses: [] }]]);
  assert.deepEqual(await W.watchPreviews(gh, CFG), ['#7: failure']);
  const post = calls.find(c => c[0] === 'POST');
  assert.equal(post[1], '/repos/o/tool/statuses/h7');
  assert.equal(post[2].context, 'site-checks');
  assert.equal(post[2].state, 'failure');

  const same = fakeGh([...responses, ['GET', /^\/repos\/o\/tool\/commits\/h7\/status$/,
    { statuses: [{ context: 'site-checks', state: 'failure', description: post[2].description }] }]]);
  assert.deepEqual(await W.watchPreviews(same.gh, CFG), ['#7: failure (unchanged)']);
  assert.ok(!same.calls.some(c => c[0] === 'POST'));
});

test('watchPreviews reports nothing once a later push drops the file change', async () => {
  const { gh, calls } = fakeGh([
    // The head's file is the merge base's, main has since moved on, the mirror holds the old change.
    ['GET', /^\/repos\/o\/tool\/pulls\/7\/files/, [{ filename: 'README.md' }]],
    ['GET', /^\/repos\/o\/tool\/pulls\?/, [{ number: 7, head: { sha: 'h7', repo: { full_name: 'o/tool' } } }]],
    ['GET', /^\/repos\/o\/site\/pulls\?/, [{ number: 50, html_url: 'm50', head: { sha: 'm' } }]],
    ['GET', /^\/repos\/o\/tool\/contents\/\?ref=h7$/, [{ name: 'index.html', type: 'file', sha: 'base' }]],
    ['GET', /^\/repos\/o\/site\/contents\//, [{ name: 'index.html', type: 'file', sha: 'old-change' }]]]);
  assert.deepEqual(await W.watchPreviews(gh, CFG), ['#7: no site change']);
  assert.ok(!calls.some(c => c[0] === 'POST'));
});

test('site reads that the site token may not make fall back to GITHUB_TOKEN; writes and other errors do not', async () => {
  const denied = async () => { throw new Error('GitHub API GET /repos/o/site/commits/x/check-runs: HTTP 403'); };
  const used = [];
  const gh = async (m, p) => { used.push(p); return 'repo-token'; };
  const route = W.siteRouter(gh, denied, 'o/site');
  assert.equal(await route('GET', '/repos/o/site/commits/x/check-runs'), 'repo-token');
  assert.equal(await route('GET', '/repos/o/tool/pulls'), 'repo-token');
  await assert.rejects(W.siteRouter(gh, async () => { throw new Error('GitHub API GET /x: HTTP 500'); }, 'o/site')('GET', '/repos/o/site/x'), /HTTP 500/);
  await assert.rejects(W.siteRouter(gh, denied, 'o/site')('POST', '/repos/o/site/x', {}), /HTTP 403/);
  // A private site hides itself from GITHUB_TOKEN (404 reads as null): the 403 stands.
  await assert.rejects(W.siteRouter(async () => null, denied, 'o/site')('GET', '/repos/o/site/commits/x/check-runs'), /HTTP 403/);
});

test('an expired site token falls back to GITHUB_TOKEN too', async () => {
  const expired = async () => { throw new Error('GitHub API GET /repos/o/site/contents/x: HTTP 401'); };
  const route = W.siteRouter(async () => 'repo-token', expired, 'o/site');
  assert.equal(await route('GET', '/repos/o/site/contents/x'), 'repo-token');
  await assert.rejects(route('POST', '/repos/o/site/x', {}), /HTTP 401/);
});

test('watchPreviews leaves fork PRs and PRs without a mirror alone', async () => {
  const { gh, calls } = fakeGh([
    ['GET', /^\/repos\/o\/tool\/pulls\?/, [{ number: 8, head: { sha: 'h8', repo: { full_name: 'x/fork' } } },
                                           { number: 9, head: { sha: 'h9', repo: { full_name: 'o/tool' } } }]],
    ['GET', /^\/repos\/o\/site\/pulls\?/, []]]);
  assert.deepEqual(await W.watchPreviews(gh, CFG), ['#9: no mirror']);
  assert.ok(!calls.some(c => c[0] === 'POST'));
});

test('watchLive reads the blobs, the sync PR, the run and the file\'s last commit', async () => {
  const { gh } = fakeGh([
    ['GET', /^\/repos\/o\/tool\/contents\/\?ref=main$/, [{ name: 'index.html', type: 'file', sha: 'new' }]],
    ['GET', /^\/repos\/o\/site\/contents\/assets\/tools\/tool\?ref=main$/, [{ name: 'index.html', type: 'file', sha: 'old' }]],
    ['GET', /^\/repos\/o\/site\/pulls\?state=all/, [{ html_url: 'p', state: 'open', merged_at: null, head: { sha: 's' } }]],
    ['GET', /^\/repos\/o\/site\/commits\/s\/check-runs/, { check_runs: [run('e2e', 1, 'completed', 'success')] }],
    ['GET', /^\/repos\/o\/site\/commits\/s\/status$/, { statuses: [] }],
    ['GET', /\/actions\/workflows\/site-sync\.yml\/runs/, { workflow_runs: [{ status: 'completed', conclusion: 'success', created_at: '2026-12-21T19:00:00Z' }] }],
    ['GET', /^\/repos\/o\/tool\/commits\?/, [{ commit: { committer: { date: '2026-12-21T15:00:00Z' } } }]]]);
  assert.equal((await W.watchLive(gh, CFG, NOW)).action, 'wait'); // 1 h since the run, not 5 h since the commit
  assert.equal((await W.watchLive(gh, CFG, NOW + 3 * HOUR)).action, 'problem');
});

test('watchLive counts the grace period from when an open sync PR was opened', async () => {
  const { gh } = fakeGh([
    ['GET', /^\/repos\/o\/tool\/contents\/\?ref=main$/, [{ name: 'index.html', type: 'file', sha: 'new' }]],
    ['GET', /^\/repos\/o\/site\/contents\//, [{ name: 'index.html', type: 'file', sha: 'old' }]],
    ['GET', /^\/repos\/o\/site\/pulls\?state=all/, [{ html_url: 'p', state: 'open', merged_at: null,
      created_at: '2026-12-20T20:00:00Z', head: { sha: 's' } }]],
    ['GET', /\/actions\/workflows\/site-sync\.yml\/runs/, { workflow_runs: [{ status: 'completed', conclusion: 'success', created_at: '2026-12-21T19:00:00Z' }] }],
    ['GET', /^\/repos\/o\/tool\/commits\?/, [{ commit: { committer: { date: '2026-12-21T19:00:00Z' } } }]]]);
  const decision = await W.watchLive(gh, CFG, NOW);
  assert.equal(decision.action, 'problem');
  assert.match(decision.reasons[0], /24\.0 h/);
});

test('live: a closed sync PR waits while a newer run is still going', () => {
  const closed = { url: 'u', state: 'closed', merged: false };
  for (const status of ['queued', 'in_progress'])
    assert.equal(W.syncDecision({ ...base, since: NOW, syncPr: closed, lastRun: { status, conclusion: null } }).action, 'wait');
});

test('the issue opens, updates only when the reasons change, reopens, and closes', async () => {
  const problem = { action: 'problem', reasons: ['The live copy has differed from main for 4.0 h (limit 3 h).'] };
  const text = W.issueBody(problem, { ...CFG, runUrl: 'https://example.com/run/1' });
  assert.match(text, /Written by the scheduled site watch on behalf of @Adam-S-Daniel/);

  let f = fakeGh([['POST', /\/issues$/, { number: 3 }]]);
  assert.equal(await W.actOnIssue(f.gh, CFG, problem, null, text), 'opened #3');
  assert.deepEqual(f.calls[0][2].labels, ['site-sync']);

  const later = W.issueBody({ action: 'problem', reasons: ['The live copy has differed from main for 5.5 h (limit 3 h).'] },
    { ...CFG, runUrl: 'https://example.com/run/2' });
  f = fakeGh([]);
  assert.equal(await W.actOnIssue(f.gh, CFG, problem, { number: 3, state: 'open', body: text }, later), '#3 unchanged');
  const other = W.issueBody({ action: 'problem', reasons: ['The newest sync PR was closed without merging: u'] }, CFG);
  assert.equal(await W.actOnIssue(f.gh, CFG, problem, { number: 3, state: 'open', body: text }, other), 'updated #3');

  f = fakeGh([]);
  assert.equal(await W.actOnIssue(f.gh, CFG, problem, { number: 3, state: 'closed', body: '' }, text), 'reopened #3');
  assert.equal(f.calls[0][2].state, 'open');

  f = fakeGh([]);
  assert.equal(await W.actOnIssue(f.gh, CFG, { action: 'ok', reasons: [] }, { number: 3, state: 'open', body: text }, ''), 'closed #3');
  assert.deepEqual(f.calls.map(c => c[0]), ['POST', 'PATCH']);
  assert.equal(await W.actOnIssue(f.gh, CFG, { action: 'wait', reasons: [] }, { number: 3, state: 'open', body: text }, ''), 'no issue change');
});

test('findIssue ignores pull requests and other titles', async () => {
  const { gh } = fakeGh([['GET', /\/issues\?/, [
    { number: 3, title: W.TITLE, state: 'closed', pull_request: {} },
    { number: 4, title: 'other', state: 'open' },
    { number: 5, title: W.TITLE, state: 'closed', body: 'b' }]]]);
  assert.deepEqual(await W.findIssue(gh, CFG), { number: 5, state: 'closed', body: 'b' });
});

test('API errors carry the status only; a GET 404 reads as absent', async () => {
  const gh = W.client({ token: 't', fetchImpl: async () => ({ ok: false, status: 403 }) });
  await assert.rejects(gh('GET', '/repos/o/r/pulls?x=1'), err => err.message === 'GitHub API GET /repos/o/r/pulls: HTTP 403');
  const missing = W.client({ token: 't', fetchImpl: async () => ({ ok: false, status: 404 }) });
  assert.equal(await missing('GET', '/repos/o/r/contents/x'), null);
  await assert.rejects(missing('POST', '/repos/o/r/statuses/s', {}), /HTTP 404/);
});

const wfDir = path.join(__dirname, '..', '.github', 'workflows');
const load = f => YAML.parse(fs.readFileSync(path.join(wfDir, f), 'utf8'));

test('site-watch.yml: scheduler-dispatched, minimal permissions, no expressions in run blocks', () => {
  const wf = load('site-watch.yml');
  assert.deepEqual(wf.permissions, { contents: 'read', 'pull-requests': 'read', statuses: 'write', issues: 'write', actions: 'read' });
  const sched = YAML.parse(fs.readFileSync(path.join(__dirname, '..', '.github', 'scheduler.yml'), 'utf8'));
  assert.ok(sched['site-watch.yml'].schedules.length && !wf.on.schedule && 'workflow_dispatch' in wf.on);
  for (const s of wf.jobs.watch.steps) if (s.run) assert.ok(!s.run.includes('${{'), `step "${s.name}" interpolates an expression into run`);
  for (const k of ['SITE_REPO', 'TOOL_SLUG', 'STATUS_CONTEXT']) assert.ok(wf.env[k], `${k} is set`);
});

test('site-watch.yml: runs queue rather than overlap; site-preview.yml teardown holds no repo permission', () => {
  assert.deepEqual(load('site-watch.yml').concurrency, { group: 'site-watch', 'cancel-in-progress': false });
  assert.deepEqual(load('site-preview.yml').jobs.teardown.permissions, {});
});

test('site-preview.yml marks the same status context pending on each mirrored head', () => {
  const wf = load('site-preview.yml');
  assert.equal(wf.permissions.statuses, 'write');
  const step = wf.jobs.mirror.steps.find(s => s.name === 'Mark site-checks pending on this head');
  assert.ok(step, 'the pending-status step exists');
  assert.match(step.if, /steps\.sync\.outputs\.changed == 'true'/);
  assert.match(step.run, new RegExp(`context=${load('site-watch.yml').env.STATUS_CONTEXT}\\b`));
  assert.match(step.run, /state=pending/);
});

test('the PRs opened on the site begin with a TLDR heading, which its required agent-checks demands', () => {
  for (const [file, job] of [['site-preview.yml', 'mirror'], ['site-sync.yml', null]]){
    const jobs = load(file).jobs;
    const step = (job ? jobs[job] : Object.values(jobs)[0]).steps.find(s => /gh pr create/.test(s.run || ''));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-pr-'));
    try {
      // a stand-in gh that keeps the body of the PR it is told to create
      fs.writeFileSync(path.join(dir, 'gh'), `#!/usr/bin/env bash
if [ "$1 $2" = "pr create" ]; then
  while [ $# -gt 0 ]; do [ "$1" = --body ] && printf '%s' "$2" >"$BODY_FILE"; shift; done
fi
`, { mode: 0o755 });
      const body = path.join(dir, 'body');
      execFileSync('bash', ['-c', step.run], { cwd: path.join(__dirname, '..'), stdio: 'ignore',
        env: { PATH: `${dir}:${process.env.PATH}`, BODY_FILE: body, SITE_REPO: 'o/site', PREVIEW_BRANCH: 'b', SYNC_BRANCH: 'b',
          PR_NUMBER: '1', HEAD_SHA: 'a'.repeat(40), SRC_TITLE: 't', COMMENT_MARKER: '<!-- m -->', REPO_TOKEN: 'x', PREVIOUS: '',
          GITHUB_REPOSITORY: 'o/tool', GITHUB_SHA: 'b'.repeat(40), GITHUB_SERVER_URL: 'https://example.com', GITHUB_RUN_ID: '1' } });
      assert.match(fs.readFileSync(body, 'utf8'), /^## TLDR\n\n\S/, file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

const netError = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });

test('client: a GET that gets no response is tried again (issue #176)', async () => {
  let calls = 0;
  const waits = [];
  const gh = W.client({ token: 't', sleep: async ms => { waits.push(ms); },
    fetchImpl: async () => { if (++calls < 3) throw netError(); return { ok: true, status: 200, json: async () => ({ n: 1 }) }; } });
  assert.deepEqual(await gh('GET', '/repos/o/tool/pulls?state=open'), { n: 1 });
  assert.equal(calls, 3);
  assert.equal(waits.length, 2);
});

test('client: the retries end, a write is not retried, and the error names the call', async () => {
  let calls = 0;
  const gh = W.client({ token: 't', sleep: async () => {}, fetchImpl: async () => { calls++; throw netError(); } });
  await assert.rejects(gh('GET', '/repos/o/tool/pulls?state=open'),
    { message: 'GitHub API GET /repos/o/tool/pulls: no response (ECONNRESET)' });
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(gh('POST', '/repos/o/tool/issues', {}), /POST \/repos\/o\/tool\/issues: no response/);
  assert.equal(calls, 1);
});
