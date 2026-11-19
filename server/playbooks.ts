// Playbooks: how a kind of job was done well, saved so Chief can do it the same way next time.
// Each one is a Markdown file in ~/.chief/playbooks/ with a short header, so Carlos can read and
// edit them anywhere. Chief finds them by name and "use when", follows them in its briefs, and
// improves them when it learns something.
import fs from 'node:fs';
import path from 'node:path';
import type { PlaybookInfo } from '../shared/types.ts';
import { HOME, changed, slugify, state } from './store.ts';

export const PLAYBOOKS = path.join(HOME, 'playbooks');
fs.mkdirSync(PLAYBOOKS, { recursive: true });
const MAX_BYTES = 20_000;

interface Playbook extends PlaybookInfo {
  body: string;
}

const HEADER_KEYS = ['name', 'description', 'use_when', 'created', 'updated', 'uses', 'last_used'] as const;

function parse(slug: string, raw: string, mtime: number): Playbook {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'));
  const head: Record<string, string> = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) head[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
  }
  return {
    slug,
    name: head.name || slug.replace(/-/g, ' '),
    description: head.description || '',
    useWhen: head.use_when || '',
    uses: Number(head.uses) || 0,
    lastUsed: head.last_used ? Date.parse(head.last_used) || undefined : undefined,
    updatedAt: head.updated ? Date.parse(head.updated) || mtime : mtime,
    body: (m ? m[2] : raw).trim(),
  };
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
/** YYYY-MM-DD in this Mac's time zone. */
const day = (t: number) => new Date(t).toLocaleDateString('en-CA');

function serialize(p: Playbook, created?: string): string {
  const head: Record<(typeof HEADER_KEYS)[number], string | number | undefined> = {
    name: oneLine(p.name),
    description: oneLine(p.description),
    use_when: oneLine(p.useWhen),
    created: created ?? day(Date.now()),
    updated: day(p.updatedAt),
    uses: p.uses,
    last_used: p.lastUsed ? day(p.lastUsed) : undefined,
  };
  const lines = HEADER_KEYS.filter((k) => head[k] !== undefined && head[k] !== '').map((k) => `${k}: ${head[k]}`);
  return `---\n${lines.join('\n')}\n---\n\n${p.body.trim()}\n`;
}

const fileFor = (slug: string) => {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) throw new Error(`"${slug}" isn't a playbook name. Call list_playbooks for the names.`);
  return path.join(PLAYBOOKS, `${slug}.md`);
};

function read(slug: string): (Playbook & { created?: string }) | null {
  const f = fileFor(slug);
  try {
    const raw = fs.readFileSync(f, 'utf8');
    const p = parse(slug, raw, fs.statSync(f).mtimeMs);
    return { ...p, created: /^created:\s*(.+)$/m.exec(raw)?.[1]?.trim() };
  } catch {
    return null;
  }
}

/** All playbooks, newest change first. Read from disk each time, so edits made elsewhere show up. */
export function listPlaybooks(): PlaybookInfo[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(PLAYBOOKS).filter((n) => n.endsWith('.md'));
  } catch {
    /* none yet */
  }
  return names
    .flatMap((n) => {
      const slug = n.slice(0, -3);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) return [];
      const p = read(slug);
      if (!p) return [];
      const { body: _b, created: _c, ...info } = p;
      return [info];
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function refreshPlaybooks() {
  state.playbooks = listPlaybooks();
  changed();
}

/** The whole playbook. `use` counts it as used (Chief is following it). */
export function getPlaybook(slug: string, use = false): Playbook {
  const p = read(slug);
  if (!p) throw new Error(`No playbook "${slug}". Call list_playbooks for the names.`);
  if (use) {
    p.uses++;
    p.lastUsed = Date.now();
    fs.writeFileSync(fileFor(slug), serialize(p, p.created));
    refreshPlaybooks();
  }
  const { created: _c, ...rest } = p;
  return rest;
}

/** Make a new playbook, or replace one (same slug). Returns its slug. */
export function savePlaybook(input: { slug?: string; name: string; description?: string; useWhen?: string; body: string }, mode: 'create' | 'update' | 'any' = 'any'): string {
  const name = oneLine(String(input.name ?? ''));
  if (!name) throw new Error('A playbook needs a name.');
  const body = String(input.body ?? '').trim();
  if (!body) throw new Error('A playbook needs its steps.');
  const slug = input.slug || slugify(name);
  const old = read(slug);
  if (mode === 'create' && old) throw new Error(`There's already a playbook "${slug}" (${old.name}). Use update_playbook to change it, or pick another name.`);
  if (mode === 'update' && !old) throw new Error(`No playbook "${slug}" to update. Call list_playbooks for the names.`);
  const p: Playbook = {
    slug,
    name,
    description: input.description ?? old?.description ?? '',
    useWhen: input.useWhen ?? old?.useWhen ?? '',
    uses: old?.uses ?? 0,
    lastUsed: old?.lastUsed,
    updatedAt: Date.now(),
    body,
  };
  const text = serialize(p, old?.created);
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(`That playbook is over ${MAX_BYTES / 1000} KB. Keep it to the steps, sources and lessons that matter.`);
  fs.writeFileSync(fileFor(slug), text);
  refreshPlaybooks();
  return slug;
}

export function deletePlaybook(slug: string) {
  fs.rmSync(fileFor(slug), { force: true });
  refreshPlaybooks();
}

/** The file as it is on disk, for the editor. */
export const playbookFile = (slug: string) => fs.readFileSync(fileFor(slug), 'utf8');

/** Save the file as the user edited it (header and all). */
export function writePlaybookFile(slug: string, text: string) {
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(`Playbooks can be up to ${MAX_BYTES / 1000} KB.`);
  const p = parse(slug, text, Date.now());
  if (!p.body) throw new Error('The playbook has no steps.');
  fs.writeFileSync(fileFor(slug), text.endsWith('\n') ? text : text + '\n');
  refreshPlaybooks();
}

refreshPlaybooks();
// Pick up files added or edited outside Chief.
setInterval(() => {
  const next = listPlaybooks();
  if (JSON.stringify(next) !== JSON.stringify(state.playbooks)) {
    state.playbooks = next;
    changed();
  }
}, 30_000).unref();
