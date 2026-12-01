// Check-ins: once or twice a day, Chief looks over everything and tells the user only what needs them.
// The review itself is plain code and costs nothing; Chief (a model) is woken only when it finds
// something, to handle the routine follow-ups and write the note.
import { emit, recentFailures } from './n8n.ts';
import type { CheckinRun } from '../shared/types.ts';
import { changed, state } from './store.ts';
import { notify } from './notify.ts';
import { wakePM } from './agents.ts';
import { markFlagged, playbooksToReview } from './playbooks.ts';
import { allOpenFlags } from './notebook.ts';
import { goalSections } from './goalPlans.ts';
import { badSignal, gradeOf, monthName, monthStart, reportCard, reportCardLines } from '../shared/grades.ts';

const DAY = 86_400_000;
const STALLED_DAYS = 3;
const KEEP = 30;
/** A check-in missed while the Mac was asleep still runs if it's at most this late. */
const LATE_OK = 6 * 3_600_000;

const localDate = (t: number) => new Date(t).toLocaleDateString('en-CA');
const todayAt = (hhmm: string, now: number) => {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
const ago = (t: number, now: number) => {
  const d = Math.floor((now - t) / DAY);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

/** What needs attention right now, one line each, grouped. Plain code: no model involved. */
export function review(now = Date.now()): { section: string; items: string[] }[] {
  const today = localDate(now);
  const soon = localDate(now + 2 * DAY);
  const projectName = (id?: string) => state.projects.find((p) => p.id === id)?.name ?? 'no project';
  const open = state.tasks.filter((t) => t.status !== 'done' && state.projects.find((p) => p.id === t.projectId)?.status !== 'done');
  const workers = state.agents.filter((a) => a.role === 'worker');
  const busy = (taskId: string) => workers.some((a) => a.taskId === taskId && (a.status === 'running' || a.status === 'queued'));
  const out: { section: string; items: string[] }[] = [];
  const add = (section: string, items: string[]) => items.length && out.push({ section, items });

  // Goals first: the outcomes Chief owns.
  for (const s of goalSections(now, state.checkins.at(-1)?.at ?? now - DAY)) add(s.section, s.items);

  // The first check-in of a month: last month's report card, against the month before.
  const lastCheck = state.checkins.at(-1)?.at ?? 0;
  if (lastCheck < monthStart(now)) {
    const last = monthStart(now, 1);
    add(
      `Report card for ${monthName(last)}: success rate and cost per job, against ${monthName(monthStart(now, 2))} (tell the user in a line or two what improved and what slipped)`,
      reportCardLines(reportCard(state.outcomes, last, now)),
    );
  }

  add(
    'Overdue',
    open.filter((t) => t.due && t.due < today).map((t) => `task ${t.id} "${t.title}" (${projectName(t.projectId)}) was due ${t.due}, status ${t.status}`),
  );
  add(
    'Due today or in the next two days',
    open.filter((t) => t.due && t.due >= today && t.due <= soon).map((t) => `task ${t.id} "${t.title}" (${projectName(t.projectId)}) due ${t.due === today ? 'today' : t.due}, status ${t.status}`),
  );
  add(
    'Waiting for the user’s OK',
    state.approvals
      .filter((a) => a.status === 'pending')
      .map((a) => `${a.summary} (agent ${a.agentId}, asked ${new Date(a.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`),
  );
  // A failed or interrupted agent nobody has picked up again since.
  const failed = workers.filter((a) => {
    if ((a.status !== 'failed' && a.status !== 'stopped') || !a.endedAt || now - a.endedAt > 2 * DAY) return false;
    if (a.status === 'stopped' && !a.error) return false; // stopped on purpose
    const later = workers.some((b) => b.id !== a.id && b.taskId && b.taskId === a.taskId && b.createdAt > a.createdAt);
    const taskDone = a.taskId && state.tasks.find((t) => t.id === a.taskId)?.status === 'done';
    return !later && !taskDone;
  });
  // Jobs graded bad by what happened to them (sent back, redone) that nobody has rated: Chief says
  // why, so the record says what went wrong, and fixes the playbook the job followed. Failed ones
  // are in the next section.
  const since = state.checkins.at(-1)?.at ?? now - DAY;
  add(
    'Jobs graded bad since the last check-in that nobody rated (rate each with rate_agent and a short reason; if it followed a playbook, add the pitfall with update_playbook)',
    state.outcomes
      .filter((o) => o.status !== 'failed' && o.updatedAt >= since && gradeOf(o, now).by === 'signals' && gradeOf(o, now).grade === 'bad')
      .slice(-10)
      .map((o) => {
        const pb = state.agents.find((a) => a.id === o.agentId)?.playbook;
        return `agent ${o.agentId} "${o.agent}" (${o.provider}:${o.model}, ${o.kind}, ${projectName(o.projectId)}): ${badSignal(o)}${pb ? `; it followed the playbook "${pb}"` : ''}`;
      }),
  );
  add(
    'Agents that failed and weren’t followed up',
    failed.map((a) => `agent ${a.id} "${a.name}" (${projectName(a.projectId)}) ${a.status} ${ago(a.endedAt!, now)}: ${(a.error || 'no error given').replace(/\s+/g, ' ').slice(0, 200)}`),
  );
  add(
    `Tasks in progress with nothing happening for ${STALLED_DAYS}+ days`,
    open
      .filter((t) => t.status === 'in_progress' && !busy(t.id) && now - t.updatedAt > STALLED_DAYS * DAY)
      .filter((t) => !workers.some((a) => a.taskId === t.id && (a.endedAt ?? a.updatedAt) > now - STALLED_DAYS * DAY))
      .map((t) => `task ${t.id} "${t.title}" (${projectName(t.projectId)}), last change ${ago(t.updatedAt, now)}`),
  );
  // Blockers recorded as flags in project notebooks: the user's first, then the oldest.
  const flags = allOpenFlags().sort(
    (a, b) => Number(b.flag.waitingOn === 'user' || !b.flag.waitingOn) - Number(a.flag.waitingOn === 'user' || !a.flag.waitingOn) || a.flag.date.localeCompare(b.flag.date),
  );
  add(
    'Open flags (blockers)',
    flags.map(({ project, flag }) => {
      const days = Math.max(0, Math.floor((now - Date.parse(`${flag.date}T12:00`)) / DAY));
      return `flag ${flag.id} (project ${project.id} "${project.name}"${flag.task ? `, task ${flag.task}` : ''}) waiting on ${flag.waitingOn ?? 'user'}, open ${days <= 0 ? 'since today' : `${days} day${days > 1 ? 's' : ''}`}: ${flag.text.slice(0, 200)}`;
    }),
  );
  const flagged = new Set(flags.flatMap((f) => (f.flag.task ? [f.flag.task] : [])));
  add(
    'Blocked tasks',
    open
      .filter((t) => t.status === 'blocked' && !flagged.has(t.id))
      .map((t) => `task ${t.id} "${t.title}" (${projectName(t.projectId)})${t.notes ? `: ${t.notes.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`),
  );
  add(
    'Bot requests that failed',
    state.botMessages.filter((m) => m.status === 'failed' && (m.finishedAt ?? m.at) > now - DAY).map((m) => `from ${m.from}: "${m.text.slice(0, 80)}"`),
  );
  add(
    'Coming up today (schedules)',
    state.schedules
      .filter((s) => s.status === 'active' && s.nextRun && localDate(s.nextRun) === today && s.nextRun > now)
      .map((s) => `${new Date(s.nextRun).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} ${s.kind}: ${s.title}`),
  );
  // n8n runs that failed since the last check-in (only while Chief may fix workflows).
  const last = state.checkins.at(-1)?.at ?? now - DAY;
  const n8nFailed = recentFailures(last);
  add(
    'n8n workflows that failed',
    [...new Set(n8nFailed.map((f) => f.ref))].map((ref) => {
      const runs = n8nFailed.filter((f) => f.ref === ref);
      const f = runs[0];
      return `"${f.name}" (${f.instance} n8n, workflow ${ref}) failed ${runs.length} time${runs.length > 1 ? 's' : ''}, latest execution ${runs.at(-1)!.executionId}; offer the user a fix (an agent with n8n: "${f.instance}"), don't start one unasked`;
    }),
  );
  // Playbooks that need a look, each raised once per reason (see playbooks.ts).
  const pb = playbooksToReview(now);
  add(
    'Playbooks to review',
    pb.filter((p) => p.kind !== 'unused').map((p) => `playbook "${p.name}" (${p.slug}) ${p.text}`),
  );
  add(
    'Playbooks not used in a while',
    pb.filter((p) => p.kind === 'unused').map((p) => `playbook "${p.name}" (${p.slug}) ${p.text}`),
  );
  // Watches that stopped, or keep failing (each failure is also on the watch itself).
  add(
    'Watches with problems',
    state.watches
      .filter((w) => w.lastProblem && (w.status === 'paused' || w.failures >= 2) && now - (w.lastCheck ?? 0) < 2 * DAY)
      .map((w) => `watch ${w.id} "${w.title}" ${w.status === 'paused' ? 'stopped' : `failed ${w.failures} times in a row`}: ${w.lastProblem}; tell the user what would fix it`),
  );
  // The nightly memory review's suggestions: a quiet note, not a reason to wake Chief.
  add(
    'Memory suggestions waiting',
    state.memoryProposals.length
      ? [`${state.memoryProposals.length} suggested memory change${state.memoryProposals.length > 1 ? 's' : ''} from the nightly review, waiting for Keep or Skip in Settings › Memory`]
      : [],
  );
  return out;
}

/** Only "coming up" items: worth a mention, not a reason to wake Chief on their own. */
const QUIET = ['Playbooks not used in a while', 'Memory suggestions waiting'];
const needsChief = (r: ReturnType<typeof review>) => r.some((g) => !g.section.startsWith('Coming up') && !QUIET.includes(g.section));

function record(run: CheckinRun) {
  state.checkins = [...state.checkins, run].slice(-KEEP);
  changed();
}

/** Run a check-in now. `slot` names the scheduled one it is ("2026-11-19 08:00"), if any. */
export function runCheckin(why: 'scheduled' | 'now', slot?: string): CheckinRun {
  const now = Date.now();
  const found = review(now);
  // Each playbook reason is raised once; the Playbooks screen keeps showing it until it's looked at.
  for (const p of playbooksToReview(now)) markFlagged(p.slug, p.key);
  const count = found.reduce((n, g) => n + g.items.length, 0);
  const run: CheckinRun = { at: now, slot, items: count, woke: false };
  const sendEvent = () => emit('checkin', { title: 'Chief check-in', text: [run.summary, ...found.map((g) => `${g.section}:\n${g.items.map((i) => `- ${i}`).join('\n')}`)].join('\n\n'), path: '/' });
  if (!needsChief(found)) {
    const coming = found.filter((g) => g.section.startsWith('Coming up')).reduce((n, g) => n + g.items.length, 0);
    const idle = found.filter((g) => g.section === 'Playbooks not used in a while').reduce((n, g) => n + g.items.length, 0);
    const mem = state.memoryProposals.length;
    run.summary = [
      coming ? `Nothing needs you. ${coming} thing${coming > 1 ? 's' : ''} coming up today.` : 'All clear: nothing needs you.',
      idle ? `${idle} playbook${idle > 1 ? 's haven’t' : ' hasn’t'} been used in a while; delete ${idle > 1 ? 'them' : 'it'} in Playbooks if no longer needed.` : '',
      mem ? `${mem} memory suggestion${mem > 1 ? 's' : ''} waiting in Settings › Memory.` : '',
    ]
      .filter(Boolean)
      .join(' ');
    record(run);
    sendEvent();
    // Quiet by default: an all-clear only goes out if asked for (or when you pressed "Check in now").
    if (why === 'now' || state.settings.checkins.allClear) notify({ title: 'Chief check-in', body: [run.summary, ...found.flatMap((g) => g.items)].join(' '), reason: 'scheduled' });
    return run;
  }
  run.woke = true;
  run.summary = `${count} item${count > 1 ? 's' : ''} for Chief to look at.`;
  record(run);
  sendEvent();
  const list = found.map((g) => `${g.section}:\n${g.items.map((i) => `- ${i}`).join('\n')}`).join('\n\n');
  wakePM(
    `Check-in (${why === 'now' ? 'the user asked for one now' : `the ${new Date(now).getHours() < 14 ? 'morning' : 'evening'} check-in`}). Chief's review found these:\n\n${list}\n\n` +
      'For open flags waiting on the user: put them first in your note, each with what’s needed. For flags waiting on someone else or an agent, check whether they can be resolved (resolve_flag) or nudged.\n' +
      'For goals: put plans waiting for the user’s OK and goals off track first, each in a line. Don’t start jobs for a goal outside its approved plan.\n' +
      'For playbooks to review: tell the user which one and why in a line, and offer to update it with them; they can also press "Looks fine" in Playbooks. Don’t change a playbook unasked. For playbooks not used in a while, just mention them once.\n' +
      'Handle what you can without the user: retry an agent once if its failure looks temporary (a timeout, a usage limit, a restart), restart stalled work that only needs a nudge, and update tasks that are actually done. Don’t start anything big, costly or outward-facing.\n' +
      'Then write the user a short check-in, the way a good assistant would: what needs them first (decisions, approvals, deadlines), then what you did about the rest, in a few lines. It is sent to their phone. No preamble, and skip anything that turned out to be fine.',
    'Check-in',
  );
  return run;
}

/** The scheduled check-in times for today, e.g. ["08:00", "18:00"]. */
function slots(): string[] {
  const c = state.settings.checkins;
  return c.mode === 'off' ? [] : c.mode === 'twice' ? [c.morning, c.evening] : [c.morning];
}

function tick() {
  const now = Date.now();
  for (const hhmm of slots()) {
    const at = todayAt(hhmm, now);
    const slot = `${localDate(now)} ${hhmm}`;
    if (now < at || now - at > LATE_OK) continue;
    if (state.checkins.some((r) => r.slot === slot)) continue;
    runCheckin('scheduled', slot);
  }
}

/** The next scheduled check-in, for the app. */
export function nextCheckin(now = Date.now()): number | undefined {
  const times = slots().flatMap((hhmm) => [todayAt(hhmm, now), todayAt(hhmm, now + DAY)]);
  return times.filter((t) => t > now).sort((a, b) => a - b)[0];
}

export function startCheckins() {
  setInterval(tick, 30_000).unref();
  setTimeout(tick, 5_000).unref();
}
