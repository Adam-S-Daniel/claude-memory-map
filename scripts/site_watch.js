#!/usr/bin/env node
// Watches what this tool's two site workflows leave behind in the site repo, so a
// failure there is seen here (issue #156):
//
//   1. Preview mirrors. site-preview.yml mirrors each open PR's index.html to a draft
//      PR in the site repo and reports `mirror` green once it is pushed. This script
//      reads the site's checks on that mirror and sets a commit status (STATUS_CONTEXT)
//      on the source PR's head: pending until they finish, then success or failure.
//      It is not a required check; it is the signal that the merge will not go live.
//   2. The live copy. site-sync.yml opens a `tool-sync/*` PR with auto-merge and reports
//      green at once. This script compares the site main's vendored file with this
//      repo's main. When they differ past GRACE_HOURS, or sooner when a site check on
//      the sync PR failed or the sync run failed, it opens (or updates) one issue here;
//      once they match again it closes that issue.
//
//   node scripts/site_watch.js
//
// Everything tool-specific comes from env (see CONFIG below), so the script copies to
// another tool repo with site-sync.yml and site-preview.yml unchanged.
'use strict';
const fs = require('fs');

const MARKER = '<!-- site-watch -->';
const TITLE = 'The live site is not showing this repo\'s main';
const BAD = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);
const GOOD = new Set(['success', 'neutral', 'skipped']);

function config(env){
  const slug = env.TOOL_SLUG;
  const cfg = {
    repo: env.GITHUB_REPOSITORY, siteRepo: env.SITE_REPO, slug,
    sourceFile: env.SOURCE_FILE || 'index.html',
    assetDir: env.ASSET_DIR || `assets/tools/${slug}`,
    previewPrefix: env.PREVIEW_PREFIX || `tool-preview/${slug}-pr-`,
    syncBranch: env.SYNC_BRANCH || `tool-sync/${slug}`,
    syncWorkflow: env.SYNC_WORKFLOW || 'site-sync.yml',
    context: env.STATUS_CONTEXT || 'site-checks',
    label: env.ISSUE_LABEL || 'site-sync',
    graceHours: Number(env.GRACE_HOURS || 3),
  };
  for (const [k, v] of Object.entries(cfg)) if (v === undefined || v === '' || Number.isNaN(v)) throw new Error(`${k} is not set`);
  return cfg;
}

// --- Pure decisions (tests pin every branch) ---

// checkRuns: the check-runs API list for one sha; statuses: the combined-status API's
// `statuses` (already the latest per context). A re-run leaves several check runs with
// one name in one check suite, so only the newest of each counts; the same name in
// another suite (a second trigger) is a check of its own.
function summarizeChecks(checkRuns, statuses){
  const latest = new Map();
  for (const r of checkRuns || []){
    const key = `${r.check_suite?.id}/${r.name}`;
    if (!latest.has(key) || r.id > latest.get(key).id) latest.set(key, r);
  }
  // A run cancelled or gone stale says nothing once a newer run of its name exists, whichever suite that is in.
  const superseded = r => ['cancelled', 'stale'].includes(r.conclusion) &&
    [...latest.values()].some(other => other.name === r.name && other.id > r.id);
  const failed = [], pending = [];
  for (const r of latest.values()){
    if (superseded(r)) continue;
    if (r.status !== 'completed') pending.push(r.name);
    else if (BAD.has(r.conclusion)) failed.push({ name: r.name, url: r.html_url || r.details_url });
    else if (!GOOD.has(r.conclusion)) pending.push(r.name);
  }
  for (const s of statuses || []){
    if (s.state === 'pending') pending.push(s.context);
    else if (s.state === 'failure' || s.state === 'error') failed.push({ name: s.context, url: s.target_url });
  }
  // No check runs yet reads as pending even when a legacy status is in: the site's
  // deploy-preview status lands before its Actions checks are created.
  const state = failed.length ? 'failure' : (pending.length || !latest.size) ? 'pending' : 'success';
  return { state, failed, pending };
}

function clip(text, max = 140){ return text.length <= max ? text : `${text.slice(0, max - 1)}…`; }

// mirror: { number, url } or null; sameBuild: the mirror holds this head's file.
function previewStatus({ mirror, sameBuild, checks }){
  if (!mirror) return null; // site-preview.yml has not mirrored this PR (no index.html change, or no token)
  if (!sameBuild) return { state: 'pending', target_url: mirror.url,
    description: clip(`Preview mirror #${mirror.number} does not hold this head's build yet`) };
  if (checks.state === 'failure') return { state: 'failure', target_url: checks.failed[0].url || mirror.url,
    description: clip(`Site checks fail on preview mirror #${mirror.number}: ${checks.failed.map(f => f.name).join(', ')}`) };
  if (checks.state === 'pending') return { state: 'pending', target_url: mirror.url,
    description: clip(`Site checks still running on preview mirror #${mirror.number}`) };
  return { state: 'success', target_url: mirror.url, description: `Site checks pass on preview mirror #${mirror.number}` };
}

// sourceBlob/liveBlob: git blob shas of this repo's main file and the site main's copy
// (liveBlob null when the site has no copy). syncPr: the newest site PR from the sync
// branch, with its summarized checks. lastRun: the newest site-sync run on main.
// since: when the current main file started waiting to go live.
function syncDecision({ sourceBlob, liveBlob, syncPr, lastRun, since, now, graceHours }){
  if (sourceBlob === liveBlob) return { action: 'ok', reasons: [] };
  const reasons = [];
  if (lastRun && lastRun.status === 'completed' && lastRun.conclusion !== 'success')
    reasons.push(`The latest \`site-sync\` run ended \`${lastRun.conclusion}\`: ${lastRun.html_url}`);
  if (syncPr && syncPr.state === 'open' && syncPr.checks.state === 'failure')
    reasons.push(`Site checks fail on the sync PR ${syncPr.url}: ${syncPr.checks.failed.map(f => `[${f.name}](${f.url})`).join(', ')}`);
  // A run still going has not opened its PR yet, so an earlier closed one says nothing about it.
  const running = lastRun && lastRun.status !== 'completed';
  if (syncPr && syncPr.state === 'closed' && !syncPr.merged && !running)
    reasons.push(`The newest sync PR was closed without merging: ${syncPr.url}`);
  const hours = since ? (now - since) / 3600e3 : Infinity;
  if (hours > graceHours)
    reasons.push(since ? `The live copy has differed from main for ${hours.toFixed(1)} h (limit ${graceHours} h).`
                       : 'The live copy differs from main and no `site-sync` run is on record.');
  if (liveBlob === null) reasons.push('The site has no vendored copy of this tool on its main.');
  return reasons.length ? { action: 'problem', reasons } : { action: 'wait', reasons };
}

function issueBody(decision, ctx){
  const lines = [MARKER,
    `This repo's \`main\` has a newer \`${ctx.sourceFile}\` than the copy on ${ctx.siteRepo}'s \`main\`, so the live tool is stale.`, ''];
  for (const r of decision.reasons) lines.push(`- ${r}`);
  lines.push('', 'Fix the cause, then let `site-sync` run again (re-run it from the Actions tab if nothing else changes `main`). This issue closes itself once the live copy matches.');
  if (ctx.runUrl) lines.push('', `Last checked by: ${ctx.runUrl}`);
  lines.push('', '<sub>🤖 Written by the scheduled site watch on behalf of @Adam-S-Daniel</sub>');
  return lines.join('\n');
}

// --- GitHub I/O ---

// Waits before each retry of a GET whose request never got an answer (issue #176).
const RETRY_DELAYS_MS = [1000, 5000];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Minimal REST client over fetch; errors carry only the status or a network error
// code, never a response body. Writes are not retried: one may already have landed.
function client({ token, fetchImpl = fetch, api = 'https://api.github.com', sleep = pause }){
  return async function gh(method, path, payload){
    let res;
    for (let attempt = 0; !res; attempt++){
      try {
        res = await fetchImpl(`${api}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json',
                     'x-github-api-version': '2022-11-28', 'user-agent': 'site-watch' },
          body: payload ? JSON.stringify(payload) : undefined,
        });
      } catch (err){
        if (method !== 'GET' || attempt >= RETRY_DELAYS_MS.length)
          throw new Error(`GitHub API ${method} ${path.split('?')[0]}: no response (${err.cause?.code || err.name})`);
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
    if (res.status === 404 && method === 'GET') return null;
    if (!res.ok) throw new Error(`GitHub API ${method} ${path.split('?')[0]}: HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
}

// The blob sha of dir/name at ref, read from the directory listing (works for files
// over 1 MB, which the single-file contents API will not return).
async function blobSha(gh, repo, dir, name, ref){
  const list = await gh('GET', `/repos/${repo}/contents/${dir}?ref=${encodeURIComponent(ref)}`);
  const hit = Array.isArray(list) && list.find(e => e.name === name && e.type === 'file');
  return hit ? hit.sha : null;
}

async function checksFor(gh, repo, sha){
  const runs = await gh('GET', `/repos/${repo}/commits/${sha}/check-runs?per_page=100`);
  const combined = await gh('GET', `/repos/${repo}/commits/${sha}/status`);
  return summarizeChecks(runs ? runs.check_runs : [], combined ? combined.statuses : []);
}

async function changesFile(gh, repo, number, file){
  for (let page = 1; page <= 30; page++){
    const files = await gh('GET', `/repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`) || [];
    if (files.some(f => f.filename === file)) return true;
    if (files.length < 100) return false;
  }
  return false;
}

function splitPath(p){ const i = p.lastIndexOf('/'); return i < 0 ? ['', p] : [p.slice(0, i), p.slice(i + 1)]; }

async function watchPreviews(gh, cfg){
  const owner = cfg.siteRepo.split('/')[0];
  const prs = await gh('GET', `/repos/${cfg.repo}/pulls?state=open&per_page=100`) || [];
  const [dir, name] = splitPath(cfg.sourceFile);
  const done = [];
  for (const pr of prs){
    if (pr.head.repo?.full_name !== cfg.repo) continue;
    const mirrors = await gh('GET', `/repos/${cfg.siteRepo}/pulls?state=open&head=${owner}:${encodeURIComponent(cfg.previewPrefix + pr.number)}`) || [];
    const m = mirrors[0];
    let status = null;
    if (m){
      const [same, mirrored] = await Promise.all([
        blobSha(gh, cfg.repo, dir, name, pr.head.sha),
        blobSha(gh, cfg.siteRepo, cfg.assetDir, name, m.head.sha)]);
      // A later push dropped the file change: an open mirror is left over, and the
      // merge changes nothing on the site. Same test as site-preview's relevance step.
      if (!(await changesFile(gh, cfg.repo, pr.number, cfg.sourceFile))){ done.push(`#${pr.number}: no site change`); continue; }
      const sameBuild = same !== null && same === mirrored;
      status = previewStatus({ mirror: { number: m.number, url: m.html_url }, sameBuild,
        checks: sameBuild ? await checksFor(gh, cfg.siteRepo, m.head.sha) : null });
    }
    if (!status){ done.push(`#${pr.number}: no mirror`); continue; }
    const current = await gh('GET', `/repos/${cfg.repo}/commits/${pr.head.sha}/status`);
    const mine = (current?.statuses || []).find(s => s.context === cfg.context);
    if (mine && mine.state === status.state && mine.description === status.description){ done.push(`#${pr.number}: ${status.state} (unchanged)`); continue; }
    await gh('POST', `/repos/${cfg.repo}/statuses/${pr.head.sha}`, { ...status, context: cfg.context });
    done.push(`#${pr.number}: ${status.state}`);
  }
  return done;
}

async function findIssue(gh, cfg){
  const list = await gh('GET', `/repos/${cfg.repo}/issues?labels=${encodeURIComponent(cfg.label)}&state=all&sort=created&direction=desc&per_page=10`) || [];
  const mine = list.filter(i => !i.pull_request && i.title === TITLE);
  return mine.length ? { number: mine[0].number, state: mine[0].state, body: mine[0].body || '' } : null;
}

async function watchLive(gh, cfg, now){
  const [dir, name] = splitPath(cfg.sourceFile);
  const sourceBlob = await blobSha(gh, cfg.repo, dir, name, 'main');
  if (!sourceBlob) throw new Error(`${cfg.sourceFile} not found on main`);
  const liveBlob = await blobSha(gh, cfg.siteRepo, cfg.assetDir, name, 'main');
  const owner = cfg.siteRepo.split('/')[0];
  const syncPrs = await gh('GET', `/repos/${cfg.siteRepo}/pulls?state=all&sort=created&direction=desc&per_page=5&head=${owner}:${encodeURIComponent(cfg.syncBranch)}`) || [];
  const newest = syncPrs[0];
  const syncPr = newest && { url: newest.html_url, state: newest.state, merged: Boolean(newest.merged_at),
    checks: newest.state === 'open' ? await checksFor(gh, cfg.siteRepo, newest.head.sha) : null };
  const runs = await gh('GET', `/repos/${cfg.repo}/actions/workflows/${cfg.syncWorkflow}/runs?branch=main&per_page=1`);
  const lastRun = runs?.workflow_runs?.[0] || null;
  // When the copy first fell behind. An open sync PR is force-pushed and reused, so it
  // dates from then, whatever merged or ran since. Without one: the newer of the last
  // sync run and the last main commit that touched the file (a merge commit is not
  // listed for the path).
  const commits = await gh('GET', `/repos/${cfg.repo}/commits?sha=main&path=${encodeURIComponent(cfg.sourceFile)}&per_page=1`) || [];
  const times = [lastRun && Date.parse(lastRun.created_at), commits[0] && Date.parse(commits[0].commit.committer.date)].filter(Boolean);
  const opened = newest?.state === 'open' ? Date.parse(newest.created_at) : NaN;
  const since = opened || (times.length ? Math.max(...times) : null);
  return syncDecision({ sourceBlob, liveBlob, syncPr, lastRun, since, now, graceHours: cfg.graceHours });
}

async function actOnIssue(gh, cfg, decision, issue, text){
  const open = issue && issue.state === 'open';
  if (decision.action === 'problem'){
    if (!issue){
      const made = await gh('POST', `/repos/${cfg.repo}/issues`, { title: TITLE, body: text, labels: [cfg.label] });
      return `opened #${made.number}`;
    }
    if (!open){
      await gh('PATCH', `/repos/${cfg.repo}/issues/${issue.number}`, { state: 'open', body: text });
      await gh('POST', `/repos/${cfg.repo}/issues/${issue.number}/comments`, { body: `${MARKER}\nThe live copy is stale again; the issue body has the details.\n\n<sub>🤖 Written by the scheduled site watch on behalf of @Adam-S-Daniel</sub>` });
      return `reopened #${issue.number}`;
    }
    // Keep the body current without a comment every run; only the reasons matter.
    const strip = s => s.replace(/\n\nLast checked by: .*/, '').replace(/differed from main for [\d.]+ h/, 'differed');
    if (strip(issue.body) === strip(text)) return `#${issue.number} unchanged`;
    await gh('PATCH', `/repos/${cfg.repo}/issues/${issue.number}`, { body: text });
    return `updated #${issue.number}`;
  }
  if (decision.action === 'ok' && open){
    await gh('POST', `/repos/${cfg.repo}/issues/${issue.number}/comments`, { body: `${MARKER}\nThe live copy matches \`main\` again. Closing.\n\n<sub>🤖 Written by the scheduled site watch on behalf of @Adam-S-Daniel</sub>` });
    await gh('PATCH', `/repos/${cfg.repo}/issues/${issue.number}`, { state: 'closed', state_reason: 'completed' });
    return `closed #${issue.number}`;
  }
  return 'no issue change';
}

// Site-repo calls go through the site token; everything else through GITHUB_TOKEN.
// A fine-grained PAT without Checks or Commit statuses read gets 403 on those
// endpoints, and an expired one gets 401 everywhere, while a public site answers
// with GITHUB_TOKEN, so a site GET that gets 401 or 403 is retried with it.
function siteRouter(gh, site, siteRepo){
  return async (method, path, payload) => {
    if (!path.startsWith(`/repos/${siteRepo}/`)) return gh(method, path, payload);
    try { return await site(method, path, payload); }
    catch (err){
      if (site === gh || method !== 'GET' || !/HTTP 40[13]$/.test(err.message)) throw err;
      // A private site answers GITHUB_TOKEN with 404 (read as absent): keep the refusal.
      const retry = await gh(method, path, payload);
      if (retry === null) throw err;
      return retry;
    }
  };
}

async function main(env, now = Date.now()){
  const cfg = config(env);
  for (const name of ['GITHUB_TOKEN', 'GITHUB_RUN_ID']) if (!env[name]) throw new Error(`${name} is not set`);
  const gh = client({ token: env.GITHUB_TOKEN });
  // Site reads use the site token when there is one (the site repo may be private);
  // writes all go to this repo with GITHUB_TOKEN.
  const both = siteRouter(gh, env.SITE_TOKEN ? client({ token: env.SITE_TOKEN }) : gh, cfg.siteRepo);
  const previews = await watchPreviews(both, cfg);
  const decision = await watchLive(both, cfg, now);
  const runUrl = `${env.GITHUB_SERVER_URL || 'https://github.com'}/${cfg.repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  const issue = await findIssue(gh, cfg);
  const done = await actOnIssue(gh, cfg, decision, issue, issueBody(decision, { ...cfg, runUrl }));
  // PR numbers and states only: no API bodies in the log.
  process.stdout.write(`previews: ${previews.join('; ') || 'no open PRs'}\nlive: ${decision.action} -> ${done}\n`);
}

module.exports = { siteRouter, summarizeChecks, previewStatus, syncDecision, issueBody, client, blobSha, watchPreviews,
  watchLive, findIssue, actOnIssue, config, main, TITLE, MARKER };

if (require.main === module)
  main(process.env).catch(err => { process.stderr.write(`${err.message}\n`); process.exitCode = 1; });
