// A goal's week (server/goals.ts holds the goal itself): Chief drafts a plan, the user approves it in
// the app, and only then may Chief start jobs for the goal, up to its weekly budget. All of that is
// decided here, in code: the prompt only explains it.
//   - Approving or declining a plan happens through the app's routes (behind the launch key), never
//     through a tool, so neither an agent nor a bot can approve one.
//   - A job for a goal (spawn_agent with goal_id) is refused unless the goal is active, this week's
//     plan is approved, a job is left in the week's budget, and, for a paid model, money is left.
//   - On the goal's plan day Chief is woken once to draft the week's plan.
import type { Agent, Goal } from '../shared/types.ts';
import { addEvent, changed, chatId, state } from './store.ts';
import { notify } from './notify.ts';
import { wakePM } from './agents.ts';
import { readGoal, targetText, trendText, weekOf } from './goals.ts';
import { isMet, kindOf, pace } from '../shared/goals.ts';
import { isHostedId } from '../shared/hosted.ts';

/** Swappable in tests. */
export const wake = { pm: wakePM };

const MAX_STEPS = 10;
/** Chief is asked for the plan no earlier than this hour on the plan day. */
const PLAN_HOUR = 8;

/** Start a new week's count when the week has turned, and total what the week's jobs spent. */
export function refreshWeek(g: Goal, now = Date.now()) {
  const wk = weekOf(now);
  if (g.week.start !== wk) g.week = { start: wk, jobs: 0, usd: 0, agentIds: [] };
  const ids = new Set(g.week.agentIds);
  const since = new Date(`${wk}T00:00`).getTime();
  g.week.usd = Math.round(state.spending.filter((s) => ids.has(s.agentId) && s.at >= since).reduce((sum, s) => sum + s.usd, 0) * 100) / 100;
}

const planFor = (g: Goal, now = Date.now()) => (g.plan && g.plan.week === weekOf(now) ? g.plan : undefined);

/** Why a job for this goal can't start now, or '' if it can. */
export function goalAllows(g: Goal, job: { provider: string }, now = Date.now()): string {
  refreshWeek(g, now);
  if (g.status !== 'active') return `Goal "${g.title}" is ${g.status}, so no jobs can start for it. Ask the user before resuming it.`;
  const plan = planFor(g, now);
  if (!plan) return `Goal "${g.title}" has no plan for this week yet. Draft one with propose_goal_plan; jobs can start once the user approves it.`;
  if (plan.status === 'draft') return `This week’s plan for goal "${g.title}" is waiting for the user’s approval in Goals. Jobs can start once they approve it.`;
  if (plan.status === 'declined') return `The user declined this week’s plan for goal "${g.title}". Ask them what to change, then propose a new plan.`;
  if (g.week.jobs >= g.budget.jobsPerWeek) return `Goal "${g.title}" has used all ${g.budget.jobsPerWeek} of its jobs this week. Wait until Monday, or ask the user to raise its budget.`;
  if (isHostedId(job.provider)) {
    if (!g.budget.usdPerWeek) return `Goal "${g.title}" has no budget for paid models. Use a subscription or the local model, or ask the user to allow a weekly amount.`;
    if (g.week.usd >= g.budget.usdPerWeek) return `Goal "${g.title}" has spent its $${g.budget.usdPerWeek} for paid models this week. Use a subscription or the local model.`;
  }
  return '';
}

/** Which goal a new job is for. Where goals are active (the job's project, or outside any project for
 *  goals without one) the job has to say: a goal's id, counted against its budget, or "none" for other
 *  work. So a job Chief forgets to name is refused rather than left uncounted. */
export function goalForJob(goalId: unknown, projectId: string | undefined): Goal | undefined {
  const id = String(goalId ?? '').trim();
  if (id.toLowerCase() === 'none') return undefined;
  if (id) {
    const g = state.goals.find((x) => x.id === id);
    if (!g) throw new Error(`No goal with id ${id}. Call list_goals to see valid ids, or set goal_id "none" if this job isn’t for a goal.`);
    return g;
  }
  const open = state.goals.filter((g) => g.status === 'active' && g.projectId === projectId);
  if (!open.length) return undefined;
  const where = projectId ? 'This project has' : 'Outside any project there';
  throw new Error(
    `${where} ${open.length === 1 ? 'an active goal' : 'active goals'}: ${open.map((g) => `${g.id} "${g.title}"`).join(', ')}. Say whether this job works toward one: set goal_id to its id (counted against its weekly budget), or to "none" if it’s other work.`,
  );
}

/** A job started for the goal: count it, and say so once the week's jobs are used up. */
export function chargeJob(g: Goal, agent: Agent) {
  agent.goalId = g.id;
  g.week.jobs++;
  g.week.agentIds = [...g.week.agentIds, agent.id].slice(-100);
  g.updatedAt = Date.now();
  if (g.week.jobs >= g.budget.jobsPerWeek) post(g, `**Goal: ${g.title}**\n\nThat was the last of its ${g.budget.jobsPerWeek} jobs this week. More start on Monday, or when you raise its budget.`);
  changed();
}

/** Stop a goal that spent more than its paid budget (a job can overrun while it runs). */
export function checkSpending(g: Goal, now = Date.now()) {
  refreshWeek(g, now);
  if (g.status === 'active' && g.budget.usdPerWeek > 0 && g.week.usd > g.budget.usdPerWeek) {
    g.status = 'paused';
    g.updatedAt = now;
    const text = `Its jobs spent $${g.week.usd.toFixed(2)} on paid models this week, over its $${g.budget.usdPerWeek}. It’s paused until you resume it in Goals.`;
    post(g, `**Goal paused: ${g.title}**\n\n${text}`);
    notify({ title: `Goal paused: ${g.title}`, body: text, reason: 'scheduled' });
    changed();
  }
}

// ---------------------------------------------------------------- the plan

/** Chief proposes this week's plan. It replaces any plan for the week and always waits for the user. */
export function proposePlan(g: Goal, steps: unknown, now = Date.now()) {
  if (g.status !== 'active') throw new Error(`Goal "${g.title}" is ${g.status}; plans are only for active goals.`);
  const list = (Array.isArray(steps) ? steps : [])
    .map((s) =>
      String(s ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300),
    )
    .filter(Boolean);
  if (!list.length) throw new Error('A plan needs at least one step.');
  if (list.length > MAX_STEPS) throw new Error(`A week’s plan has at most ${MAX_STEPS} steps.`);
  g.plan = { week: weekOf(now), steps: list, status: 'draft', proposedAt: now };
  g.planAsked = weekOf(now);
  g.updatedAt = now;
  post(g, `**Goal: ${g.title}**\n\nThis week’s plan is ready for your OK in Goals:\n${list.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
  notify({ title: `Plan ready: ${g.title}`, body: `${list.length} step${list.length === 1 ? '' : 's'} for this week, waiting for your OK`, reason: 'approval' });
  changed();
}

/** The user's answer, from the app (never from a tool). */
export function decidePlan(g: Goal, approve: boolean, now = Date.now()) {
  const plan = planFor(g, now);
  if (!plan || plan.status !== 'draft') throw new Error('There’s no plan waiting for an answer this week.');
  plan.status = approve ? 'approved' : 'declined';
  plan.decidedAt = now;
  g.updatedAt = now;
  changed();
  refreshWeek(g, now);
  const left = g.budget.jobsPerWeek - g.week.jobs;
  wake.pm(
    approve
      ? `The user approved this week’s plan for goal ${g.id} "${g.title}". Start the jobs it needs now with spawn_agent and goal_id ${g.id} (${left} job${left === 1 ? '' : 's'} left in this week’s budget), and tell the user briefly what you set in motion.`
      : `The user declined this week’s plan for goal ${g.id} "${g.title}". Ask them in a line what they’d change, then propose a new plan. Start no jobs for it until a plan is approved.`,
    approve ? `Plan approved: ${g.title}` : `Plan declined: ${g.title}`,
    g.projectId,
  );
}

/** What Chief is told when it's time to plan the week. */
export function planBrief(g: Goal, now = Date.now()) {
  refreshWeek(g, now);
  const last = g.readings.at(-1);
  const lastWeek = state.agents.filter((a) => a.goalId === g.id && a.createdAt >= now - 8 * 86_400_000);
  const jobs = lastWeek.length ? lastWeek.map((a) => `- ${a.name}: ${a.status}${a.result ? ` (${a.result.replace(/\s+/g, ' ').slice(0, 160)})` : ''}`).join('\n') : '- none';
  return (
    `It’s time to plan this week for goal ${g.id} "${g.title}"${g.why ? ` (why it matters: ${g.why})` : ''}.\n` +
    `Measure: ${g.measure.what}; now ${last ? last.value : 'unknown'}, target ${targetText(g)} (${kindOf(g) === 'keep' ? `keep it there${g.resets ? `; the number restarts each ${g.resets}` : ''}` : 'reach it once'}), ${trendText(g, now)}.${g.lastProblem ? ` Problem reading it: ${g.lastProblem}.` : ''}\n` +
    `Recent jobs for it:\n${jobs}\n` +
    `Budget this week: ${g.budget.jobsPerWeek} jobs${g.budget.usdPerWeek ? `, $${g.budget.usdPerWeek} for paid models` : ', no paid models'}.\n` +
    'Draft a short plan (a few concrete steps, each something a worker can do) with propose_goal_plan. The user approves it in Goals; start no jobs for this goal until they do.'
  );
}

function post(g: Goal, text: string) {
  const project = state.projects.find((p) => p.id === g.projectId);
  if (project) addEvent(chatId(project.id), { kind: 'reminder', text });
  addEvent('pm', { kind: 'reminder', text, thread: project?.id });
}

// ---------------------------------------------------------------- the timer

/** Whether it's time to ask Chief for this week's plan: the plan day has come (or passed while the
 *  Mac slept), there's no plan for the week, and Chief hasn't been asked yet. */
export function planDue(g: Goal, now = Date.now()): boolean {
  if (g.status !== 'active' || planFor(g, now) || g.planAsked === weekOf(now)) return false;
  const d = new Date(now);
  const sinceMonday = (d.getDay() + 6) % 7;
  const planSinceMonday = (g.planDay + 6) % 7;
  return sinceMonday > planSinceMonday || (sinceMonday === planSinceMonday && d.getHours() >= PLAN_HOUR);
}

const asking = new Set<string>();

async function tick() {
  const now = Date.now();
  for (const g of state.goals) {
    checkSpending(g, now);
    if (!planDue(g, now) || asking.has(g.id)) continue;
    asking.add(g.id);
    try {
      g.planAsked = weekOf(now);
      changed();
      await readGoal(g, now).catch(() => {});
      wake.pm(planBrief(g, now), `Planning the week: ${g.title}`, g.projectId);
    } finally {
      asking.delete(g.id);
    }
  }
}

export function startGoalPlans() {
  setTimeout(() => void tick(), 30_000).unref();
  setInterval(() => void tick(), 5 * 60_000).unref();
}

// ---------------------------------------------------------------- check-ins

const DAY = 86_400_000;
const ago = (t: number, now: number) => {
  const d = Math.floor((now - t) / DAY);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`;
};

/** Why the goal is slipping, or '' if it isn't.
 *  - A number that restarts each week or month: behind pace once a quarter of the period has
 *    passed, or (in the first 3 days of a new period) the last period ended out of range.
 *  - A keep goal: out of range.
 *  - A reach goal: moving away from the target over the last two changes of the number. */
export function offTrack(g: Goal, now = Date.now()): string {
  const last = g.readings.at(-1);
  const pc = pace(g, now);
  if (pc) {
    if (pc.value != null && pc.fraction >= 0.25 && pc.behind) return `behind pace: ${trendText(g, now)}, now ${pc.value}, target ${targetText(g)} by the end of the ${pc.name}`;
    const before = [...g.readings].reverse().find((r) => r.at < pc.start);
    if (now - pc.start < 3 * DAY && before && !isMet(g, before.value)) return `the last ${pc.name} ended at ${before.value}, short of ${targetText(g)}`;
    return '';
  }
  if (kindOf(g) === 'keep') return last && !isMet(g) ? `out of range: now ${last.value}, keep it ${targetText(g)}` : '';
  const vals: number[] = [];
  for (const r of g.readings) if (vals.at(-1) !== r.value) vals.push(r.value);
  if (vals.length < 3) return '';
  const [a, b, c] = vals.slice(-3);
  const away = (from: number, to: number) => (g.target.op === 'at_least' ? to < from : to > from);
  return away(a, b) && away(b, c) ? `${trendText(g, now)}, now ${last!.value}, target ${targetText(g)}` : '';
}

/** What a check-in says about goals, first in its review. Plain code: no model involved. */
export function goalSections(now = Date.now(), since = now - DAY): { section: string; items: string[] }[] {
  const out: { section: string; items: string[] }[] = [];
  const add = (section: string, items: string[]) => items.length && out.push({ section, items });
  const active = state.goals.filter((g) => g.status === 'active');
  for (const g of active) refreshWeek(g, now);
  add(
    'Goals: plans waiting for the user’s OK',
    active
      .filter((g) => planFor(g, now)?.status === 'draft')
      .map((g) => `goal ${g.id} "${g.title}": this week’s plan (${g.plan!.steps.length} steps) proposed ${ago(g.plan!.proposedAt, now)}; remind the user to approve or decline it in Goals`),
  );
  add(
    'Goals off track',
    active.flatMap((g) => {
      const last = g.readings.at(-1);
      const stale = g.measure.source.kind === 'manual' ? 7 : 3;
      if (!last || now - last.at > stale * DAY)
        return [
          `goal ${g.id} "${g.title}": no reading ${last ? `since ${ago(last.at, now)}` : 'yet'}${g.lastProblem ? ` (${g.lastProblem})` : ''}; ${g.measure.source.kind === 'manual' ? 'ask the user for today’s number' : 'tell the user what would fix it'}`,
        ];
      const why = offTrack(g, now);
      return why ? [`goal ${g.id} "${g.title}": ${why}; say what you’d change in this or next week’s plan`] : [];
    }),
  );
  add(
    'Goals out of jobs this week',
    active
      .filter((g) => g.budget.jobsPerWeek > 0 && g.week.jobs >= g.budget.jobsPerWeek)
      .map((g) => `goal ${g.id} "${g.title}" used all ${g.budget.jobsPerWeek} jobs this week; mention it, and offer to raise its budget only if the plan isn’t done`),
  );
  add(
    'Goals met',
    state.goals
      .filter((g) => g.status === 'met' && (g.metAt ?? 0) > since)
      .map((g) => `goal ${g.id} "${g.title}" reached its target (${targetText(g)}); the user was told; ask whether to make it a keep goal (update_goal kind keep) to hold it there, or leave it met`),
  );
  return out;
}
