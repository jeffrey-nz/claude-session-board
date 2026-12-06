// Shared helpers for the wiki tools: front matter, slugs, page discovery. No dependencies, so the tools run on
// macOS, Linux and Windows with plain `node`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PAGES = path.join(ROOT, 'pages');
export const SECTIONS = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'sections.json'), 'utf8')).sections;

// Front matter: `key: value` lines between --- fences. An indented block (Claude memory's `metadata:`) is
// flattened, so metadata.type reads as `type` unless the top level already has one. Lists are `[a, b]` or JSON.
export function parse(text) {
  const m = text.replace(/^﻿/, '').match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\s*)([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const [, indent, key, raw] = kv;
    if (raw === '') continue;
    let v = raw.trim();
    if (/^".*"$/.test(v)) { try { v = JSON.parse(v); } catch { v = v.slice(1, -1); } }
    else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
    else if (/^\[.*\]$/.test(v)) { try { v = JSON.parse(v); } catch { v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean); } }
    if (indent && key in meta) continue;
    meta[key] = v;
  }
  return { meta, body: m[2] };
}

const q = (v) => (/^[\w .,/()&+@-]*$/.test(v) && !/^[\s-]/.test(v) ? v : JSON.stringify(v));
export function render(meta, body) {
  const order = ['title', 'description', 'section', 'type', 'sources', 'updated'];
  const keys = [...order.filter((k) => k in meta), ...Object.keys(meta).filter((k) => !order.includes(k))];
  const lines = keys.map((k) => `${k}: ${Array.isArray(meta[k]) ? JSON.stringify(meta[k]) : q(String(meta[k]))}`);
  return `---\n${lines.join('\n')}\n---\n\n${body.trim()}\n`;
}

export const slugify = (s) => String(s).toLowerCase().replace(/\.md$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Every page as { file, rel, slug, section, meta, body }.
export function pages() {
  const out = [];
  if (!fs.existsSync(PAGES)) return out;
  for (const section of fs.readdirSync(PAGES)) {
    const dir = path.join(PAGES, section);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md') && x !== 'README.md').sort()) {
      const file = path.join(dir, f);
      const { meta, body } = parse(fs.readFileSync(file, 'utf8'));
      out.push({ file, rel: `pages/${section}/${f}`, slug: f.slice(0, -3), section, meta, body });
    }
  }
  return out;
}

// [[name]] links (Claude memory's style) → relative markdown links, when the target page exists.
// A memory's `name` (project-laptop-bridge-lane) and its file (project_laptop_bridge_lane) slug the same way.
export function linkify(body, fromSection, bySlug) {
  return body.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (all, name, label) => {
    const key = slugify(name);
    const p = bySlug.get(key) || bySlug.get(key.replace(/^(project|feedback|reference|user)-/, ''));
    if (!p) return all;
    const href = p.section === fromSection ? `${p.slug}.md` : `../${p.section}/${p.slug}.md`;
    return `[${label || p.meta.title || name}](${href})`;
  });
}
