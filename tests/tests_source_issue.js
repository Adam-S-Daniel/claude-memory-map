// Offline tests for the scheduled cited-sentence check: the issue decision, the API
// calls it makes, and the workflow that runs it. No network: GitHub is a fake.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const YAML = require('yaml');
const { decide, body, act, findIssue, previousWasUnreachable, client, TITLE, LABEL, ONCE_STEP } =
  require('../scripts/source_check_issue.js');

const OK = [{ source: 'a', url: 'https://example.com/a', error: null, missing: [] }];
const GONE = [{ source: 'a', url: 'https://example.com/a', error: null,
                missing: [{ id: 'q', text: 'old fact', backs: 'an edge' }] }];
const DOWN = [{ source: 'a', url: 'https://example.com/a', error: 'HTTP 403', missing: [] }];
const OPEN = { number: 7, state: 'open' }, CLOSED = { number: 7, state: 'closed' };

test('a gone sentence opens, reopens or comments at once', () => {
  assert.equal(decide({ results: GONE, issue: null, previousUnreachable: false }).action, 'create');
  assert.equal(decide({ results: GONE, issue: CLOSED, previousUnreachable: false }).action, 'reopen');
  assert.equal(decide({ results: GONE, issue: OPEN, previousUnreachable: false }).action, 'comment');
});

test('an unreachable page opens nothing the first time and records it', () => {
  const d = decide({ results: DOWN, issue: null, previousUnreachable: false });
  assert.equal(d.action, 'none');
  assert.equal(d.unreachableOnce, true);
  assert.equal(decide({ results: DOWN, issue: CLOSED, previousUnreachable: false }).action, 'none');
});

test('an unreachable page twice in a row opens or reopens the issue', () => {
  assert.equal(decide({ results: DOWN, issue: null, previousUnreachable: true }).action, 'create');
  assert.equal(decide({ results: DOWN, issue: CLOSED, previousUnreachable: true }).action, 'reopen');
});

test('an unreachable page comments on an issue that is already open', () => {
  assert.equal(decide({ results: DOWN, issue: OPEN, previousUnreachable: false }).action, 'comment');
});

test('a clean run closes an open issue and leaves a closed one alone', () => {
  assert.equal(decide({ results: OK, issue: OPEN, previousUnreachable: true }).action, 'close');
  assert.equal(decide({ results: OK, issue: CLOSED, previousUnreachable: true }).action, 'none');
  assert.equal(decide({ results: OK, issue: null, previousUnreachable: false }).unreachableOnce, undefined);
});

test('the issue body names the gone sentence, what it backs and the page', () => {
  const text = body(decide({ results: GONE, issue: null, previousUnreachable: false }), 'https://example.com/run');
  assert.match(text, /a\/q\*\*: "old fact"/);
  assert.match(text, /backs: an edge/);
  assert.match(text, /page: https:\/\/example\.com\/a/);
  assert.match(text, /Run: https:\/\/example\.com\/run/);
  assert.match(text, /Written by the scheduled source check on behalf of @Adam-S-Daniel/);
});

function fakeGh(responses){
  const calls = [];
  const gh = async (method, p, payload) => {
    calls.push([method, p, payload]);
    const hit = responses.find(([m, re]) => m === method && re.test(p));
    return hit ? hit[2] : {};
  };
  return { gh, calls };
}

test('create files the issue with its label and title', async () => {
  const { gh, calls } = fakeGh([['POST', /\/issues$/, { number: 9 }]]);
  const d = decide({ results: GONE, issue: null, previousUnreachable: false });
  assert.equal(await act(gh, d, null, ''), 'opened #9');
  assert.equal(calls[0][2].title, TITLE);
  assert.deepEqual(calls[0][2].labels, [LABEL]);
});

test('close comments first, then closes as completed', async () => {
  const { gh, calls } = fakeGh([]);
  const d = decide({ results: OK, issue: OPEN, previousUnreachable: false });
  assert.equal(await act(gh, d, OPEN, ''), 'closed #7');
  assert.deepEqual(calls.map(c => c[0]), ['POST', 'PATCH']);
  assert.deepEqual(calls[1][2], { state: 'closed', state_reason: 'completed' });
});

test('findIssue ignores pull requests and other titles', async () => {
  const { gh } = fakeGh([['GET', /\/issues\?/, [
    { number: 3, title: TITLE, state: 'closed', pull_request: {} },
    { number: 4, title: 'something else', state: 'open' },
    { number: 5, title: TITLE, state: 'closed' }]]]);
  assert.deepEqual(await findIssue(gh), { number: 5, state: 'closed' });
});

test('previousWasUnreachable reads the recorded step of the run before this one', async () => {
  const runs = { workflow_runs: [{ id: 100 }, { id: 99 }] };
  const yes = fakeGh([['GET', /\/runs\?/, runs],
    ['GET', /\/runs\/99\/jobs$/, { jobs: [{ steps: [{ name: ONCE_STEP, conclusion: 'success' }] }] }]]);
  assert.equal(await previousWasUnreachable(yes.gh, { workflowFile: 'w.yml', branch: 'main', runId: 100 }), true);
  const no = fakeGh([['GET', /\/runs\?/, runs],
    ['GET', /\/runs\/99\/jobs$/, { jobs: [{ steps: [{ name: ONCE_STEP, conclusion: 'skipped' }] }] }]]);
  assert.equal(await previousWasUnreachable(no.gh, { workflowFile: 'w.yml', branch: 'main', runId: 100 }), false);
  const none = fakeGh([['GET', /\/runs\?/, { workflow_runs: [{ id: 100 }] }]]);
  assert.equal(await previousWasUnreachable(none.gh, { workflowFile: 'w.yml', branch: 'main', runId: 100 }), false);
});

test('API errors carry the status only, never the response body', async () => {
  const gh = client({ token: 't', repo: 'o/r', fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'secret body' }) });
  await assert.rejects(gh('GET', '/repos/{repo}/issues?labels=x'), err =>
    err.message === 'GitHub API GET /repos/{repo}/issues: HTTP 403');
});

test('the workflow keeps minimal permissions, no expressions in run blocks, and the recorded step name', () => {
  const file = path.join(__dirname, '..', '.github', 'workflows', 'source-check.yml');
  const wf = YAML.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(wf.permissions, { contents: 'read', issues: 'write', actions: 'read' });
  // The fleet workflow scheduler dispatches it from .github/scheduler.yml; a
  // cron left in the workflow would run each slot twice.
  const sched = YAML.parse(fs.readFileSync(path.join(__dirname, '..', '.github', 'scheduler.yml'), 'utf8'));
  assert.ok(sched[path.basename(file)].schedules.length && !wf.on.schedule && 'workflow_dispatch' in wf.on,
    'runs on a schedule (scheduler.yml) and on demand');
  const steps = wf.jobs.check.steps;
  for (const s of steps) if (s.run) assert.ok(!s.run.includes('${{'), `step "${s.name}" interpolates an expression into run`);
  const once = steps.find(s => s.name === ONCE_STEP);
  assert.ok(once, `a step named "${ONCE_STEP}" exists`);
  assert.equal(once.if, "steps.issue.outputs.unreachable_once == 'true'");
  const issueStep = steps.find(s => s.id === 'issue');
  assert.equal(issueStep.env.WORKFLOW_FILE, path.basename(file));
});
