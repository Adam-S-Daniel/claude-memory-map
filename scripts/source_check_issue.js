#!/usr/bin/env node
// Turns one run of the cited-sentence check into at most one action on one tracking issue,
// so a changed Anthropic page is noticed without anyone running the check by hand.
//
//   node scripts/source_check_issue.js results.json
//
// results.json is the output of `node scripts/check_sources.js --json`. The script reads
// the tracking issue (label `source-check`) and the previous run of this workflow on the
// same branch, through the GitHub REST API with GITHUB_TOKEN, then:
//   - a cited sentence is GONE            -> open (or reopen) the issue, or comment on it
//   - a page is UNREACHABLE, nothing GONE -> comment if the issue is open; otherwise open it
//                                            only when the previous run was unreachable too
//   - everything confirmed                -> comment and close the issue if it is open
// It prints UNREACHABLE_ONCE=true to $GITHUB_OUTPUT when this run saw an unreachable page
// and opened nothing, which the workflow records as a step the next run reads back.
'use strict';
const fs = require('fs');

const LABEL = 'source-check';
const TITLE = 'A sentence the memory map cites is gone from Anthropic\'s pages';
const MARKER = '<!-- source-check -->';
// The workflow step whose success marks "this run saw an unreachable page and opened nothing".
const ONCE_STEP = 'Record an unreachable page';

function classify(results){
  const gone = [], unreachable = [];
  for (const r of results){
    if (r.error) unreachable.push(r);
    else for (const q of r.missing) gone.push({ source: r.source, url: r.url, ...q });
  }
  return { gone, unreachable };
}

// The decision, kept free of I/O so tests can pin every branch.
// issue: { number, state: 'open'|'closed' } or null; previousUnreachable: boolean
function decide({ results, issue, previousUnreachable }){
  const { gone, unreachable } = classify(results);
  const open = issue && issue.state === 'open';
  if (gone.length) return { action: open ? 'comment' : (issue ? 'reopen' : 'create'), gone, unreachable };
  if (unreachable.length){
    if (open) return { action: 'comment', gone, unreachable };
    if (previousUnreachable) return { action: issue ? 'reopen' : 'create', gone, unreachable };
    return { action: 'none', unreachableOnce: true, gone, unreachable };
  }
  return { action: open ? 'close' : 'none', gone, unreachable };
}

function body({ gone, unreachable }, runUrl){
  const lines = [MARKER];
  if (!gone.length && !unreachable.length){
    lines.push('Every cited sentence was confirmed on its page again. Closing.');
  } else {
    if (gone.length){
      lines.push('These sentences are no longer on the page the map cites. Re-read the page, then fix the map or `data/sources.json`.', '');
      for (const g of gone) lines.push(`- **${g.source}/${g.id}**: "${g.text}"`, `  - backs: ${g.backs}`, `  - page: ${g.url}`);
      lines.push('');
    }
    if (unreachable.length){
      lines.push(gone.length ? 'These pages could not be fetched:' : 'These pages could not be fetched on two runs in a row:', '');
      for (const u of unreachable) lines.push(`- **${u.source}**: ${u.error} (${u.url})`);
      lines.push('');
    }
  }
  if (runUrl) lines.push(`Run: ${runUrl}`);
  lines.push('', '<sub>🤖 Written by the scheduled source check on behalf of @Adam-S-Daniel</sub>');
  return lines.join('\n');
}

// Minimal REST client over fetch; errors carry only the status, never a response body.
function client({ token, repo, fetchImpl = fetch, api = 'https://api.github.com' }){
  return async function gh(method, path, payload){
    const res = await fetchImpl(`${api}${path.replace('{repo}', repo)}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
                 'x-github-api-version': '2022-11-28', 'user-agent': 'claude-memory-map source check' },
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub API ${method} ${path.split('?')[0]}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
}

async function findIssue(gh){
  const list = await gh('GET', `/repos/{repo}/issues?labels=${LABEL}&state=all&sort=created&direction=desc&per_page=10`);
  const mine = list.filter(i => !i.pull_request && i.title === TITLE);
  return mine.length ? { number: mine[0].number, state: mine[0].state } : null;
}

// Did the previous completed run of this workflow on this branch record an unreachable page?
async function previousWasUnreachable(gh, { workflowFile, branch, runId }){
  const runs = await gh('GET', `/repos/{repo}/actions/workflows/${workflowFile}/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=10`);
  const prev = (runs.workflow_runs || []).find(r => String(r.id) !== String(runId));
  if (!prev) return false;
  const jobs = await gh('GET', `/repos/{repo}/actions/runs/${prev.id}/jobs`);
  return (jobs.jobs || []).some(j => (j.steps || []).some(s => s.name === ONCE_STEP && s.conclusion === 'success'));
}

async function act(gh, decision, issue, runUrl){
  const text = body(decision, runUrl);
  switch (decision.action){
    case 'create': {
      const made = await gh('POST', '/repos/{repo}/issues', { title: TITLE, body: text, labels: [LABEL] });
      return `opened #${made.number}`;
    }
    case 'reopen':
      await gh('PATCH', `/repos/{repo}/issues/${issue.number}`, { state: 'open' });
      await gh('POST', `/repos/{repo}/issues/${issue.number}/comments`, { body: text });
      return `reopened #${issue.number}`;
    case 'comment':
      await gh('POST', `/repos/{repo}/issues/${issue.number}/comments`, { body: text });
      return `commented on #${issue.number}`;
    case 'close':
      await gh('POST', `/repos/{repo}/issues/${issue.number}/comments`, { body: text });
      await gh('PATCH', `/repos/{repo}/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
      return `closed #${issue.number}`;
    default:
      return 'no issue change';
  }
}

async function main(argv, env){
  const results = JSON.parse(fs.readFileSync(argv[0], 'utf8'));
  for (const name of ['GITHUB_TOKEN', 'GITHUB_REPOSITORY', 'GITHUB_REF_NAME', 'GITHUB_RUN_ID', 'WORKFLOW_FILE'])
    if (!env[name]) throw new Error(`${name} is not set`);
  const gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY });
  const issue = await findIssue(gh);
  const previousUnreachable = await previousWasUnreachable(gh,
    { workflowFile: env.WORKFLOW_FILE, branch: env.GITHUB_REF_NAME, runId: env.GITHUB_RUN_ID });
  const decision = decide({ results, issue, previousUnreachable });
  const runUrl = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  const done = await act(gh, decision, issue, runUrl);
  // Counts and ids only: the page text and API bodies stay out of the log.
  process.stdout.write(`gone=${decision.gone.length} unreachable=${decision.unreachable.length} -> ${done}\n`);
  if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, `unreachable_once=${decision.unreachableOnce ? 'true' : 'false'}\n`);
}

module.exports = { decide, body, classify, client, findIssue, previousWasUnreachable, act, LABEL, TITLE, ONCE_STEP };

if (require.main === module)
  main(process.argv.slice(2), process.env).catch(err => { process.stderr.write(`${err.message}\n`); process.exitCode = 1; });
