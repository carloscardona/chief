// Project notebooks: what was decided, facts worth keeping, what shipped, and open blockers
// (flags), in one Markdown file per project (<project folder>/NOTEBOOK.md). The file is the only
// copy: the user can edit it anywhere, and Chief reads it again when it changes. Lines Chief can't
// parse are kept as they are, and a file it can't read at all is never written.
import fs from 'node:fs';
import path from 'node:path';
import type { Agent, Notebook, NotebookEntry, NoteKind, Project } from '../shared/types.ts';
import { changed, state } from './store.ts';

const FILE = 'NOTEBOOK.md';
const SECTIONS = ['Notes', 'Decisions', 'Facts', 'Shipped', 'Flags'] as const;
type Section = (typeof SECTIONS)[number];
const SECTION_OF: Record<NoteKind, Section> = { decision: 'Decisions', fact: 'Facts', shipped: 'Shipped', flag: 'Flags' };
const PREFIX: Record<NoteKind, string> = { decision: 'd', fact: 'f', shipped: 's', flag: '!' };
const KIND_OF: Record<string, NoteKind> = { d: 'decision', f: 'fact', s: 'shipped', '!': 'flag' };
const SEP = ' · ';
/** How much of the notebook a worker's brief gets. */
export const BRIEF_CAP = 3000;
const MAX_FACTS_PER_REPORT = 5;

/** The parsed file, plus what Chief keeps but doesn't understand. */
interface Parsed extends Notebook {
  /** Lines in each section that aren't entries, kept as they are. */
  extra: Partial<Record<Section, string[]>>;
  /** Sections Chief doesn't know, kept as they are (with their heading). */
  other: string[];
  title: string;
}

const today = () => new Date().toLocaleDateString('en-CA');
const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/ · /g, ' - ').trim();

// ---------------------------------------------------------------- the file format

function parseEntry(line: string): NotebookEntry | null {
  const m = /^\s*-\s+\[([dfs!])(\d+)\]\s+(\d{4}-\d{2}-\d{2})\s+·\s+(.*)$/.exec(line);
  if (!m) return null;
  const kind = KIND_OF[m[1]];
  const e: NotebookEntry = { id: `${m[1]}${m[2]}`, kind, date: m[3], text: '' };
  const text: string[] = [];
  for (const raw of m[4].split(SEP)) {
    const p = raw.trim();
    let x: RegExpExecArray | null;
    if ((x = /^why:\s*(.*)$/i.exec(p))) e.why = x[1];
    else if ((x = /^superseded by (\S+)$/i.exec(p))) e.superseded = x[1];
    else if (/^withdrawn$/i.test(p)) e.superseded = 'withdrawn';
    else if (/^(user|chief|agent \S+)$/i.test(p) && text.length) e.source = p;
    else if (kind === 'flag' && /^open$/i.test(p)) e.status = 'open';
    else if (kind === 'flag' && (x = /^resolved (\d{4}-\d{2}-\d{2})$/i.exec(p))) ((e.status = 'resolved'), (e.resolvedOn = x[1]));
    else if (kind === 'flag' && (x = /^waiting on (user|external|agent)$/i.exec(p))) e.waitingOn = x[1].toLowerCase() as NotebookEntry['waitingOn'];
    else if (kind === 'flag' && (x = /^task (\S+)$/i.exec(p))) e.task = x[1];
    else text.push(p);
  }
  let t = text.join(SEP).replace(/^~~(.*)~~$/, '$1');
  if (kind === 'flag') {
    const r = / → (.*)$/.exec(t);
    if (r) ((e.resolution = r[1]), (t = t.slice(0, r.index)));
    e.status ??= e.resolution ? 'resolved' : 'open';
  }
  e.text = t;
  return e;
}

function entryLine(e: NotebookEntry): string {
  const parts: string[] = [];
  if (e.kind === 'flag') {
    parts.push(e.status === 'resolved' ? `resolved ${e.resolvedOn ?? today()}` : 'open');
    if (e.waitingOn) parts.push(`waiting on ${e.waitingOn}`);
    if (e.task) parts.push(`task ${e.task}`);
    parts.push(clean(e.text) + (e.resolution ? ` → ${clean(e.resolution)}` : ''));
  } else {
    parts.push(e.superseded ? `~~${clean(e.text)}~~` : clean(e.text));
    if (e.why) parts.push(`why: ${clean(e.why)}`);
    if (e.superseded) parts.push(e.superseded === 'withdrawn' ? 'withdrawn' : `superseded by ${e.superseded}`);
  }
  if (e.source) parts.push(e.source);
  return `- [${e.id}] ${e.date}${SEP}${parts.join(SEP)}`;
}

export function parseNotebook(raw: string, projectId: string, file: string): Parsed {
  const nb: Parsed = { projectId, path: file, notes: '', entries: [], extra: {}, other: [], title: '', exists: true };
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let section: Section | 'other' | null = null;
  const notes: string[] = [];
  let known = 0;
  for (const line of lines) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h) {
      const name = SECTIONS.find((s) => s.toLowerCase() === h[1].toLowerCase());
      section = name ?? 'other';
      if (name) known++;
      else nb.other.push(line);
      continue;
    }
    if (section === null) {
      const t = /^#\s+(.+)$/.exec(line);
      if (t) nb.title = t[1];
      continue; // the title and the comment under it
    }
    if (section === 'other') {
      nb.other.push(line);
      continue;
    }
    if (section === 'Notes') {
      notes.push(line);
      continue;
    }
    const e = parseEntry(line);
    if (e && SECTION_OF[e.kind] === section) nb.entries.push(e);
    else if (line.trim()) (nb.extra[section] ??= []).push(line);
  }
  nb.notes = notes.join('\n').trim();
  if (!known && raw.trim()) nb.error = `Chief couldn’t read ${FILE}: it has none of the sections (${SECTIONS.join(', ')}). Fix the file or move it aside; Chief won’t change it until then.`;
  return nb;
}

export function serializeNotebook(nb: Parsed, projectName: string): string {
  const out = [`# ${nb.title || `Notebook: ${projectName}`}`, '<!-- Kept by Chief. You can edit it: one entry per line, keep the [id]. -->', ''];
  for (const s of SECTIONS) {
    out.push(`## ${s}`);
    if (s === 'Notes') {
      if (nb.notes) out.push(nb.notes);
    } else {
      const kind = (Object.keys(SECTION_OF) as NoteKind[]).find((k) => SECTION_OF[k] === s)!;
      for (const e of nb.entries.filter((x) => x.kind === kind)) out.push(entryLine(e));
      for (const x of nb.extra[s] ?? []) out.push(x);
    }
    out.push('');
  }
  if (nb.other.length) out.push(...nb.other, '');
  return (
    out
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd() + '\n'
  );
}

// ---------------------------------------------------------------- reading and writing

const cache = new Map<string, { mtime: number; nb: Parsed }>();
const fileOf = (p: Project) => path.join(p.path, FILE);
const project = (id: string) => {
  const p = state.projects.find((x) => x.id === id);
  if (!p) throw new Error(`No project with id ${id}. Call list_projects to see valid ids.`);
  return p;
};

/** The project's notebook, read again if the file changed. A project's old free-text notes move into
 *  its first notebook. */
export function readNotebook(p: Project): Parsed {
  const file = fileOf(p);
  let mtime = 0;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    /* no file yet */
  }
  if (!mtime) {
    const nb: Parsed = { projectId: p.id, path: file, notes: '', entries: [], extra: {}, other: [], title: '', exists: false };
    if (p.notes?.trim() && fs.existsSync(p.path)) {
      nb.notes = p.notes.trim();
      write(p, nb);
      p.notes = '';
      changed();
      return cache.get(p.id)!.nb;
    }
    return nb;
  }
  const hit = cache.get(p.id);
  if (hit && hit.mtime === mtime) return hit.nb;
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e: any) {
    const nb: Parsed = { projectId: p.id, path: file, notes: '', entries: [], extra: {}, other: [], title: '', exists: true, error: `Chief couldn’t read ${FILE} (${e?.code ?? e?.message}).` };
    return nb;
  }
  const nb = parseNotebook(raw, p.id, file);
  cache.set(p.id, { mtime, nb });
  return nb;
}

function write(p: Project, nb: Parsed) {
  if (nb.error) throw new Error(nb.error);
  if (!fs.existsSync(p.path)) throw new Error(`The project folder ${p.path} is missing.`);
  const file = fileOf(p);
  fs.writeFileSync(file, serializeNotebook(nb, p.name));
  nb.exists = true;
  cache.set(p.id, { mtime: fs.statSync(file).mtimeMs, nb });
  publish(p);
}

const publicView = (nb: Parsed): Notebook => ({ projectId: nb.projectId, path: nb.path, notes: nb.notes, entries: nb.entries, error: nb.error, exists: nb.exists });

function publish(p: Project) {
  state.notebooks = { ...state.notebooks, [p.id]: publicView(readNotebook(p)) };
  changed();
}

/** Every project's notebook into state (and again when files change). */
export function refreshNotebooks() {
  const next: Record<string, Notebook> = {};
  for (const p of state.projects) next[p.id] = publicView(readNotebook(p));
  if (JSON.stringify(next) !== JSON.stringify(state.notebooks)) {
    state.notebooks = next;
    changed();
  }
}

// ---------------------------------------------------------------- changing it

/** Text that looks like a secret: card numbers, passwords, API keys. */
export function looksSecret(text: string): string | null {
  // Web addresses aren't secrets, though their paths can look like keys (…/event/1700653837DAD4F6).
  text = text.replace(/\bhttps?:\/\/\S+/gi, ' ');
  if (/(?<![\d-])(?:\d[ -]?){12,18}\d(?![\d-])/.test(text)) return 'a long number (a card number?)';
  if (/\b(password|passcode|passwd|pin|cvv|cvc|security code)\b\s*(is|:|=)/i.test(text)) return 'a password or PIN';
  if (/\b(sk|pk|rk|ghp|gho|xox[abps])[-_][A-Za-z0-9_-]{16,}/.test(text)) return 'an API key';
  for (const tok of text.match(/[A-Za-z0-9_+-]{32,}/g) ?? []) if (/[a-z]/.test(tok) && /[A-Z]/.test(tok) && /\d/.test(tok)) return 'a key or token';
  return null;
}
function noSecrets(...texts: (string | undefined)[]) {
  for (const t of texts) {
    const why = t && looksSecret(t);
    if (why) throw new Error(`That looks like it contains ${why}. Notebooks are plain files: write where to find it instead (e.g. "in the email from Hilton").`);
  }
}

function nextId(nb: Parsed, kind: NoteKind) {
  const prefix = PREFIX[kind];
  const used = nb.entries.filter((e) => e.kind === kind).map((e) => Number(e.id.slice(1)) || 0);
  // Ids in lines Chief couldn't parse still count, so a hand-written [d7] isn't reused.
  for (const x of Object.values(nb.extra).flat()) {
    const m = new RegExp(`\\[${prefix === '!' ? '!' : prefix}(\\d+)\\]`).exec(x ?? '');
    if (m) used.push(Number(m[1]));
  }
  return `${prefix}${Math.max(0, ...used) + 1}`;
}

/** Add a decision, fact or shipped deliverable. Newest first in its section. */
export function addNote(projectId: string, kind: 'decision' | 'fact' | 'shipped', text: string, why: string | undefined, source: string): string {
  const p = project(projectId);
  const t = clean(String(text ?? ''));
  if (!t) throw new Error('A note needs its text.');
  if (t.length > 500) throw new Error('Keep a note to one line (500 characters at most); put the details in a file and note where it is.');
  noSecrets(t, why);
  const nb = readNotebook(p);
  const id = nextId(nb, kind);
  nb.entries.unshift({ id, kind, date: today(), text: t, why: why ? clean(why) : undefined, source });
  write(p, nb);
  return id;
}

/** Change or remove an entry. A changed decision keeps the old one, marked superseded. */
export function reviseNote(projectId: string, id: string, change: { text?: string; why?: string; remove?: boolean }, source: string): string {
  const p = project(projectId);
  const nb = readNotebook(p);
  const e = nb.entries.find((x) => x.id === id);
  if (!e) throw new Error(`No entry ${id} in the notebook of "${p.name}". Call read_notebook for the ids.`);
  noSecrets(change.text, change.why);
  if (e.kind === 'decision') {
    if (change.remove) {
      e.superseded = 'withdrawn';
      write(p, nb);
      return id;
    }
    if (change.text && clean(change.text) !== e.text) {
      const nid = nextId(nb, 'decision');
      e.superseded = nid;
      nb.entries.unshift({ id: nid, kind: 'decision', date: today(), text: clean(change.text), why: change.why ? clean(change.why) : e.why, source });
      write(p, nb);
      return nid;
    }
    if (change.why !== undefined) e.why = clean(change.why) || undefined;
    write(p, nb);
    return id;
  }
  if (change.remove) {
    nb.entries = nb.entries.filter((x) => x.id !== id);
    if (e.kind === 'flag' && e.status === 'open' && e.task) unblock(e.task, nb);
  } else {
    if (change.text) e.text = clean(change.text);
    if (change.why !== undefined) e.why = clean(change.why) || undefined;
    e.source = source;
  }
  write(p, nb);
  return id;
}

/** The free-text Notes section (what update_project's notes used to be). */
export function setNotes(projectId: string, text: string) {
  const p = project(projectId);
  noSecrets(text);
  const nb = readNotebook(p);
  nb.notes = String(text ?? '').trim();
  write(p, nb);
}

/** "Install git / Apple's command line tools": never a blocker. Chief only uses git for undo, and a
 *  page is seen with the Open button, so models that raise it anyway are turned down here. */
export const DEV_TOOLS_CHORE = /xcode-select|command[- ]line tools|\bxcode\b|install(?:ing)? git\b|\bgit (?:is ?n[o’']?t|isn['’]t|is not|not) (?:installed|available)|\bno git\b|without git\b/i;

/** A blocker. On a task, the task becomes blocked. */
export function raiseFlag(projectId: string, text: string, waitingOn: unknown, taskId: string | undefined, source: string): string {
  const p = project(projectId);
  const t = clean(String(text ?? ''));
  if (!t) throw new Error('Say what the blocker is.');
  if (source !== 'user' && DEV_TOOLS_CHORE.test(t))
    throw new Error(
      'Not a blocker: git and Apple’s command line tools are optional (Chief uses them only for undo). The user sees a page with the Open button in the project panel; leave commits out and don’t ask them to install anything for this.',
    );
  noSecrets(t);
  const w = waitingOn === 'external' || waitingOn === 'agent' ? waitingOn : 'user';
  const task = taskId ? state.tasks.find((x) => x.id === taskId) : undefined;
  if (taskId && !task) throw new Error(`No task with id ${taskId}`);
  if (task && task.projectId !== p.id) throw new Error(`Task ${taskId} belongs to another project.`);
  const nb = readNotebook(p);
  const id = nextId(nb, 'flag');
  nb.entries.unshift({ id, kind: 'flag', date: today(), text: t, status: 'open', waitingOn: w, task: task?.id, source });
  write(p, nb);
  if (task && task.status !== 'done') {
    task.status = 'blocked';
    task.updatedAt = Date.now();
    changed();
  }
  return id;
}

/** A task's blocker went away: back to work if nothing else blocks it. */
function unblock(taskId: string, nb: Parsed) {
  const task = state.tasks.find((x) => x.id === taskId);
  if (!task || task.status !== 'blocked') return;
  if (nb.entries.some((e) => e.kind === 'flag' && e.status === 'open' && e.task === taskId)) return;
  const busy = state.agents.some((a) => a.taskId === taskId && (a.status === 'running' || a.status === 'queued'));
  task.status = busy ? 'in_progress' : 'todo';
  task.updatedAt = Date.now();
  changed();
}

/** What the user's buttons on a flag record: **Done** and **Dismiss** need no typing, and what they
 *  type (an answer, a detail) is kept with either. A dismissed flag says plainly not to pursue it. */
export function userResolution(outcome: unknown, text: unknown): string {
  const t = clean(String(text ?? ''));
  if (outcome === 'dismissed') return `Dismissed by the user, not needed: don't pursue it${t ? ` (${t})` : ''}`;
  if (outcome === 'done') return t ? `Done: ${t}` : 'Done (the user marked it done)';
  return t;
}

export function resolveFlag(projectId: string, id: string, resolution: string, source: string) {
  const p = project(projectId);
  const nb = readNotebook(p);
  const e = nb.entries.find((x) => x.id === id && x.kind === 'flag');
  if (!e) throw new Error(`No flag ${id} in the notebook of "${p.name}".`);
  if (e.status === 'resolved') throw new Error(`Flag ${id} is already resolved.`);
  const r = clean(String(resolution ?? ''));
  if (!r) throw new Error('Say in a line how it was resolved.');
  noSecrets(r);
  Object.assign(e, { status: 'resolved', resolvedOn: today(), resolution: r });
  if (source !== e.source) e.source = source;
  if (e.task) unblock(e.task, nb);
  write(p, nb);
  const task = e.task ? state.tasks.find((t) => t.id === e.task) : undefined;
  return { resolved: id, task: task ? { id: task.id, status: task.status } : undefined };
}

// ---------------------------------------------------------------- workers' reports

const host = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};
/** A report line as plain text: no bold, links shown as "label (site)". */
export function plainLine(s: string): string {
  return s
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => (label.toLowerCase().includes(host(url)) ? label : `${label} (${host(url)})`))
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
/** Long enough to keep the point; the details are in the agent's files. */
const fit = (s: string, n = 480) => (s.length > n ? s.slice(0, s.lastIndexOf(' ', n - 1) > n * 0.6 ? s.lastIndexOf(' ', n - 1) : n - 1) + '…' : s);

/** FACT:, SHIPPED: and FLAG: lines at the end of a worker's report go into its project's notebook. */
export function fileReport(agent: Agent, report: string): string {
  const p = state.projects.find((x) => x.id === agent.projectId);
  if (!p || !report) return '';
  const source = `agent ${agent.id}`;
  const done = { facts: 0, shipped: 0, flags: [] as string[], skipped: [] as string[] };
  let nb: Parsed;
  try {
    nb = readNotebook(p);
    if (nb.error) return '';
  } catch {
    return '';
  }
  const have = new Set(nb.entries.map((e) => e.text.toLowerCase()));
  for (const line of report.split('\n')) {
    const m = /^\s*(?:[-*]\s*)?\**(FACT|SHIPPED|FLAG)\**(?:\s*\((?:waiting on\s*)?(user|external|agent)\))?\s*:\s*(.+?)\s*$/i.exec(line);
    if (!m) continue;
    const kind = m[1].toUpperCase();
    const rawBody = m[3].replace(/\*+$/, '').trim();
    // A linked file, [name](path), means that path.
    const linked = /^\[([^\]]+)\]\(([^)\s]+)\)\s*(?:—|–| - )?\s*(.*)$/.exec(rawBody);
    const body = fit(plainLine(rawBody));
    try {
      if (kind === 'FACT') {
        if (done.facts >= MAX_FACTS_PER_REPORT || have.has(clean(body).toLowerCase())) continue;
        addNote(p.id, 'fact', body, undefined, source);
        have.add(clean(body).toLowerCase());
        done.facts++;
      } else if (kind === 'SHIPPED') {
        const [, file, what] =
          linked && !/^https?:/.test(linked[2]) ? [null, linked[2].replace(/^file:\/\//, ''), plainLine(linked[3])] : (/^`?([^`—]+?)`?\s*(?:—|–| - )\s*(.*)$/.exec(body) ?? [null, body, '']);
        const abs = path.resolve(p.path, String(file).trim());
        if (!(abs === p.path || abs.startsWith(p.path + path.sep)) || !fs.existsSync(abs)) {
          done.skipped.push(`SHIPPED ${file} (not a file in the project folder)`);
          continue;
        }
        const rel = path.relative(p.path, abs);
        const text = fit(what ? `${rel} — ${what}` : rel);
        if (have.has(clean(text).toLowerCase())) continue;
        addNote(p.id, 'shipped', text, undefined, source);
        have.add(clean(text).toLowerCase());
        done.shipped++;
      } else {
        done.flags.push(raiseFlag(p.id, body, m[2]?.toLowerCase() ?? 'user', agent.taskId, source));
      }
    } catch (e: any) {
      done.skipped.push(`${kind} (${e.message})`);
    }
  }
  const parts = [
    done.facts && `${done.facts} fact${done.facts > 1 ? 's' : ''}`,
    done.shipped && `${done.shipped} shipped`,
    done.flags.length && `${done.flags.length} flag${done.flags.length > 1 ? 's' : ''} (${done.flags.join(', ')})`,
  ].filter(Boolean);
  return [parts.length ? `Filed to the notebook: ${parts.join(', ')}.` : '', done.skipped.length ? `Not filed: ${done.skipped.join('; ')}.` : ''].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------- what agents and Chief see

const current = (nb: Notebook) => nb.entries.filter((e) => !(e.kind === 'decision' && e.superseded));
export const openFlags = (nb: Notebook) => nb.entries.filter((e) => e.kind === 'flag' && e.status === 'open');

/** The notebook block in a worker's brief: open flags, decisions, facts, shipped, capped. */
export function briefDigest(p: Project, cap = BRIEF_CAP): string {
  let nb: Parsed;
  try {
    nb = readNotebook(p);
  } catch {
    return '';
  }
  if (nb.error) return '';
  const cur = current(nb);
  const groups: [string, string[]][] = [
    ['Open blockers', openFlags(nb).map((e) => `${e.text} (waiting on ${e.waitingOn ?? 'user'})`)],
    ['Decisions', cur.filter((e) => e.kind === 'decision').map((e) => `${e.text}${e.why ? ` (why: ${e.why})` : ''}`)],
    ['Facts (already checked)', cur.filter((e) => e.kind === 'fact').map((e) => e.text)],
    ['Shipped', cur.filter((e) => e.kind === 'shipped').map((e) => e.text)],
  ];
  if (nb.notes) groups.push(['Notes', [nb.notes.replace(/\s+/g, ' ')]]);
  let out = '';
  for (const [title, items] of groups) {
    if (!items.length) continue;
    let block = `${title}:\n`;
    for (const i of items) {
      const line = `- ${i}\n`;
      if (out.length + block.length + line.length > cap) break;
      block += line;
    }
    if (block === `${title}:\n`) break;
    out += block;
    if (out.length >= cap - 40) break;
  }
  return out.trim();
}

/** One line for Chief's snapshot, and the open flags. */
export function snapshotLines(p: Project): string[] {
  let nb: Parsed;
  try {
    nb = readNotebook(p);
  } catch {
    return [];
  }
  if (nb.error) return [`  notebook: unreadable (${FILE} has to be fixed by the user)`];
  const cur = current(nb);
  const n = (k: NoteKind) => cur.filter((e) => e.kind === k).length;
  const flags = openFlags(nb);
  if (!nb.exists && !cur.length) return ['  notebook: empty'];
  const lines = [
    `  notebook: ${n('decision')} decisions, ${n('fact')} facts, ${n('shipped')} shipped, ${flags.length} open flag${flags.length === 1 ? '' : 's'}${nb.notes ? ', notes' : ''} (read_notebook)`,
  ];
  for (const f of flags) lines.push(`  flag ${f.id} open since ${f.date}, waiting on ${f.waitingOn ?? 'user'}${f.task ? `, task ${f.task}` : ''}: ${f.text.slice(0, 160)}`);
  return lines;
}

/** Open flags across projects, for check-ins. */
export function allOpenFlags(): { project: Project; flag: NotebookEntry }[] {
  return state.projects
    .filter((p) => p.status !== 'done')
    .flatMap((p) => {
      try {
        const nb = readNotebook(p);
        return nb.error ? [] : openFlags(nb).map((flag) => ({ project: p, flag }));
      } catch {
        return [];
      }
    });
}

/** For read_notebook. */
export function notebookFor(projectId: string) {
  const p = project(projectId);
  const nb = readNotebook(p);
  if (nb.error) return { error: nb.error, path: nb.path };
  return { path: nb.path, notes: nb.notes || undefined, entries: nb.entries };
}

export function startNotebooks() {
  refreshNotebooks();
  // Pick up edits made outside Chief.
  setInterval(refreshNotebooks, 30_000).unref();
}
