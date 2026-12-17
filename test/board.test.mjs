// Two machines, one board: a bare repo stands in for GitHub, and each "machine" is a clone with its own HOME.
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const kit = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'board-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const remote = path.join(tmp, 'remote.git');
git(tmp, 'init', '--quiet', '--bare', '-b', 'main', remote);
const seed = path.join(tmp, 'seed');
fs.mkdirSync(seed);
for (const f of ['board.mjs', 'hook.mjs', 'wake.mjs', 'machines.json']) fs.copyFileSync(path.join(kit, f), path.join(seed, f));
git(seed, 'init', '--quiet', '-b', 'main');
git(seed, 'add', '.');
git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--quiet', '-m', 'seed');
git(seed, 'remote', 'add', 'origin', remote);
git(seed, 'push', '--quiet', '-u', 'origin', 'main');

function machine(name) {
  const home = path.join(tmp, `home-${name}`);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.session-board.json'), JSON.stringify({ me: name }));
  const dir = path.join(home, 'session-board');
  git(tmp, 'clone', '--quiet', remote, dir);
  const env = { ...process.env, HOME: home, USERPROFILE: home, BOARD_AS: '', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  delete env.BOARD_AS;
  const run = (...a) => spawnSync(process.execPath, [path.join(dir, 'board.mjs'), ...a], { encoding: 'utf8', env });
  const hook = (input) => spawnSync(process.execPath, [path.join(dir, 'hook.mjs')], { encoding: 'utf8', env, input: JSON.stringify(input) });
  const wake = (...a) => spawnSync(process.execPath, [path.join(dir, 'wake.mjs'), ...a], { encoding: 'utf8', env });
  return { run, hook, wake, dir };
}
const laptop = machine('laptop');
const mac = machine('mac');

test('--help prints the usage and touches nothing', () => {
  const r = laptop.run('post', '--to', 'mac', '--subject', 'x', '--body', 'y', '--help');
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /inbox/);
  assert.strictEqual(git(laptop.dir, 'log', '--oneline').trim().split('\n').length, 1, 'nothing was committed');
});

test('wake.mjs works on a new board that has no notes yet', () => {
  // Runs before any note is posted: git keeps no empty notes/ folder, so a fresh board has none.
  assert.ok(!fs.existsSync(path.join(mac.dir, 'notes')));
  const r = mac.wake('status');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /no wake notes for this machine/);
});

test('a note posted on one machine reaches the other, and its state travels back', () => {
  let r = laptop.run('post', '--to', 'mac', '--subject', 'Review the PR', '--body', 'PR 3 needs a look');
  assert.strictEqual(r.status, 0, r.stderr);
  const id = r.stdout.match(/posted (\S+)/)[1];

  r = mac.run('inbox');
  assert.match(r.stdout, /Review the PR/, r.stderr);
  assert.strictEqual(mac.run('ack', id).status, 0);
  assert.strictEqual(mac.run('done', id, '--note', 'merged').status, 0);

  r = laptop.run('inbox');
  assert.match(r.stdout, /mac finished "Review the PR": merged/);
});

test('a claim held by one machine is refused to the other until it is released', () => {
  assert.strictEqual(laptop.run('claim', 'my-app', 'refactoring').status, 0);
  const busy = mac.run('claim', 'my-app', 'also refactoring');
  assert.strictEqual(busy.status, 1);
  assert.match(busy.stdout, /BUSY: my-app is held by laptop/);
  assert.strictEqual(laptop.run('release', 'my-app').status, 0);
  assert.strictEqual(mac.run('claim', 'my-app', 'now mine').status, 0);
});

test('the SessionStart hook says which machine this is, from machines.json', () => {
  const r = mac.hook({ hook_event_name: 'SessionStart', cwd: mac.dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.match(out.additionalContext, /You are on the Mac mini/);
  assert.doesNotMatch(out.additionalContext, /shared-wiki/, 'no wiki block unless one is configured');
});

test('the prompt hook shows a new note beside the prompt', () => {
  laptop.run('post', '--to', 'mac', '--subject', 'Deploy the site', '--body', 'when tests pass');
  mac.run('log');   // any command pulls
  const r = mac.hook({ hook_event_name: 'UserPromptSubmit', prompt: 'hi', cwd: tmp, session_title: 'mac · x' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /Deploy the site/, r.stderr);
});

test('a claim survives losing a push race in a clone with an uncommitted edit', () => {
  // Another machine pushes between this one's pull and its push, so the push is rejected and the retry must fetch
  // and rebase. A pre-push hook on the laptop makes the Mac push a heartbeat at exactly that moment.
  const fwd = (p) => p.split(path.sep).join('/'); // the hook is a sh script, on Windows too
  const fired = path.join(tmp, 'pre-push-fired');
  const hookFile = path.join(laptop.dir, '.git', 'hooks', 'pre-push');
  const macHome = fwd(path.join(tmp, 'home-mac'));
  fs.writeFileSync(hookFile, `#!/bin/sh
[ -e "${fwd(fired)}" ] && exit 0
touch "${fwd(fired)}"
HOME="${macHome}" USERPROFILE="${macHome}" node "${fwd(path.join(mac.dir, 'board.mjs'))}" here "elsewhere" >/dev/null 2>&1
exit 0
`, { mode: 0o755 });
  const machines = path.join(laptop.dir, 'machines.json');
  const before = fs.readFileSync(machines, 'utf8');
  fs.writeFileSync(machines, `${before}\n`); // the owner editing machines.json, not committed yet
  try {
    const r = laptop.run('claim', 'race-topic', 'mine');
    assert.ok(fs.existsSync(fired), 'the race happened');
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /race-topic: yours until/);
    assert.match(git(laptop.dir, 'status', '--porcelain', 'machines.json'), /machines\.json/, 'the uncommitted edit is still there');
    assert.match(git(path.join(tmp, 'remote.git'), 'show', 'main:claims/race-topic.json'), /"holder": "laptop"/);
  } finally {
    fs.rmSync(hookFile, { force: true });
    fs.writeFileSync(machines, before);
  }
});
