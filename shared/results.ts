// Result lines in the main chat (one per Chief answer in a project's conversation). When Chief
// answers the same project again before you've written anything in the main chat (it sent an agent
// back to finish, say), the newer line replaces the older one: one line per piece of work.

type Ev = { id: string; kind: string; thread?: string; result?: boolean };

/** Ids of result lines a newer one for the same project replaces. */
export function replacedResults(events: Ev[]): Set<string> {
  const hidden = new Set<string>();
  const last = new Map<string, string>();
  for (const e of events) {
    if (e.kind === 'user') last.clear();
    else if (e.result && e.thread) {
      const before = last.get(e.thread);
      if (before) hidden.add(before);
      last.set(e.thread, e.id);
    }
  }
  return hidden;
}
