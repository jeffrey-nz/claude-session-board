#!/usr/bin/env node
// Keep an eye on your public GitHub repos and hand anything new to a session on the board.
//
//   node gh-watch.mjs              check every repo in gh-watch.json; post a board note for what is new
//   node gh-watch.mjs --dry-run    say what would be posted, post nothing, keep the state as it was
//   node gh-watch.mjs --summary    also post the weekly numbers (stars, forks, views, clones, referrers)
//
// New pull requests, issues, comments, forks and stars become one board note per run, addressed to the repo's
// steward in gh-watch.json and woken (--wake), so a session reviews a PR the day it arrives instead of weeks later.
// The note never asks the session to merge, close or reply: those stay the owner's call. Run it on ONE always-on
// machine (launchd or cron, every couple of hours): its state is per machine, in ~/.session-board-ghwatch.json.
// Needs `gh` signed in.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  const fs = await import('node:fs');
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1).filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'gh-watch.json'), 'utf8'));
const STATE_FILE = path.join(os.homedir(), '.session-board-ghwatch.json');
const dry = process.argv.includes('--dry-run');
const summary = process.argv.includes('--summary');

const gh = (args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000, maxBuffer: 32 << 20 }) || 'null');
const ghPages = (url) => gh(['--paginate', '--slurp', url]).flat();
let state = {}; try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { /* first run */ }

for (const { repo, to, why, guide } of CONFIG.repos) {
  const s = state[repo] || {};
  const first = !s.checkedAt;
  const since = s.checkedAt || new Date(Date.now() - 30 * 864e5).toISOString();
  const lines = [];

  const info = gh([`repos/${repo}`]);
  const issues = ghPages(`repos/${repo}/issues?state=open&per_page=100`);
  const prs = issues.filter((i) => i.pull_request);
  const openIssues = issues.filter((i) => !i.pull_request);
  const seen = new Set(s.seen || []);
  const fresh = (i) => !seen.has(i.number);
  for (const p of prs.filter(fresh)) lines.push(`- NEW PR #${p.number} by ${p.user.login}: "${p.title}" ${p.html_url}`);
  for (const i of openIssues.filter(fresh)) lines.push(`- NEW ISSUE #${i.number} by ${i.user.login}: "${i.title}" ${i.html_url}`);
  // Comments from anyone but the owner, on any issue or PR, since the last run (a contributor's reply needs an answer).
  const comments = [
    ...ghPages(`repos/${repo}/issues/comments?since=${since}&per_page=100`),
    ...ghPages(`repos/${repo}/pulls/comments?since=${since}&per_page=100`),
  ].filter((c) => c.user && c.user.login !== info.owner.login && !(s.commentIds || []).includes(c.id));
  for (const c of comments) lines.push(`- COMMENT by ${c.user.login} on ${c.html_url}: "${String(c.body).replace(/\s+/g, ' ').slice(0, 160)}"`);
  if (info.forks_count > (s.forks ?? info.forks_count)) lines.push(`- forks ${s.forks} → ${info.forks_count}`);
  if (info.stargazers_count > (s.stars ?? info.stargazers_count)) lines.push(`- stars ${s.stars} → ${info.stargazers_count}`);

  let numbers = '';
  if (summary) {
    const v = gh([`repos/${repo}/traffic/views`]);
    const c = gh([`repos/${repo}/traffic/clones`]);
    const refs = gh([`repos/${repo}/traffic/popular/referrers`]).map((r) => `${r.referrer} ${r.uniques}`).join(', ');
    numbers = `Last 14 days: ${v.uniques} visitors (${v.count} views), ${c.uniques} cloners. Stars ${info.stargazers_count}, forks ${info.forks_count}, open PRs ${prs.length}, open issues ${openIssues.length}. Referrers: ${refs || 'none'}.`;
  }

  const needsAction = lines.some((l) => /NEW PR|NEW ISSUE|COMMENT/.test(l));
  if (lines.length || numbers) {
    const body = [
      `${repo}${first ? ' (first check: everything open is listed)' : ''}${why ? ` — ${why}` : ''}`,
      '',
      ...lines,
      ...(numbers ? ['', numbers] : []),
      '',
      `What to do${guide ? ` (${guide})` : ''}:`,
      '- A PR: review it the same day (scope, lockfile sources, tests on a merge with current main, a real-world check),',
      '  then tell the owner your recommendation. Do not merge, close, push to the branch or comment publicly without',
      '  their go-ahead.',
      '- An issue or comment: draft the reply and give it to the owner; reproduce a bug first if you can.',
    ].join('\n');
    const subject = needsAction ? `${repo.split('/')[1]}: ${lines.filter((l) => /NEW|COMMENT/.test(l)).length} new (PR / issue / comment) to look at` : `${repo.split('/')[1]}: ${numbers ? 'weekly numbers' : lines.join(' ').replace(/^- /, '')}`;
    if (dry) console.log(`[dry-run] to ${to}${needsAction ? ' (wake)' : ''}: ${subject}\n${body}\n`);
    else {
      const tmp = path.join(os.tmpdir(), `gh-watch-${process.pid}.md`);
      fs.writeFileSync(tmp, body);
      execFileSync(process.execPath, [path.join(ROOT, 'board.mjs'), 'post', '--to', to, '--subject', subject, '--body-file', tmp,
        ...(needsAction ? ['--wake', '--repo', repo.split('/')[1]] : [])], { stdio: 'inherit', timeout: 120000 });
      fs.rmSync(tmp, { force: true });
    }
  } else console.log(`${repo}: nothing new`);

  if (!dry) state[repo] = {
    checkedAt: new Date().toISOString(),
    seen: issues.map((i) => i.number),
    commentIds: [...(s.commentIds || []), ...comments.map((c) => c.id)].slice(-500),
    stars: info.stargazers_count,
    forks: info.forks_count,
  };
}
if (!dry) fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
