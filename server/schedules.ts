// Reminders, recurring jobs and follow-ups. A timer checks what is due; reminders go straight to
// the user, everything else wakes Chief with the instructions it left itself.
import { emit } from './n8n.ts';
import type { Repeat, Schedule } from '../shared/types.ts';
import { describeRepeat, fmtWhen } from '../shared/describe.ts';
import { addEvent, changed, chatId, state, uid } from './store.ts';
import { wakePM } from './agents.ts';
import { notify } from './notify.ts';

const MIN_GAP_MS = 60 * 60_000;
/** Fired this late counts as missed (Chief was off or the Mac was asleep). */
const LATE_MS = 5 * 60_000;

const WEEKDAYS: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

/** "2026-11-20 09:00", "2026-11-20T09:00" (local time) or a full ISO timestamp. */
export function parseWhen(raw: string): number {
  const s = String(raw).trim().replace(' ', 'T');
  const local = /^\d{4}-\d{2}-\d{2}(T\d{1,2}:\d{2}(:\d{2})?)?$/.test(s);
  const t = new Date(local && !s.includes('T') ? `${s}T09:00` : s).getTime();
  if (!Number.isFinite(t)) throw new Error(`"${raw}" is not a date and time. Use local time like 2026-11-20 09:00.`);
  return t;
}

export function parseRepeat(kind: string | undefined, every?: number, weekdays?: unknown): Repeat | undefined {
  const n = Math.max(1, Math.round(Number(every) || 1));
  const days = Array.isArray(weekdays)
    ? [...new Set(weekdays.map((d) => (typeof d === 'number' ? d : WEEKDAYS[String(d).toLowerCase().slice(0, 3)])))].filter((d) => d >= 0 && d <= 6)
    : [];
  switch (kind ?? 'none') {
    case 'none':
      return undefined;
    case 'hourly':
      return { unit: 'hour', every: n };
    case 'daily':
      return { unit: 'day', every: n };
    case 'weekdays':
      return { unit: 'week', every: 1, weekdays: [1, 2, 3, 4, 5] };
    case 'weekly':
      if (days.length && n > 1) throw new Error('Pick either several weekdays or every N weeks, not both.');
      return { unit: 'week', every: n, weekdays: days.length ? days : undefined };
    case 'monthly':
      return { unit: 'month', every: n };
    default:
      throw new Error(`Unknown repeat "${kind}". Use none, hourly, daily, weekdays, weekly or monthly.`);
  }
}

/** The run after `prev`, keeping the time of day (and day of month) of `startAt`. */
export function nextAfter(prev: number, r: Repeat, startAt: number): number {
  if (r.unit === 'hour') return prev + r.every * 3_600_000;
  const d = new Date(prev);
  const anchor = new Date(startAt);
  d.setHours(anchor.getHours(), anchor.getMinutes(), 0, 0);
  if (r.unit === 'day') d.setDate(d.getDate() + r.every);
  else if (r.unit === 'week') {
    if (r.weekdays?.length) {
      do d.setDate(d.getDate() + 1);
      while (!r.weekdays.includes(d.getDay()));
    } else d.setDate(d.getDate() + 7 * r.every);
  } else {
    // Monthly on the start day; the 31st becomes the last day of shorter months.
    const target = anchor.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + r.every);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(target, last));
  }
  return d.getTime();
}

/** First run on or after `from` that fits the pattern (for weekly schedules on chosen days). */
function firstFit(from: number, r: Repeat | undefined): number {
  if (r?.unit !== 'week' || !r.weekdays?.length || r.weekdays.includes(new Date(from).getDay())) return from;
  return nextAfter(from, r, from);
}

function minGap(r: Repeat | undefined) {
  if (r?.unit === 'hour' && r.every * 3_600_000 < MIN_GAP_MS) throw new Error('Recurring schedules can run at most once an hour.');
}

export function createSchedule(o: {
  title: string;
  kind: 'reminder' | 'task';
  text: string;
  at: number;
  repeat?: Repeat;
  projectId?: string;
  origin: Schedule['origin'];
}): Schedule {
  minGap(o.repeat);
  const now = Date.now();
  if (o.at < now - 60_000) throw new Error(`${new Date(o.at).toString()} is in the past. The current time is ${new Date(now).toString()}.`);
  const first = firstFit(o.at, o.repeat);
  const s: Schedule = {
    id: uid('sc'),
    projectId: o.projectId,
    title: o.title,
    kind: o.kind,
    text: o.text,
    startAt: first,
    nextRun: first,
    repeat: o.repeat,
    status: 'active',
    runs: 0,
    origin: o.origin,
    createdAt: now,
    updatedAt: now,
  };
  state.schedules.push(s);
  changed();
  return s;
}

export function updateSchedule(
  s: Schedule,
  patch: { title?: string; text?: string; at?: number; repeat?: Repeat | null; status?: 'active' | 'paused' },
) {
  if (patch.repeat !== undefined) {
    minGap(patch.repeat ?? undefined);
    s.repeat = patch.repeat ?? undefined;
  }
  if (patch.title) s.title = patch.title;
  if (patch.text) s.text = patch.text;
  if (patch.at != null) {
    if (patch.at < Date.now() - 60_000) throw new Error('That time is in the past.');
    s.startAt = s.nextRun = firstFit(patch.at, s.repeat);
    if (s.status === 'done') s.status = 'active';
  }
  if (patch.status && s.status !== 'done') {
    // Resuming a recurring schedule skips the runs it missed while paused.
    if (patch.status === 'active' && s.status === 'paused' && s.repeat) s.nextRun = upcoming(s, Date.now());
    s.status = patch.status;
  }
  s.updatedAt = Date.now();
  changed();
}

/** The first run strictly after `now`. */
function upcoming(s: Schedule, now: number) {
  let t = s.nextRun;
  for (let i = 0; t <= now && i < 100_000; i++) t = nextAfter(t, s.repeat!, s.startAt);
  return t;
}

export function describeSchedule(s: Schedule, now = Date.now()) {
  const project = state.projects.find((p) => p.id === s.projectId);
  return {
    id: s.id,
    title: s.title,
    kind: s.kind,
    status: s.status,
    next: s.status === 'done' ? undefined : fmtWhen(s.nextRun, now),
    next_iso: s.status === 'done' ? undefined : new Date(s.nextRun).toISOString(),
    repeats: describeRepeat(s.repeat, s.startAt),
    project: project ? `${project.id} "${project.name}"` : undefined,
    text: s.text,
    runs: s.runs,
    last_run: s.lastRun ? fmtWhen(s.lastRun, now) : undefined,
    origin: s.origin,
  };
}

/** Run a schedule now, whether or not it is due. `due` is when it was meant to run. */
export function fire(s: Schedule, due = Date.now(), byHand = false) {
  const now = Date.now();
  const late = now - due > LATE_MS;
  const project = state.projects.find((p) => p.id === s.projectId);
  const lateNote = byHand
    ? ' The user ran it by hand from the Upcoming list; its regular schedule is unchanged.'
    : late
      ? ` It was due ${fmtWhen(due, now)}, but Chief wasn't running then.`
      : '';

  if (s.kind === 'reminder') {
    const text = `**${s.title}**${s.text && s.text !== s.title ? `\n\n${s.text}` : ''}${late && !byHand ? `\n\n_${lateNote.trim()}_` : ''}`;
    // A project's reminder shows in its conversation and in the main chat (marked with the project),
    // so it isn't missed inside a project you don't have open.
    if (project) addEvent(chatId(project.id), { kind: 'reminder', text });
    addEvent('pm', { kind: 'reminder', text, thread: project?.id });
    notify({ title: `Reminder: ${s.title}`, body: s.text || s.title, reason: 'reminder' });
    emit('reminder', { title: `Reminder: ${s.title}`, text: s.text || s.title, path: '/' });
  } else {
    wakePM(
      `Schedule ${s.id} "${s.title}" is ${byHand ? 'being run now' : 'due now'}${project ? ` (project ${project.id} "${project.name}")` : ''}. It ${describeRepeat(s.repeat, s.startAt) === 'once' ? 'runs once' : `repeats ${describeRepeat(s.repeat, s.startAt)}`}; this is run ${s.runs + 1}.${lateNote}${
        s.origin === 'followup' ? ' You set this follow-up for yourself.' : ''
      }\nInstructions: ${s.text}`,
      `Scheduled: ${s.title}`,
      s.projectId,
    );
  }
  s.runs++;
  s.lastRun = now;
  s.updatedAt = now;
  changed();
}

function tick() {
  const now = Date.now();
  for (const s of state.schedules) {
    if (s.status !== 'active' || s.nextRun > now) continue;
    const due = s.nextRun;
    // Advance first, so a schedule that throws can't fire again on every tick.
    if (s.repeat) s.nextRun = upcoming(s, now);
    else {
      s.status = 'done';
      s.nextRun = 0;
    }
    try {
      fire(s, due);
    } catch (e) {
      console.error('[chief] schedule failed', s.id, e);
    }
  }
}

export function startScheduler() {
  // Checked often rather than with one long timer, so a sleeping Mac catches up as soon as it wakes.
  setTimeout(tick, 3000);
  setInterval(tick, 15_000).unref();
}
