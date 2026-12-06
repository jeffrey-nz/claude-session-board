#!/usr/bin/env node
// Lay out the wiki for reading on GitHub, and check it.
//
//   node tools/index.mjs           write the front page, every section's README, and each page's top nav line
//   node tools/index.mjs --check   change nothing; exit 1 if anything is stale or a page is malformed
//
// What it writes (never edit these by hand; edit the pages, or tools/sections.json):
// - README.md, between the INDEX markers: a map of sections (pages, last change), "start here", "recently changed".
// - pages/<section>/README.md: GitHub shows it under the folder's file list. The section's pages, grouped by kind
//   (about the owner / how they want it done / projects and history / where things are), newest first in each group.
//   The group names are `kinds` in tools/sections.json.
// - Line 1 of each page body: a breadcrumb back to its section and the front page, between nav markers.
// A page needs `title`, `description` and a `section` that matches its folder. Unresolved [[links]] are listed.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  const fs = await import('node:fs');
  console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1).filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, PAGES, SECTIONS, pages, render, slugify } from './lib.mjs';

const CONF = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'sections.json'), 'utf8'));
const TITLE = (s) => (CONF.titles || {})[s] || s;
const KINDS = Object.entries({
  user: 'About the owner',
  feedback: 'How the owner wants things done',
  project: 'Projects, decisions and history',
  reference: 'Where things are, and how-tos',
  note: 'Notes',
  ...(CONF.kinds || {}),
});
const check = process.argv.includes('--check');
const all = pages();
const problems = [];
for (const p of all) {
  if (!p.meta.title) problems.push(`${p.rel}: no title`);
  if (!p.meta.description) problems.push(`${p.rel}: no description`);
  if (p.meta.section !== p.section) problems.push(`${p.rel}: section "${p.meta.section}" but it sits in pages/${p.section}/`);
  if (!SECTIONS[p.section]) problems.push(`${p.rel}: pages/${p.section}/ is not a section in tools/sections.json`);
}
const slugs = new Set(all.map((p) => p.slug));
const dangling = new Set();
for (const p of all) for (const m of p.body.matchAll(/\[\[([a-z][\w-]+)\]\]/gi)) {
  const k = slugify(m[1]);
  if (!slugs.has(k) && !slugs.has(k.replace(/^(project|feedback|reference|user)-/, ''))) dangling.add(m[1]);
}

const esc = (s) => String(s).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
const short = (s, n = 150) => { const t = esc(s); return t.length > n ? `${t.slice(0, t.lastIndexOf(' ', n - 1) > 60 ? t.lastIndexOf(' ', n - 1) : n - 1)}…` : t; };
const date = (p) => String(p.meta.updated || '');
const newest = (a, b) => date(b).localeCompare(date(a)) || String(a.meta.title).localeCompare(String(b.meta.title));
const fmtDate = (d) => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(d); return m ? `${Number(m[3])} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m[2] - 1]} ${m[1]}` : ''; };
const entry = (p, href) => `- **[${esc(p.meta.title)}](${href})** — ${short(p.meta.description)}${date(p) ? ` <sub>${fmtDate(date(p))}</sub>` : ''}`;
const bySection = new Map(Object.keys(SECTIONS).map((k) => [k, all.filter((p) => p.section === k)]));
const writes = new Map(); // file → content

// ── each section's README ────────────────────────────────────────────────────────────────────────────────────────
for (const [key, list] of bySection) {
  if (!list.length) continue;
  const kinds = KINDS.map(([k, label]) => [label, list.filter((p) => (p.meta.type || 'note') === k || (k === 'note' && !KINDS.some(([kk]) => kk === p.meta.type)))]).filter(([, l]) => l.length);
  const recent = [...list].sort(newest).slice(0, 6);
  const out = [
    `[← All sections](../../README.md)`,
    '',
    `# ${TITLE(key)}`,
    '',
    `${SECTIONS[key]}.`,
    '',
    `**${list.length} pages** · ${kinds.map(([label, l]) => `[${label.toLowerCase()} (${l.length})](#${slugify(label)})`).join(' · ')}`,
    '',
  ];
  if (list.length > 12) out.push('## Recently changed', '', ...recent.map((p) => entry(p, `${p.slug}.md`)), '');
  for (const [label, l] of kinds) out.push(`## ${label}`, '', ...l.sort(newest).map((p) => entry(p, `${p.slug}.md`)), '');
  out.push('---', '', `<sub>Written by tools/index.mjs from each page's front matter. Edit the pages, not this list.</sub>`, '');
  writes.set(path.join(PAGES, key, 'README.md'), out.join('\n'));
}

// ── the front page ───────────────────────────────────────────────────────────────────────────────────────────────
const lastChange = (l) => l.map(date).sort().pop() || '';
const start = (CONF.start || []).map((r) => all.find((p) => `${p.section}/${p.slug}` === r)).filter(Boolean);
const recentAll = [...all].sort(newest).slice(0, 12);
const counts = [...bySection].filter(([, l]) => l.length).map(([k, l]) => `${k} ${l.length}`).join(' · ');
const index = [
  '<!-- INDEX: written by tools/index.mjs; edit the pages, not this list -->',
  '',
  '## Sections',
  '',
  '| Section | What is in it | Pages | Last change |',
  '|---|---|--:|---|',
  ...[...bySection].filter(([, l]) => l.length).map(([k, l]) => `| **[${TITLE(k)}](pages/${k}/README.md)** | ${esc(SECTIONS[k])} | ${l.length} | ${fmtDate(lastChange(l))} |`),
  '',
  '## Start here',
  '',
  ...start.map((p) => entry(p, p.rel)),
  '',
  '## Recently changed',
  '',
  ...recentAll.map((p) => `${entry(p, p.rel)} · _${TITLE(p.section)}_`),
  '',
  `<sub>${all.length} pages: ${counts}</sub>`,
  '',
  '<!-- /INDEX -->',
].join('\n');
const readme = path.join(ROOT, 'README.md');
const text = fs.readFileSync(readme, 'utf8');
writes.set(readme, text.replace(/<!-- INDEX:[\s\S]*?<!-- \/INDEX -->/, index));

// ── a breadcrumb on every page ───────────────────────────────────────────────────────────────────────────────────
for (const p of all) {
  const nav = `<!-- nav -->[← ${TITLE(p.section)}](README.md) · [All sections](../../README.md)<!-- /nav -->`;
  const body = p.body.replace(/^\s*<!-- nav -->.*?<!-- \/nav -->\s*/s, '');
  writes.set(p.file, render(p.meta, `${nav}\n\n${body.trim()}`));
}

let stale = 0;
for (const [file, content] of writes) {
  const was = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (was === content) continue;
  stale++;
  if (!check) fs.writeFileSync(file, content);
}
// A section README for a section that no longer has pages goes.
for (const d of fs.readdirSync(PAGES)) {
  const f = path.join(PAGES, d, 'README.md');
  if (fs.existsSync(f) && !writes.has(f)) { stale++; if (!check) fs.rmSync(f); }
}
if (problems.length) console.error(problems.map((x) => `  ✗ ${x}`).join('\n'));
if (dangling.size) console.log(`  ${dangling.size} links to pages not written yet (run with --dangling to list)`);
if (process.argv.includes('--dangling')) console.log([...dangling].sort().join('\n'));
if (check) {
  if (stale) console.error(`  ✗ ${stale} file(s) out of date: run node tools/index.mjs`);
  process.exit(problems.length || stale ? 1 : 0);
}
console.log(`laid out ${all.length} pages in ${[...bySection].filter(([, l]) => l.length).length} sections (${stale} file(s) written)${problems.length ? `, ${problems.length} problem(s)` : ''}`);
process.exit(problems.length ? 1 : 0);
