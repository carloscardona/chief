// Playbooks: how a kind of job was done well, saved so Chief can do it the same way next time.
// Each one is a Markdown file in ~/.chief/playbooks/ with a short header, so the user can read and
// edit them anywhere. Chief finds them by name and "use when", follows them in its briefs, and
// improves them when it learns something.
import crypto from 'node:crypto';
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

const HEADER_KEYS = ['name', 'description', 'use_when', 'created', 'updated', 'uses', 'last_used', 'reviewed', 'last_problem', 'last_problem_note', 'flagged'] as const;

const DAY = 86_400_000;
/** Used this many times and not looked over in STALE_DAYS: worth a quick review. */
export const STALE_USES = 3;
export const STALE_DAYS = 60;
/** Not used in this long: suggest deleting it. */
export const UNUSED_DAYS = 90;

/** Why a playbook needs a look now, if it does. A key changes only when the reason is new. */
export function reviewReason(p: Omit<PlaybookInfo, 'review'> & { created?: number }, now = Date.now()): { kind: 'problem' | 'stale' | 'unused'; key: string; text: string } | null {
  const reviewed = Math.max(p.reviewedAt ?? 0, p.created ?? 0) || p.updatedAt;
  const days = (t: number) => Math.floor((now - t) / DAY);
  if (p.lastProblem && p.lastProblem.at > reviewed)
    return {
      kind: 'problem',
      key: `problem:${p.lastProblem.at}`,
      text: `hit a problem on its last run (${days(p.lastProblem.at) <= 0 ? 'today' : days(p.lastProblem.at) === 1 ? 'yesterday' : `${days(p.lastProblem.at)} days ago`}): ${p.lastProblem.note}`,
    };
  if (p.uses >= STALE_USES && now - reviewed > STALE_DAYS * DAY)
    return { kind: 'stale', key: `stale:${reviewed}`, text: `used ${p.uses} times, and not looked over in ${days(reviewed)} days; check its steps still match how things are done` };
  const lastTouch = Math.max(p.lastUsed ?? 0, reviewed);
  if (now - lastTouch > UNUSED_DAYS * DAY) return { kind: 'unused', key: `unused:${lastTouch}`, text: `not used in ${days(lastTouch)} days; delete it if it's no longer needed` };
  return null;
}

/** What a playbook says, fingerprinted: changes to its steps count, being used or reviewed doesn't. */
export const contentHash = (p: { name: string; description: string; useWhen: string; body: string }) =>
  crypto.createHash('sha256').update([p.name, p.description, p.useWhen, p.body.trim()].join('\0')).digest('hex').slice(0, 16);

function parse(slug: string, raw: string, mtime: number): Playbook {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw.replace(/\r\n/g, '\n'));
  const head: Record<string, string> = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) head[kv[1]] = kv[2].replace(/^"(.*)"$/, '$1');
  }
  const p = {
    slug,
    name: head.name || slug.replace(/-/g, ' '),
    description: head.description || '',
    useWhen: head.use_when || '',
    uses: Number(head.uses) || 0,
    lastUsed: head.last_used ? Date.parse(head.last_used) || undefined : undefined,
    updatedAt: head.updated ? Date.parse(head.updated) || mtime : mtime,
    reviewedAt: head.reviewed ? Date.parse(head.reviewed) || undefined : undefined,
    lastProblem: head.last_problem && Date.parse(head.last_problem) ? { at: Date.parse(head.last_problem), note: head.last_problem_note || 'no details' } : undefined,
    flagged: head.flagged || undefined,
    body: (m ? m[2] : raw).trim(),
  };
  return { ...p, hash: contentHash(p) };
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
    reviewed: p.reviewedAt ? new Date(p.reviewedAt).toISOString() : undefined,
    last_problem: p.lastProblem ? new Date(p.lastProblem.at).toISOString() : undefined,
    last_problem_note: p.lastProblem ? oneLine(p.lastProblem.note).slice(0, 200) : undefined,
    flagged: p.flagged,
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
      const { body: _b, created, ...info } = p;
      const why = reviewReason({ ...info, created: created ? Date.parse(created) || undefined : undefined });
      return [{ ...info, ...(why ? { review: { kind: why.kind, text: why.text } } : {}) }];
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
    inTurn.add(slug);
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
  const p: Omit<Playbook, 'hash'> = {
    slug,
    name,
    description: input.description ?? old?.description ?? '',
    useWhen: input.useWhen ?? old?.useWhen ?? '',
    uses: old?.uses ?? 0,
    lastUsed: old?.lastUsed,
    updatedAt: Date.now(),
    // A new playbook is saved after the user said yes: that counts as looking it over. Chief changing
    // one later doesn't, but a change made after a problem is Chief's fix for it.
    reviewedAt: old ? old.reviewedAt : Date.now(),
    lastProblem: undefined,
    flagged: old?.flagged,
    body,
  };
  const text = serialize({ ...p, hash: '' }, old?.created);
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(`That playbook is over ${MAX_BYTES / 1000} KB. Keep it to the steps, sources and lessons that matter.`);
  fs.writeFileSync(fileFor(slug), text);
  refreshPlaybooks();
  return slug;
}

/** The user looked it over and it's fine. */
export function markReviewed(slug: string) {
  const p = read(slug);
  if (!p) throw new Error(`No playbook "${slug}".`);
  p.reviewedAt = Date.now();
  p.lastProblem = undefined;
  fs.writeFileSync(fileFor(slug), serialize(p, p.created));
  refreshPlaybooks();
}

/** Following it went wrong: an agent started for it failed, or Chief had to work around a step. */
export function recordProblem(slug: string, note: string) {
  const p = read(slug);
  if (!p) return;
  p.lastProblem = { at: Date.now(), note: oneLine(note).slice(0, 200) || 'no details' };
  fs.writeFileSync(fileFor(slug), serialize(p, p.created));
  refreshPlaybooks();
}

/** Note that a check-in raised this reason, so the next one doesn't repeat it. */
export function markFlagged(slug: string, key: string) {
  const p = read(slug);
  if (!p || p.flagged === key) return;
  p.flagged = key;
  fs.writeFileSync(fileFor(slug), serialize(p, p.created));
  refreshPlaybooks();
}

/** Playbooks a check-in should raise: they need a look, and this reason hasn't been raised yet. */
export function playbooksToReview(now = Date.now()) {
  return listPlaybooks().flatMap((info) => {
    const p = read(info.slug);
    if (!p) return [];
    const why = reviewReason({ ...p, created: p.created ? Date.parse(p.created) || undefined : undefined }, now);
    return why && p.flagged !== why.key ? [{ slug: p.slug, name: p.name, ...why }] : [];
  });
}

/** Playbooks Chief read in the current turn: agents it starts in that turn follow them. */
const inTurn = new Set<string>();
export const turnPlaybooks = () => [...inTurn];
export const newTurn = () => inTurn.clear();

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
  // The user edited it themselves: that's a review. Keep their text, update only the header.
  const old = read(slug);
  p.uses = old?.uses ?? p.uses;
  p.lastUsed = old?.lastUsed ?? p.lastUsed;
  p.reviewedAt = Date.now();
  p.updatedAt = Date.now();
  p.lastProblem = undefined;
  const out = serialize(p, old?.created ?? /^created:\s*(.+)$/m.exec(text)?.[1]?.trim());
  fs.writeFileSync(fileFor(slug), out);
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
