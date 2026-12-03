// Chief's tools for goals (server/goals.ts). Kept apart from tools.ts, which they're merged into.
// A bot can't make or change a goal: only the user, through Chief.
import type { GoalSource } from '../shared/types.ts';
import { state } from './store.ts';
import { inBotTurn } from './agents.ts';
import { createGoal, deleteGoal, describeGoal, recordReading, updateGoal } from './goals.ts';
import { proposePlan } from './goalPlans.ts';

interface Tool {
  description: string;
  schema: Record<string, unknown>;
  required?: string[];
  run: (args: any) => unknown;
}

const str = (description: string) => ({ type: 'string', description });
/** Swappable in tests. */
export const guard = { inBotTurn };
const noBots = () => {
  if (guard.inBotTurn()) throw new Error('A bot asked for this; only the user can set or change Chief’s goals.');
};

export function needGoal(id: string) {
  const g = state.goals.find((x) => x.id === id);
  if (!g) throw new Error(`No goal with id ${id}. Call list_goals to see valid ids.`);
  return g;
}

/** Where the measure comes from: a page, a connector read tool, or the number by hand. */
function sourceOf(url?: string, connectorTool?: string, args?: unknown): GoalSource {
  if (url && connectorTool) throw new Error('Give url or connector_tool, not both.');
  if (url) return { kind: 'page', url: String(url) };
  if (!connectorTool) return { kind: 'manual' };
  const [connector, ...rest] = String(connectorTool).split('__');
  if (!connector || !rest.length) throw new Error('connector_tool looks like "gmail__search_emails": the connector, two underscores, then the tool.');
  return { kind: 'connector', connector, tool: rest.join('__'), args: args && typeof args === 'object' ? (args as Record<string, unknown>) : {} };
}

const KIND = {
  type: 'string',
  enum: ['reach', 'keep'],
  description:
    'reach: get there once ("newsletter at 5,000"); when a reading crosses the target the goal is met and planning stops. keep: stay there week after week ("inbox under 20", "4 workouts a week"); never met, planned every week, raised in check-ins when it slips. Default reach, or keep when resets is set.',
};
const RESETS = {
  type: 'string',
  enum: ['week', 'month', 'none'],
  description: 'Only for a number that starts again from zero each week or month ("workouts this week", "revenue this month"): judged on its pace through the period. Makes it a keep goal.',
};
const TARGET = { type: 'string', enum: ['at_least', 'at_most'], description: 'Whether the measure should reach at least or stay at most the target.' };

export const goalTools: Record<string, Tool> = {
  create_goal: {
    description:
      'Set a standing goal the user wants Chief to own over weeks ("keep unread client emails under 20", "newsletter at 5,000 subscribers"), with a measure and a target. Use this for an outcome to keep moving; use watch for something to notice and schedule for something to do at a time. The measure is read once a day by plain code from a web page or one of your connector read tools (narrow arguments, e.g. a search query whose result count is the number), or recorded by hand when no source gives it (then give start). It is read once now: if that fails, the goal is not made. Agree the measure, target and weekly job budget with the user first.',
    schema: {
      title: str('Short name, e.g. "Inbox under 20"'),
      why: str('Why it matters to the user, in their words'),
      measure: str('What number is tracked, in plain words, e.g. "unread threads from clients"'),
      unit: str('Unit shown after the number, e.g. "subscribers", "$"'),
      target_op: TARGET,
      target: { type: 'number', description: 'The target number' },
      kind: KIND,
      resets: RESETS,
      url: str('A web page the number is read from. Give this, connector_tool, or neither (recorded by hand).'),
      connector_tool: str('A connector read tool exactly as you see it, e.g. "gmail__search_emails"'),
      arguments: { type: 'object', description: 'Arguments for connector_tool. Keep them narrow, so the result is the number or a short list.' },
      start: { type: 'number', description: 'Only for a goal recorded by hand: today’s number' },
      plan_day: { type: 'number', description: 'Day of the week you draft the week’s plan, 0 = Sunday … 6 = Saturday. Default 1 (Monday).' },
      jobs_per_week: { type: 'number', description: 'How many worker jobs this goal may use a week. Default 5.' },
      usd_per_week: { type: 'number', description: 'Paid-model (OpenRouter or Stav) spending allowed a week. Default 0: subscriptions and local models only.' },
      project_id: str('Project it belongs to, if any'),
    },
    required: ['title', 'measure', 'target_op', 'target'],
    run: async (a) => {
      noBots();
      if (a.project_id && !state.projects.some((p) => p.id === a.project_id)) throw new Error(`No project with id ${a.project_id}. Call list_projects to see valid ids.`);
      const g = await createGoal({
        title: a.title,
        why: a.why,
        what: a.measure,
        unit: a.unit,
        op: a.target_op,
        target: a.target,
        kind: a.kind,
        resets: a.resets,
        source: sourceOf(a.url, a.connector_tool, a.arguments),
        start: a.start,
        planDay: a.plan_day,
        jobsPerWeek: a.jobs_per_week,
        usdPerWeek: a.usd_per_week,
        projectId: a.project_id,
      });
      return { ...describeGoal(g), note: 'Goal set. The measure is read once a day. Now propose this week’s plan with propose_goal_plan; the user approves it in Goals before any job starts.' };
    },
  },
  list_goals: {
    description: 'List the goals you own for the user: measure now, target, trend, this week’s plan and budget.',
    schema: {},
    run: () => ({ goals: state.goals.map(describeGoal) }),
  },
  update_goal: {
    description: 'Change a goal: title, why, target, reach or keep, whether its number restarts, plan day, weekly budget, or pause / resume / mark met / stop it. Only when the user asks for it.',
    schema: {
      goal_id: str('Goal id'),
      title: str('New title'),
      why: str('New reason'),
      target_op: TARGET,
      target: { type: 'number' },
      kind: KIND,
      resets: RESETS,
      plan_day: { type: 'number', description: '0 = Sunday … 6 = Saturday' },
      jobs_per_week: { type: 'number' },
      usd_per_week: { type: 'number' },
      status: { type: 'string', enum: ['active', 'paused', 'met', 'stopped'] },
    },
    required: ['goal_id'],
    run: (a) => {
      noBots();
      const g = needGoal(a.goal_id);
      updateGoal(g, {
        title: a.title,
        why: a.why,
        op: a.target_op,
        target: a.target,
        kind: a.kind,
        resets: a.resets,
        planDay: a.plan_day,
        jobsPerWeek: a.jobs_per_week,
        usdPerWeek: a.usd_per_week,
        status: a.status,
      });
      return describeGoal(g);
    },
  },
  record_goal_reading: {
    description: 'Record today’s number for a goal, when the user tells you it or you found it yourself (say where in note). Mostly for goals recorded by hand.',
    schema: { goal_id: str('Goal id'), value: { type: 'number' }, note: str('Where the number came from') },
    required: ['goal_id', 'value'],
    run: (a) => {
      noBots();
      const g = needGoal(a.goal_id);
      recordReading(g, Number(a.value), 'chief', a.note);
      return describeGoal(g);
    },
  },
  propose_goal_plan: {
    description:
      'Propose this week’s plan for a goal: a few concrete steps, each something a worker can do. The user approves or declines it in Goals (you can’t approve it). Once approved, start the jobs with spawn_agent and goal_id; until then, jobs for the goal are refused. A new plan for the same week replaces the old one and needs approving again.',
    schema: { goal_id: str('Goal id'), steps: { type: 'array', items: { type: 'string' }, description: 'The week’s steps, in order (1 to 10)' } },
    required: ['goal_id', 'steps'],
    run: (a) => {
      noBots();
      const g = needGoal(a.goal_id);
      proposePlan(g, a.steps);
      return { ...describeGoal(g), note: 'Plan sent to the user for approval. You will be told when they answer.' };
    },
  },
  delete_goal: {
    description: 'Remove a goal and its history, for good. Only when the user asks; to stop working on it but keep its history, use update_goal with status stopped.',
    schema: { goal_id: str('Goal id') },
    required: ['goal_id'],
    run: (a) => {
      noBots();
      needGoal(a.goal_id);
      deleteGoal(a.goal_id);
      return { ok: true };
    },
  },
};
