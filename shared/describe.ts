import type { Access } from './types';

const short = (s: unknown, n = 90) => {
  const str = typeof s === 'string' ? s : s == null ? '' : JSON.stringify(s);
  const one = str.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
};

const base = (p: unknown) => (typeof p === 'string' ? p.split('/').slice(-2).join('/') : '');

/** Turn a tool call into a short human label + detail. */
export function describeTool(name: string, input: any): { label: string; detail: string } {
  const i = input ?? {};
  if (name.startsWith('mcp__chief__')) {
    const t = name.slice('mcp__chief__'.length);
    switch (t) {
      case 'spawn_agent':
        return { label: 'Spawned agent', detail: short(i.name) };
      case 'message_agent':
        return { label: 'Messaged agent', detail: short(i.message) };
      case 'stop_agent':
        return { label: 'Stopped agent', detail: short(i.agent_id) };
      case 'get_agent':
        return { label: 'Checked agent', detail: short(i.agent_id) };
      case 'create_project':
        return { label: 'Created project', detail: short(i.name) };
      case 'update_project':
        return { label: 'Updated project', detail: short(i.status ?? i.notes ?? '') };
      case 'create_tasks':
        return { label: 'Planned tasks', detail: short((i.tasks ?? []).map((x: any) => x.title).join(' · '), 140) };
      case 'update_task':
        return { label: 'Updated task', detail: short(i.status ?? '') };
      case 'list_projects':
        return { label: 'Reviewed projects', detail: '' };
      case 'schedule':
        return { label: i.kind === 'reminder' ? 'Set reminder' : i.origin === 'followup' ? 'Set follow-up' : 'Scheduled', detail: short(`${i.title ?? ''}${i.at ? ` · ${i.at}` : ''}`) };
      case 'update_schedule':
        return { label: 'Changed schedule', detail: short(i.status ?? i.at ?? i.title ?? '') };
      case 'cancel_schedule':
        return { label: 'Cancelled schedule', detail: '' };
      case 'list_schedules':
        return { label: 'Reviewed schedules', detail: '' };
      case 'remember':
        return { label: 'Saved to memory', detail: short(i.note) };
      default:
        return { label: t.replace(/_/g, ' '), detail: '' };
    }
  }
  const conn = /^mcp__claude_ai_(Gmail|Google_Calendar)__(.+)$/.exec(name);
  if (conn) {
    const what = conn[2].replace(/_/g, ' ');
    const detail = i.query ?? i.q ?? i.subject ?? i.summary ?? i.timeMin ?? i.time_min ?? '';
    return { label: conn[1] === 'Gmail' ? `Gmail: ${what}` : `Calendar: ${what}`, detail: short(detail) };
  }
  if (name === 'mcp__web__fetch_url') return { label: 'Fetch', detail: short(i.url) + (i.start ? ` (from ${i.start})` : '') };
  if (name.startsWith('mcp__')) {
    const [, server, ...rest] = name.split('__');
    return { label: `${server}: ${rest.join(' ').replace(/[_-]/g, ' ')}`, detail: short(i, 80) };
  }
  switch (name) {
    case 'Bash':
    case 'shell':
      return { label: 'Run', detail: short(i.command, 120) };
    case 'Read':
      return { label: 'Read', detail: base(i.file_path) };
    case 'Write':
      return { label: 'Write', detail: base(i.file_path) };
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return { label: 'Edit', detail: base(i.file_path ?? i.notebook_path) };
    case 'Glob':
      return { label: 'Find files', detail: short(i.pattern) };
    case 'Grep':
      return { label: 'Search code', detail: short(i.pattern) };
    case 'WebSearch':
    case 'web_search':
      return { label: 'Search web', detail: short(i.query) };
    case 'WebFetch':
      return { label: 'Fetch', detail: short(i.url) };
    case 'Agent':
    case 'Task':
      return { label: 'Subagent', detail: short(i.description ?? i.prompt) };
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'todo_list':
      return { label: 'Updated plan', detail: short(i.subject ?? '') };
    case 'file_change':
      return { label: 'Edit', detail: short((i.changes ?? []).map((c: any) => base(c.path)).join(', ')) };
    default:
      return { label: name, detail: short(i, 80) };
  }
}

/** "claude-sonnet-5-5" -> "sonnet-5-5"; local ids pass through. */
export function shortModel(m: string) {
  return m.replace(/^claude-/, '').replace(/\[1m\]$/, '');
}

/** What to show for an agent's model: what it ran on, else what was asked for, else the default. */
export function modelLabel(a: { provider: string; model?: string; activeModel?: string }) {
  const m = a.activeModel || a.model;
  if (m) return shortModel(m);
  return a.provider === 'mock' ? 'demo' : 'default model';
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "every weekday", "every 2 weeks on Monday", "every 3 hours"… */
export function describeRepeat(r: { unit: string; every: number; weekdays?: number[] } | undefined, startAt: number) {
  if (!r) return 'once';
  const n = r.every > 1 ? `${r.every} ` : '';
  const unit = r.every > 1 ? `${r.unit}s` : r.unit;
  if (r.unit === 'week') {
    const days = r.weekdays?.length ? [...r.weekdays].sort() : [new Date(startAt).getDay()];
    if (r.every === 1 && days.join() === '1,2,3,4,5') return 'every weekday';
    if (r.every === 1 && days.length === 7) return 'every day';
    return `every ${n}${unit} on ${days.map((d) => DAY_NAMES[d].slice(0, days.length > 2 ? 3 : undefined)).join(', ')}`;
  }
  if (r.unit === 'month') return `every ${n}${unit} on day ${new Date(startAt).getDate()}`;
  return `every ${n}${unit}`;
}

/** "Today 9:00 AM", "Tomorrow 8:30 AM", "Thu 7:00 PM", "Dec 5, 9:00 AM". */
export function fmtWhen(ts: number, now = Date.now()) {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  if (diff === 0) return `Today ${time}`;
  if (diff === 1) return `Tomorrow ${time}`;
  if (diff === -1) return `Yesterday ${time}`;
  if (diff > 1 && diff < 7) return `${DAY_NAMES[d.getDay()].slice(0, 3)} ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric' })}, ${time}`;
}

export function fmtDuration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

export function fmtTokens(n: number) {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return (n / 1000).toFixed(n < 10_000 ? 1 : 0) + 'k';
  return (n / 1_000_000).toFixed(1) + 'M';
}

/** How each kind of connector access reads on an agent's card. */
export const ACCESS_TEXT: Record<Access, { tag: string; does: string; title: string }> = {
  email: { tag: 'Gmail', does: 'Reads Gmail', title: 'Can read your Gmail and save drafts' },
  calendar: { tag: 'Calendar', does: 'Reads Calendar', title: 'Can read your Google Calendar' },
  send_email: { tag: 'Gmail · send', does: 'Sends Gmail (with your OK)', title: 'Can send email from your Gmail, each one after your OK' },
  edit_calendar: { tag: 'Calendar · edit', does: 'Edits Calendar (with your OK)', title: 'Can change your calendar, each change after your OK' },
  airtable: { tag: 'Airtable', does: 'Reads Airtable', title: 'Can read your Airtable bases and records' },
  edit_airtable: { tag: 'Airtable · edit', does: 'Edits Airtable (with your OK)', title: 'Can create, update and delete Airtable records, each change after your OK' },
};
