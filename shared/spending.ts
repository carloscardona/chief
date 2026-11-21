// Money actually charged per use, by project. Only OpenRouter turns cost money this way: Claude and
// Codex run on the user's subscriptions, coding plans on a monthly plan, local models on this Mac,
// and OpenRouter's free models cost nothing. Each turn that cost something adds one entry, kept
// even when its agent is cleared from the list or its project is deleted.
import type { SpendEntry } from './types.ts';

export interface SpendSummary {
  total: number;
  month: number;
  today: number;
  turns: number;
  /** Highest first. */
  byModel: { model: string; usd: number }[];
  byProject: { projectId: string | null; usd: number }[];
}

/** `view`: a project id, 'errands' for work outside projects, or null for everything. */
export function summarize(entries: SpendEntry[] | undefined, view: string | null, now = Date.now()): SpendSummary {
  const d = new Date(now);
  const monthStart = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const mine = (entries ?? []).filter((e) => (view === null ? true : view === 'errands' ? !e.projectId : e.projectId === view));
  const models = new Map<string, number>();
  const projects = new Map<string | null, number>();
  let total = 0;
  let month = 0;
  let today = 0;
  for (const e of mine) {
    total += e.usd;
    if (e.at >= monthStart) month += e.usd;
    if (e.at >= dayStart) today += e.usd;
    models.set(e.model, (models.get(e.model) ?? 0) + e.usd);
    projects.set(e.projectId ?? null, (projects.get(e.projectId ?? null) ?? 0) + e.usd);
  }
  const top = <K>(m: Map<K, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]);
  return {
    total,
    month,
    today,
    turns: mine.length,
    byModel: top(models).map(([model, usd]) => ({ model, usd })),
    byProject: top(projects).map(([projectId, usd]) => ({ projectId, usd })),
  };
}

/** "$0.0036", "$0.42", "$12.30": small amounts keep enough digits to mean something. */
export const fmtUsd = (n: number) => `$${n === 0 ? '0' : n < 0.01 ? n.toFixed(4) : n < 100 ? n.toFixed(2) : n.toFixed(0)}`;
