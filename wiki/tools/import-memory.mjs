#!/usr/bin/env node
// Import Claude Code memory files (~/.claude/projects/*/memory/*.md) into the wiki as pages.
//
//   node tools/import-memory.mjs --machine mac                 say what would be imported from this machine
//   node tools/import-memory.mjs --machine mac --apply         write the pages, then run tools/index.mjs
//   node tools/import-memory.mjs --machine mac --dir <memdir>  one memory folder only
//
// Each memory becomes pages/<section>/<slug>.md. The section comes from, in order: the memory's own `section:`,
// tools/import-map.json (file name → section), the project folder it came from, else `misc` (move it by hand).
// A page that already exists is NOT overwritten unless the memory is longer than the page's body: the wiki is
// edited by hand after import, and a stale copy on another machine must not undo that. Its `sources` gains this
// machine either way. Nothing is printed from the files themselves, so the dry run is safe to paste.
if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log(require_header());
  process.exit(0);
}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, PAGES, SECTIONS, parse, render, slugify, linkify, pages } from './lib.mjs';

function require_header() { return fs.readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'); }

const argv = process.argv.slice(2);
const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const machine = opt('--machine');
if (!machine) { console.error('--machine <name> is required (it is recorded in each page\'s sources)'); process.exit(2); }
const apply = argv.includes('--apply');

// tools/import-map.json (optional): "map" sends one memory file to a section; "routes" sends every memory from a
// project folder whose name matches a pattern, first match wins: [{ "match": "my-site|blog", "section": "website" }].
const IMPORT = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'import-map.json'), 'utf8')); } catch { return {}; } })();
const MAP = IMPORT.map || {};
const ROUTES = (IMPORT.routes || []).map((r) => ({ re: new RegExp(r.match, 'i'), section: r.section }));
const projectSection = (proj) => (ROUTES.find((r) => r.re.test(proj)) || { section: 'misc' }).section;

const dirs = opt('--dir') ? [opt('--dir')] : (() => {
  const base = path.join(os.homedir(), '.claude', 'projects');
  return fs.existsSync(base) ? fs.readdirSync(base).map((d) => path.join(base, d, 'memory')).filter((d) => fs.existsSync(d)) : [];
})();

// Titles: the link text in each folder's MEMORY.md index, when there is one.
const titleFromIndex = (dir, file) => {
  try {
    const idx = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8');
    const m = idx.match(new RegExp(`\\[([^\\]]+)\\]\\(${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`));
    return m ? m[1] : '';
  } catch { return ''; }
};
const human = (s) => s.replace(/^(project|feedback|reference|user)[_-]/, '').replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

const existing = new Map(pages().map((p) => [p.slug, p]));
const incoming = [];
for (const dir of dirs) {
  const project = path.basename(path.dirname(dir)).replace(/^-(Users|home)-[^-]+-?/, '').replace(/^-/, '') || 'home';
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md') && x !== 'MEMORY.md').sort()) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const { meta, body } = parse(text);
    const slug = slugify(f.replace(/^(project|feedback|reference|user)_/, ''));
    const section = meta.section || MAP[f.slice(0, -3)] || MAP[slug] || projectSection(project);
    if (!SECTIONS[section]) { console.error(`  ${f}: section "${section}" is not in tools/sections.json`); process.exitCode = 1; continue; }
    const updated = new Date(meta.modified || fs.statSync(path.join(dir, f)).mtime).toISOString().slice(0, 10);
    incoming.push({ slug, section, file: f, body, source: `${machine}:${project}`, meta: {
      title: titleFromIndex(dir, f) || human(meta.name || f.slice(0, -3)),
      description: meta.description || '',
      section,
      type: meta.type || 'note',
      updated,
    } });
  }
}

// Same slug from two projects on one machine (two checkouts kept copies): keep the longer.
const best = new Map();
for (const p of incoming) {
  const b = best.get(p.slug);
  if (!b) { best.set(p.slug, { ...p, sources: [p.source] }); continue; }
  b.sources.push(p.source);
  if (p.body.length > b.body.length) Object.assign(b, { ...p, sources: b.sources });
}

const counts = { new: 0, longer: 0, kept: 0 };
const plan = [];
for (const p of best.values()) {
  const was = existing.get(p.slug);
  const sources = [...new Set([...(was?.meta.sources || []), ...p.sources])];
  if (!was) { counts.new++; plan.push({ p, sources, write: 'new' }); continue; }
  if (p.body.trim().length > was.body.trim().length + 40) { counts.longer++; plan.push({ p, sources, write: 'longer', was }); continue; }
  counts.kept++; plan.push({ p, sources, write: 'sources', was });
}
for (const { p, write, was } of plan) {
  const where = was ? was.rel : `pages/${p.section}/${p.slug}.md`;
  console.log(`  ${write.padEnd(7)} ${where}  ← ${p.sources.join(', ')}`);
}
console.log(`${best.size} memories: ${counts.new} new, ${counts.longer} replace a shorter page, ${counts.kept} already in the wiki (sources updated)`);
if (!apply) { console.log('dry run: add --apply to write'); process.exit(0); }

// Write, then resolve [[links]] against the whole wiki.
for (const { p, sources, write, was } of plan) {
  if (write === 'sources') {
    fs.writeFileSync(was.file, render({ ...was.meta, sources }, was.body));
    continue;
  }
  const meta = was ? { ...was.meta, ...p.meta, section: was.section, sources } : { ...p.meta, sources };
  const dir = path.join(PAGES, meta.section);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${p.slug}.md`), render(meta, p.body));
}
const all = pages();
const bySlug = new Map(all.map((p) => [p.slug, p]));
for (const p of all) {
  const linked = linkify(p.body, p.section, bySlug);
  if (linked !== p.body) fs.writeFileSync(p.file, render(p.meta, linked));
}
execFileSync(process.execPath, [path.join(ROOT, 'tools', 'index.mjs')], { stdio: 'inherit' });
