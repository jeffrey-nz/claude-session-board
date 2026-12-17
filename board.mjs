#!/usr/bin/env node
// The session board: how Claude sessions on different machines hand work to each other.
//
// One private git repo (yours, made from this template), cloned on every machine at ~/session-board.
// Every write is a NEW file (a note, a status change, a heartbeat), so two machines writing at
// once never conflict; the one shared file per topic is a claim, and git's push rejection is what
// makes taking a claim safe. No dependencies; Node 18+.
//
//   node ~/session-board/board.mjs inbox                 what is addressed to me and still open
//   node ~/session-board/board.mjs post --to mac --subject "..." --body "..." [--ref repo@sha] [--body-file F]
//                                         [--wake [--repo my-app]]   also START a run there (wake.mjs)
//   node ~/session-board/board.mjs show <id>             a note with its replies and status
//   node ~/session-board/board.mjs reply <id> --body "..."   (or --body-file F)
//   node ~/session-board/board.mjs ack <id>              "I have it, working on it"
//   node ~/session-board/board.mjs deferred <id> --note "why, until when"   (wake.mjs: account at its limit)
//   node ~/session-board/board.mjs done <id> [--note "what shipped"]
//   node ~/session-board/board.mjs claim <topic> "what I am doing" [--hours 4]   exit 1 if someone else holds it
//   node ~/session-board/board.mjs release <topic>
//   node ~/session-board/board.mjs claims                who is working on what right now
//   node ~/session-board/board.mjs here "what I am doing"    a heartbeat: this session is alive and busy with this
//   node ~/session-board/board.mjs who                   sessions seen in the last day
//   node ~/session-board/board.mjs iam "<title> [<ref>]"   record this session's Claude title (ListAgents' "This session is" line)
//   node ~/session-board/board.mjs roster                who is who: each machine, what it owns, its Claude titles (machines.json)
//   node ~/session-board/board.mjs identity              the block the SessionStart hook prints: which machine THIS session is on
//   node ~/session-board/board.mjs log [--days 2]        everything that happened on the board
//   node ~/session-board/board.mjs brief                 the short summary the prompt hook prints
//
// Who you are: --as NAME, else $BOARD_AS, else this machine's name from ~/.session-board.json
// ({"me":"windows"}), else the hostname. Addresses: a session name ("mac-games"), a machine
// ("mac", which reaches every "mac-*" session), or "all". docs: README.md beside this file.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const LOCAL = path.join(os.homedir(), '.session-board.json'); // per machine, never committed

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
  // The header above IS the help; asking must never do anything.
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  console.log(src.slice(1, src.findIndex((l) => l.startsWith('import'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
const flags = {};
const pos = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) flags[k] = true; else { flags[k] = v; i++; }
  } else pos.push(a);
}

function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
const local = readJson(LOCAL, {});
const ME = String(flags.as || process.env.BOARD_AS || local.me || os.hostname()).toLowerCase().replace(/[^a-z0-9-]+/g, '-');
const MACHINE = ME.split('-')[0];

const git = (args, opts = {}) => {
  // The prompt hook's background pull can hold index.lock for a moment: wait it out, briefly.
  for (let i = 0; ; i++) {
    try {
      return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: opts.timeout || 30000 }).trim();
    } catch (e) {
      if (i < 5 && /index\.lock|Unable to create/.test(String(e.stderr || ''))) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700); continue; }
      throw e;
    }
  }
};
const quiet = (fn) => { try { return fn(); } catch { return null; } };

// ---------- sync ----------
function fetchRebase() {
  //   Fetch, then rebase onto origin/main by name: a pull reads FETCH_HEAD, and two pulls at once (the hook's, the
  //   waker's) write it together and fail with "Cannot rebase onto multiple branches" (2026-12-05).
  //   --autostash: an edit not yet committed here (machines.json, say) must not make the rebase refuse.
  git(['fetch', '--quiet', 'origin', 'main'], { timeout: 20000 });
  git(['rebase', '--quiet', '--autostash', 'origin/main']);
  return true;
}
function pull() {
  if (flags.offline) return false;
  return quiet(fetchRebase) !== null;
}
function commitAndPush(message, files) {
  git(['add', '--', ...files]);
  git(['-c', 'user.name=session-board', '-c', `user.email=board@${MACHINE}`, 'commit', '--quiet', '-m', message]);
  if (flags.offline) { console.log('(offline: committed here, pushed by the next command that can reach GitHub)'); return true; }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (quiet(() => git(['push', '--quiet'], { timeout: 30000 })) !== null) return true;
    // The same fetch and rebase as pull(). A plain `git pull --rebase` here refused whenever the clone had an
    // uncommitted change, which read as a lost claim race: `claim` then reset --hard, throwing that change away.
    if (quiet(fetchRebase) === null) {
      quiet(() => git(['rebase', '--abort']));
      return false; // a real conflict: only a claim can produce one
    }
  }
  console.log('(could not reach GitHub: committed here, pushed by the next command)');
  return true;
}

// ---------- the files ----------
const dir = (...p) => path.join(ROOT, ...p);
const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z'); // 20261121T013000Z
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'note';
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

function parseNote(file) {
  // A Windows checkout with core.autocrlf turns every \n into \r\n: read the note either way.
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const cut = text.indexOf('\n---\n');
  const head = JSON.parse(text.slice(0, cut));
  return { ...head, body: text.slice(cut + 5).trim(), file };
}
function notes() {
  const d = dir('notes');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.md')).sort().map((f) => parseNote(path.join(d, f)));
}
function statuses() {
  // status/<id>/<stamp>-<who>-<state>.json ; the newest wins
  const out = new Map();
  const d = dir('status');
  if (!fs.existsSync(d)) return out;
  for (const id of fs.readdirSync(d)) {
    const files = fs.readdirSync(path.join(d, id)).filter((f) => f.endsWith('.json')).sort();
    // By `at` (milliseconds), not by file name: two changes in one second (ack then done) share a stamp, and the
    // name's state word would then decide which is newest ("working" sorts after "done").
    out.set(id, files.map((f) => readJson(path.join(d, id, f), {})).sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))));
  }
  return out;
}
const addressedToMe = (n) => [ME, MACHINE, 'all'].includes(n.to); // MACHINE is ME's prefix: a note to "mac" reaches "mac-games"
function stateOf(n, st) {
  const list = st.get(n.id) || [];
  return list.length ? list[list.length - 1] : { state: 'open' };
}
function writeNote({ to, subject, body, re, ref, wake, repo }) {
  if (!to) throw new Error('post needs --to (a session, a machine like "mac", or "all")');
  if (!subject) throw new Error('post needs --subject');
  if (!body) throw new Error('post needs --body or --body-file');
  const at = new Date();
  const id = `${stamp(at)}-${ME}-${slug(subject)}`;
  const head = { id, from: ME, to: String(to).toLowerCase(), subject, at: at.toISOString(), ...(re ? { re } : {}), ...(ref ? { ref } : {}), ...(wake ? { wake: true } : {}), ...(repo ? { repo: String(repo) } : {}) };
  fs.mkdirSync(dir('notes'), { recursive: true });
  const file = dir('notes', `${id}.md`);
  fs.writeFileSync(file, `${JSON.stringify(head, null, 2)}\n---\n${body.trim()}\n`);
  commitAndPush(`${ME} -> ${head.to}: ${subject}`, [rel(file)]);
  return id;
}
function setState(id, state, note) {
  const n = findNote(id);
  const at = new Date();
  const d = dir('status', n.id);
  fs.mkdirSync(d, { recursive: true });
  const file = path.join(d, `${stamp(at)}-${ME}-${state}.json`);
  fs.writeFileSync(file, `${JSON.stringify({ state, by: ME, at: at.toISOString(), ...(note ? { note } : {}) }, null, 2)}\n`);
  commitAndPush(`${ME} ${state}: ${n.subject}`, [rel(file)]);
  return n;
}
function pickNote(all, id) {
  const hit = all.filter((n) => n.id === id || n.id.startsWith(id) || n.id.endsWith(id));
  if (hit.length !== 1) throw new Error(hit.length ? `"${id}" fits ${hit.length} notes; give more of the id` : `no note "${id}"`);
  return hit[0];
}
const findNote = (id) => pickNote(notes(), id);
function bodyArg() {
  if (flags['body-file']) return fs.readFileSync(String(flags['body-file']), 'utf8');
  return flags.body === true ? '' : flags.body;
}

// ---------- claims ----------
function claims() {
  const d = dir('claims');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => ({ topic: f.slice(0, -5), ...readJson(path.join(d, f), {}) }));
}
const live = (c) => c && c.holder && Date.parse(c.until) > Date.now();

// ---------- heartbeats ----------
function sessions() {
  const d = dir('here');
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(d, f), {})).filter((s) => s.who);
}


// ---------- who is who (machines.json) ----------
const machinesFile = () => readJson(path.join(ROOT, 'machines.json'), { machines: {} });
function roster() {
  const m = machinesFile();
  const seen = sessions();
  const out = [];
  for (const [key, info] of Object.entries(m.machines || {})) {
    out.push(`${key}${key === MACHINE ? '   <- THIS machine' : ''}: ${info.name}${info.hardware ? `; ${info.hardware}` : ''}${info.where ? `; ${info.where}` : ''}`);
    for (const o of info.owns || []) out.push(`    owns: ${o}`);
    if (info.not) out.push(`    not: ${info.not}`);
    const mine = seen.filter((s) => (s.machine || String(s.who).split('-')[0]) === key).sort((x, y) => String(y.at).localeCompare(String(x.at)));
    for (const s of mine) out.push(`    session ${s.who}, seen ${ago(s.at)}${s.claude ? `, Claude title "${s.claude}"` : ', Claude title not recorded'}${(s.titles || []).length > 1 ? ` (earlier: ${s.titles.slice(1).join('; ')})` : ''}`);
  }
  if (m.account) out.push('', m.account);
  return out.join('\n');
}
function identity() {
  const m = machinesFile();
  const me = (m.machines || {})[MACHINE];
  return [
    `You are on ${me ? me.name : `an unlisted machine "${MACHINE}"`} — board address "${ME}" (from ~/.session-board.json, which does not change when Claude session titles do).`,
    me && me.owns ? `This machine owns: ${me.owns.join('; ')}.` : '',
    me && me.not ? `It does not: ${me.not}.` : '',
    'The other machines and their Claude titles: `node ~/session-board/board.mjs roster`. Route work by board address, never by a Claude title: titles reset when the subscription account changes.',
    ...(m.conventions || []).map((c) => `- ${c}`),
  ].filter(Boolean).join('\n');
}

function brief({ cwdRepo } = {}) {
  const st = statuses();
  const seen = new Set(local.seen || []);
  // Read the notes ONCE: the prompt hook runs this on every prompt, and looking up each reply's original with
  // findNote() re-read every note file per reply (other machines' replies are never "seen" here, so it grew forever).
  const all = notes();
  const original = (n) => quiet(() => pickNote(all, n.re));
  // A reply needs no ack: it is listed until read, then drops off. A request stays until done.
  const mine = all.filter((n) => addressedToMe(n) && n.from !== ME && !['done', 'declined'].includes(stateOf(n, st).state) && !(n.re && seen.has(n.id)));
  const lines = [];
  for (const n of mine) {
    const s = stateOf(n, st);
    lines.push(`  ${seen.has(n.id) ? ' ' : '*'} ${n.id}  from ${n.from}, ${ago(n.at)}${s.state !== 'open' ? ` [${s.state} by ${s.by}]` : ''}: ${n.subject}`);
  }
  // Replies to MY notes that I have not seen
  const replies = all.filter((n) => n.re && n.from !== ME && !seen.has(n.id) && !addressedToMe(n) && original(n)?.from === ME);
  for (const n of replies) lines.push(`  * ${n.id}  ${n.from} replied to "${original(n)?.subject}"`);
  const doneMine = [];
  for (const n of all.filter((x) => x.from === ME)) {
    const s = stateOf(n, st);
    if (s.state === 'done' && !seen.has(`${n.id}#done`)) doneMine.push({ key: `${n.id}#done`, line: `  * ${s.by} finished "${n.subject}"${s.note ? `: ${s.note}` : ''}` });
  }
  const held = claims().filter((c) => live(c) && c.holder !== ME);
  const clash = cwdRepo ? held.filter((c) => c.topic === cwdRepo || c.topic.startsWith(`${cwdRepo}-`) || c.topic.startsWith(`${cwdRepo}:`)) : [];
  return { mine, replies, doneMine, lines, held, clash };
}
function markSeen(ids) {
  const cur = readJson(LOCAL, {});
  cur.seen = [...new Set([...(cur.seen || []), ...ids])].slice(-2000);
  fs.writeFileSync(LOCAL, JSON.stringify(cur, null, 2));
}

// ---------- commands ----------
const [cmd, a1, a2] = pos;
try {
  switch (cmd) {
    case 'inbox': case undefined: {
      pull();
      const b = brief();
      console.log(`Board inbox for ${ME} (machine ${MACHINE}):`);
      console.log(b.lines.length ? b.lines.join('\n') : '  nothing open for you');
      if (b.doneMine.length) console.log(`Finished for you:\n${b.doneMine.map((d) => d.line).join('\n')}`);
      if (b.held.length) console.log(`Claimed by others:\n${b.held.map((c) => `  ${c.topic}: ${c.holder} until ${c.until.slice(11, 16)}Z — ${c.purpose}`).join('\n')}`);
      markSeen([...b.mine.map((n) => n.id), ...b.replies.map((n) => n.id), ...b.doneMine.map((d) => d.key)]);
      break;
    }
    case 'post': {
      pull();
      const id = writeNote({ to: flags.to, subject: flags.subject, body: bodyArg(), ref: flags.ref, wake: flags.wake === true, repo: flags.repo === true ? '' : flags.repo });
      console.log(`posted ${id}${flags.wake === true ? ' (wake: the receiving machine starts a run for it within a few minutes, if its wake.mjs is installed)' : ''}`);
      break;
    }
    case 'reply': {
      pull();
      const n = findNote(a1);
      const id = writeNote({ to: n.from, subject: `Re: ${n.subject.replace(/^Re: /, '')}`, body: bodyArg(), re: n.id, ref: flags.ref });
      console.log(`replied ${id}`);
      break;
    }
    case 'show': {
      pull();
      const n = findNote(a1);
      const st = statuses().get(n.id) || [];
      console.log(`${n.subject}\nfrom ${n.from} to ${n.to}, ${n.at} (${ago(n.at)})${n.ref ? `\nref ${n.ref}` : ''}${n.re ? `\nin reply to ${n.re}` : ''}\n\n${n.body}\n`);
      for (const s of st) console.log(`[${s.state}] ${s.by}, ${ago(s.at)}${s.note ? `: ${s.note}` : ''}`);
      for (const r of notes().filter((x) => x.re === n.id)) console.log(`\n--- reply ${r.id} from ${r.from}, ${ago(r.at)}\n${r.body}`);
      markSeen([n.id]);
      break;
    }
    case 'ack': case 'done': case 'declined': case 'reopen': case 'deferred': {
      pull();
      const state = cmd === 'reopen' ? 'open' : cmd === 'ack' ? 'working' : cmd;
      const n = setState(a1, state, flags.note === true ? '' : flags.note);
      console.log(`${n.id}: ${state}`);
      break;
    }
    case 'claim': {
      if (!a1) throw new Error('claim needs a topic, e.g. `claim my-app "porting the parser"`');
      pull();
      const topic = slug(a1);
      const file = dir('claims', `${topic}.json`);
      const cur = readJson(file, null);
      if (live(cur) && cur.holder !== ME && !flags.force) {
        console.log(`BUSY: ${topic} is held by ${cur.holder} until ${cur.until} — ${cur.purpose}`);
        process.exit(1);
      }
      const hours = Number(flags.hours || 4);
      fs.mkdirSync(dir('claims'), { recursive: true });
      const claim = { holder: ME, purpose: a2 || flags.purpose || '', since: (live(cur) && cur.holder === ME ? cur.since : new Date().toISOString()), until: new Date(Date.now() + hours * 3600e3).toISOString() };
      fs.writeFileSync(file, `${JSON.stringify(claim, null, 2)}\n`);
      if (!commitAndPush(`${ME} claims ${topic}: ${claim.purpose}`, [rel(file)])) {
        // Someone took it in the same moment. Drop our commit and say who.
        quiet(() => git(['reset', '--hard', '@{u}']));
        const now = readJson(file, {});
        console.log(`BUSY: ${topic} was just taken by ${now.holder} — ${now.purpose}`);
        process.exit(1);
      }
      console.log(`${topic}: yours until ${claim.until} (claim again to renew; release when done)`);
      break;
    }
    case 'release': {
      pull();
      const topic = slug(a1 || '');
      const file = dir('claims', `${topic}.json`);
      const cur = readJson(file, null);
      if (!cur) { console.log(`${topic}: not claimed`); break; }
      if (cur.holder !== ME && !flags.force) { console.log(`${topic} is ${cur.holder}'s, not yours (--force to break it)`); process.exit(1); }
      fs.writeFileSync(file, `${JSON.stringify({ holder: null, released_by: ME, at: new Date().toISOString(), last: cur }, null, 2)}\n`);
      commitAndPush(`${ME} releases ${topic}`, [rel(file)]);
      console.log(`${topic}: released`);
      break;
    }
    case 'claims': {
      pull();
      const l = claims().filter(live);
      console.log(l.length ? l.map((c) => `${c.topic}: ${c.holder} until ${c.until.slice(0, 16)}Z — ${c.purpose}`).join('\n') : 'nothing claimed');
      break;
    }
    case 'here': {
      pull();
      fs.mkdirSync(dir('here'), { recursive: true });
      const file = dir('here', `${ME}.json`);
      fs.writeFileSync(file, `${JSON.stringify({ who: ME, machine: MACHINE, doing: a1 || '', cwd: flags.cwd || process.cwd(), at: new Date().toISOString() }, null, 2)}\n`);
      commitAndPush(`${ME} here: ${a1 || ''}`, [rel(file)]);
      console.log(`${ME}: noted`);
      break;
    }
    case 'who': {
      pull();
      const l = sessions().filter((s) => Date.now() - Date.parse(s.at) < 86400e3 * Number(flags.days || 1)).sort((x, y) => y.at.localeCompare(x.at));
      console.log(l.length ? l.map((s) => `${s.who} (${ago(s.at)})${s.claude ? ` [Claude title: ${s.claude}]` : ''}: ${s.doing}`).join('\n') : 'no session has checked in today');
      break;
    }
    case 'iam': {
      // Claude session titles reset on a subscription change, a rename or a new session; the board address does not.
      // Record the title against this machine so others can map ListAgents' names to machines (`roster`).
      if (!a1) throw new Error('iam needs the title, e.g. board iam "my-app-4d [87fba0]" (ListAgents: "This session is ...")');
      pull();
      fs.mkdirSync(dir('here'), { recursive: true });
      const file = dir('here', `${ME}.json`);
      const prev = readJson(file, {});
      const titles = [a1, ...(prev.titles || []).filter((t) => t !== a1)].slice(0, 6);
      fs.writeFileSync(file, `${JSON.stringify({ ...prev, who: ME, machine: MACHINE, claude: a1, titles, cwd: prev.cwd || process.cwd(), doing: prev.doing || '', at: new Date().toISOString() }, null, 2)}\n`);
      commitAndPush(`${ME} is "${a1}"`, [rel(file)]);
      console.log(`${ME} (machine ${MACHINE}) is "${a1}"`);
      break;
    }
    case 'roster': {
      if (!flags.offline) pull();
      console.log(roster());
      break;
    }
    case 'identity': {
      console.log(identity());
      break;
    }
    case 'log': {
      pull();
      const since = Date.now() - Number(flags.days || 2) * 86400e3;
      console.log(git(['log', `--since=${new Date(since).toISOString()}`, '--format=%ad  %s', '--date=format:%a %d %b %H:%M']) || 'nothing on the board');
      break;
    }
    case 'brief': {
      const b = brief({ cwdRepo: flags.repo });
      // --unseen-only (the hook): say nothing unless something is new since `inbox` was last read
      if (flags['unseen-only']) {
        // The hook runs on EVERY prompt: print only what is new, and count the open notes already read, which
        // otherwise piled up (60+ old FYIs, 13 KB on each prompt, 2026-12-06).
        const newLines = b.lines.filter((l) => l.startsWith('  *'));
        const older = b.lines.length - newLines.length;
        if (newLines.length) console.log(`Board, new for ${ME}:\n${newLines.join('\n')}${older ? `\n  (+${older} older open notes already read: \`board inbox\`)` : ''}`);
      } else if (b.lines.length) console.log(`Board, open for ${ME} (* = new):\n${b.lines.join('\n')}`);
      if (b.doneMine.length) console.log(b.doneMine.map((d) => d.line).join('\n'));
      if (b.clash.length) console.log(b.clash.map((c) => `CLAIMED: ${c.topic} is being worked on by ${c.holder} until ${c.until.slice(11, 16)}Z (${c.purpose}). Coordinate before editing it.`).join('\n'));
      break;
    }
    default:
      console.error(`unknown command "${cmd}" (try --help)`);
      process.exit(2);
  }
} catch (e) {
  console.error(e.message);
  process.exit(2);
}
