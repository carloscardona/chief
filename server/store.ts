import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Agent, AgentEvent, AppState, Outcome, Settings, SpendEntry } from '../shared/types.ts';
import { ALL_PROVIDERS, CLAUDE_MODELS, emptyModelPrefs } from '../shared/models.ts';

/** Model choices, filled in for older state files. The first time, every model already chosen in
 *  Settings is marked on, so the picker never switches off something in use. */
export function withModels(saved: Partial<Settings> | undefined): Settings['models'] {
  const m = emptyModelPrefs();
  if (saved?.models) {
    for (const p of ALL_PROVIDERS) {
      const x = (saved.models as any)[p] ?? {};
      m[p] = { on: { ...(x.on ?? {}) }, added: Array.isArray(x.added) ? x.added.filter((v: unknown) => typeof v === 'string') : [] };
    }
    return m;
  }
  const keep = (p: 'claude' | 'codex' | 'local', id?: string) => {
    if (!id) return;
    m[p].on[id] = true;
    // A Claude id typed in before there was a list: keep it in the list.
    if (p === 'claude' && !CLAUDE_MODELS.some((c) => c.id === id) && !m.claude.added.includes(id)) m.claude.added.push(id);
  };
  if (saved?.pmProvider === 'claude' || saved?.pmProvider === 'codex') keep(saved.pmProvider, saved.pmModel);
  keep('claude', saved?.claudeWorkerModel);
  keep('codex', saved?.codexWorkerModel);
  keep('local', saved?.localModel);
  return m;
}

/** Before the track record was kept: one outcome per finished worker, unrated, kind unknown. */
export function outcomesFrom(agents: unknown): Outcome[] {
  return (Array.isArray(agents) ? agents : [])
    .filter((a: any) => a?.role === 'worker' && !a.quick && ['done', 'failed', 'stopped'].includes(a.status) && typeof a.provider === 'string')
    .map((a: any) => ({
      agentId: a.id,
      agent: a.name,
      projectId: a.projectId || undefined,
      kind: 'other' as const,
      provider: a.provider,
      model: a.activeModel || a.model || 'default',
      status: a.status,
      turns: Math.max(1, a.turns || 0),
      steps: a.toolCalls || 0,
      minutes: a.startedAt && a.endedAt && a.endedAt > a.startedAt ? Math.round((a.endedAt - a.startedAt) / 6000) / 10 : 0,
      usd: a.provider === 'openrouter' ? a.costUsd || 0 : 0,
      fellBack: a.fellBackFrom ? true : undefined,
      at: a.createdAt || a.updatedAt || Date.now(),
      updatedAt: a.endedAt || a.updatedAt || Date.now(),
    }));
}

/** Before spending was kept on its own: one entry per OpenRouter agent that cost something. */
function spendingFrom(agents: unknown): SpendEntry[] {
  return (Array.isArray(agents) ? agents : [])
    .filter((a: any) => a?.provider === 'openrouter' && typeof a.costUsd === 'number' && a.costUsd > 0)
    .map((a: any) => ({
      at: a.endedAt || a.updatedAt || Date.now(),
      projectId: a.projectId || undefined,
      agentId: a.id,
      agent: a.role === 'pm' ? 'Chief' : a.name,
      provider: 'openrouter' as const,
      model: a.activeModel || a.model || '',
      usd: a.costUsd,
    }));
}

export const HOME = process.env.CHIEF_HOME || path.join(os.homedir(), '.chief');
export const WORKSPACES = path.join(HOME, 'workspaces');
const EVENTS_DIR = path.join(HOME, 'events');
const STATE_FILE = path.join(HOME, 'state.json');

fs.mkdirSync(WORKSPACES, { recursive: true });
fs.mkdirSync(EVENTS_DIR, { recursive: true });

export const MOCK = process.env.CHIEF_MOCK === '1';

const defaultSettings: Settings = {
  pmProvider: MOCK ? 'mock' : 'claude',
  pmModel: '',
  defaultWorkerProvider: MOCK ? 'mock' : 'claude',
  claudeWorkerModel: '',
  codexWorkerModel: '',
  maxConcurrentAgents: 4,
  localBaseUrl: 'http://localhost:1234',
  localModel: '',
  openrouterModel: '',
  stavModel: '',
  opencodeModel: '',
  autonomy: 'auto',
  notifications: 'scheduled',
  phoneNotifications: 'scheduled',
  botNotifications: 'off',
  // The old on/off switches, read once into connectorPrefs. Off for new installs: every connector starts off.
  connectors: { email: false, calendar: false, airtable: false },
  connectorPrefs: {},
  trustedDevices: [],
  approvals: 'risky',
  approvalTimeoutMin: 30,
  uploadLimitMb: 50,
  uploadsKeepDays: 0,
  fallback: 'cloud',
  usageReserve: 90,
  paused: {},
  checkins: { mode: 'morning', morning: '08:00', evening: '18:00', allClear: false },
  models: emptyModelPrefs(),
  localSearch: 'duckduckgo',
  agentLimits: { minutes: 60, toolCalls: 250, costUsd: 5 },
  memoryReview: { on: true, at: '06:30' },
  pastJobs: { on: true, keep: 2000 },
  resumeAfterRestart: true,
  checkUpdates: true,
  browser: { mode: 'off', headed: false, profile: '', connect: 'token' },
  quietHours: { on: false, from: '22:00', to: '07:00', approvals: 'through' },
  setupDoneAt: 0,
};

const blankHealth = { installed: false, loggedIn: false, version: '', detail: 'checking…' };

/** Set when state.json couldn't be read: where the original was kept. Shown to the user at startup. */
export let loadProblem = '';

/** state.json as saved. A missing file is a first run. A file that can't be read or parsed is
 *  copied aside first (its bytes untouched), so starting fresh can never overwrite the real one;
 *  if it can't even be copied, Chief refuses to start rather than risk losing it. */
export function readSaved(file = STATE_FILE): { saved: Partial<AppState>; problem: string } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { saved: {}, problem: '' };
    return { saved: {}, problem: keepAside(file, `it couldn’t be read (${e?.code ?? e?.message ?? e})`) };
  }
  try {
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('not an object');
    return { saved, problem: '' };
  } catch (e: any) {
    return { saved: {}, problem: keepAside(file, `it isn’t valid (${e?.message ?? e})`) };
  }
}

function keepAside(file: string, why: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const copy = `${file}.broken-${stamp}`;
  try {
    fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
  } catch (e: any) {
    throw new Error(
      `Chief's saved state (${file}) can't be loaded because ${why}, and it couldn't be copied aside (${e?.message ?? e}). Chief won't start, so the file isn't overwritten. Fix or move it, then start Chief again.`,
    );
  }
  return `Chief’s saved state couldn’t be loaded because ${why}, so it started empty. The original file was kept unchanged as ${copy}.`;
}

function load(): AppState {
  const { saved, problem } = readSaved();
  loadProblem = problem;
  if (problem) console.error(`[chief] ${problem}`);
  const state: AppState = {
    projects: saved.projects ?? [],
    tasks: saved.tasks ?? [],
    agents: saved.agents ?? [],
    schedules: saved.schedules ?? [],
    watches: saved.watches ?? [],
    goals: saved.goals ?? [],
    skills: saved.skills ?? [],
    skillReviews: saved.skillReviews ?? [],
    approvals: saved.approvals ?? [],
    settings: {
      ...defaultSettings,
      ...(saved.settings ?? {}),
      // The setup screen is for new installs: one that already had settings before it existed (or
      // whose state couldn't be read, so it started empty), and demo mode, count as set up.
      setupDoneAt: typeof saved.settings?.setupDoneAt === 'number' ? saved.settings.setupDoneAt : saved.settings || problem || MOCK ? Date.now() : 0,
      connectors: { ...defaultSettings.connectors, ...(saved.settings?.connectors ?? {}) },
      connectorPrefs: { ...(saved.settings?.connectorPrefs ?? {}) },
      checkins: { ...defaultSettings.checkins, ...(saved.settings?.checkins ?? {}) },
      paused: { ...(saved.settings?.paused ?? {}) },
      models: withModels(saved.settings),
      agentLimits: { ...defaultSettings.agentLimits, ...(saved.settings?.agentLimits ?? {}) },
      memoryReview: { ...defaultSettings.memoryReview, ...(saved.settings?.memoryReview ?? {}) },
      pastJobs: { ...defaultSettings.pastJobs, ...(saved.settings?.pastJobs ?? {}) },
      quietHours: { ...defaultSettings.quietHours, ...(saved.settings?.quietHours ?? {}) },
      browser: { ...defaultSettings.browser, ...(saved.settings?.browser ?? {}) },
    },
    limits: saved.limits ?? {},
    usage: saved.usage ?? {},
    bot: { enabled: false },
    botWebhook: { configured: false },
    n8n: { configured: false, instances: [], workflows: [], events: { configured: false, on: [] }, build: false },
    n8nOutbox: saved.n8nOutbox ?? [],
    playbooks: [],
    notebooks: {},
    botMessages: saved.botMessages ?? [],
    botNotices: Array.isArray(saved.botNotices) ? saved.botNotices : [],
    ledger: Array.isArray(saved.ledger) ? saved.ledger : [],
    spending: Array.isArray(saved.spending) ? saved.spending.filter((e: any) => e && typeof e.usd === 'number' && typeof e.at === 'number') : spendingFrom(saved.agents),
    update: { current: '', dismissed: typeof saved.update?.dismissed === 'string' ? saved.update.dismissed : undefined },
    removedUploads: Array.isArray(saved.removedUploads) ? saved.removedUploads.filter((p: unknown) => typeof p === 'string') : [],
    uploads: Array.isArray(saved.uploads) ? saved.uploads.filter((u: any) => u && typeof u.path === 'string' && typeof u.at === 'number') : [],
    outcomes: Array.isArray(saved.outcomes) ? saved.outcomes.filter((o: any) => o && typeof o.agentId === 'string' && typeof o.at === 'number') : outcomesFrom(saved.agents),
    memoryProposals: Array.isArray(saved.memoryProposals) ? saved.memoryProposals : [],
    quietHeld: Array.isArray(saved.quietHeld) ? saved.quietHeld : [],
    memoryReviews: Array.isArray(saved.memoryReviews) ? saved.memoryReviews : [],
    pmInbox: (Array.isArray(saved.pmInbox) ? saved.pmInbox : []).filter((i: any) => i && i.kind !== 'bot' && ['user', 'update', 'scheduled'].includes(i.kind) && typeof i.text === 'string'),
    pmThreads: saved.pmThreads && typeof saved.pmThreads === 'object' ? saved.pmThreads : {},
    pmActiveThread: typeof saved.pmActiveThread === 'string' ? saved.pmActiveThread : 'main',
    checkins: saved.checkins ?? [],
    memory: saved.memory ?? [],
    health: { claude: { ...blankHealth }, codex: { ...blankHealth }, local: { ...blankHealth }, openrouter: { ...blankHealth }, stav: { ...blankHealth }, opencode: { ...blankHealth } },
    search: { braveKey: null },
    openrouter: null,
    stav: null,
    remote: { installed: false, running: false, host: '', https: false, serving: false, url: '', detail: 'checking…' },
    pushDevices: [],
    connectorsReady: [],
    connectorCatalog: [],
    deviceRequests: [],
    pairCodes: {},
    thisDevice: '',
    mock: MOCK,
  };
  for (const m of state.botMessages) if (m.status === 'pending') Object.assign(m, { status: 'failed', reply: 'Chief restarted before answering. Send it again.', answeredAt: Date.now() });
  // An approval can't outlive the agent that was waiting for it.
  for (const a of state.approvals) if (a.status === 'pending') Object.assign(a, { status: 'expired', decidedBy: 'restart', decidedAt: Date.now() });
  // Coding plans were removed in 0.1.3: anything a 0.1.2 install set to one goes back to Claude.
  const st = state.settings as any;
  for (const k of ['pmProvider', 'defaultWorkerProvider'] as const) if (st[k] === 'plan') st[k] = MOCK ? 'mock' : 'claude';
  delete st.planModel;
  delete (st.paused ?? {}).plan;
  delete (state.limits as any).plan;
  for (const a of state.agents as any[]) if (a.provider === 'plan') a.provider = 'claude';
  // Nothing survives a restart mid-turn: the child processes are gone.
  for (const a of state.agents) {
    if (a.status === 'running' || a.status === 'queued') {
      a.status = a.role === 'pm' ? 'done' : 'stopped';
      a.activity = '';
      if (a.role === 'worker') {
        a.error = 'Interrupted when Chief restarted. Message the agent to resume.';
        if (!a.quick) a.interruptedAt = a.updatedAt || Date.now();
      }
      a.endedAt = Date.now();
    }
  }
  return state;
}

export const state: AppState = load();

/** Where a conversation's events are kept: the main chat is "pm", a project's is "pm.<projectId>". */
export const chatId = (thread?: string | null) => (!thread || thread === 'main' ? 'pm' : `pm.${thread}`);
/** The thread a chat id belongs to ("main" or a project id). */
export const threadOf = (id: string) => (id === 'pm' ? 'main' : id.startsWith('pm.') ? id.slice(3) : null);
/** Where an agent's events go: Chief's go to the conversation it's in right now. */
export const evId = (a: { id: string; role: string }) => (a.role === 'pm' ? chatId(state.pmActiveThread) : a.id);
export const bus = new EventEmitter();
bus.setMaxListeners(200);

let saveTimer: NodeJS.Timeout | null = null;
/** Set while Chief is being removed (uninstall.ts): nothing is written to its folder again. */
let halted = false;
export function haltWrites() {
  halted = true;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
}
function writeState() {
  if (halted) return;
  saveTimer = null;
  const {
    health: _h,
    mock: _m,
    remote: _r,
    pushDevices: _p,
    connectorsReady: _c,
    connectorCatalog: _cc,
    deviceRequests: _d,
    pairCodes: _pc,
    thisDevice: _t,
    bot: _b,
    botWebhook: _w,
    n8n: _n8,
    playbooks: _pb,
    nextCheckin: _nc,
    search: _se,
    openrouter: _or,
    stav: _sv,
    notebooks: _nb,
    ...persisted
  } = state;
  // Bot messages in the queue aren't kept: on restart they're answered as failed.
  persisted.pmInbox = state.pmInbox.filter((i) => i.kind !== 'bot');
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2));
  fs.renameSync(tmp, STATE_FILE);
}

/** Call after any mutation of `state`. */
export function changed() {
  if (!saveTimer) saveTimer = setTimeout(writeState, 150);
  bus.emit('state');
}

export function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    writeState();
  }
}

export const uid = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;

const cache = new Map<string, AgentEvent[]>();

export function readEvents(agentId: string): AgentEvent[] {
  let list = cache.get(agentId);
  if (!list) {
    list = [];
    try {
      const raw = fs.readFileSync(path.join(EVENTS_DIR, `${agentId}.jsonl`), 'utf8');
      for (const line of raw.split('\n')) {
        if (!line) continue;
        try {
          list.push(JSON.parse(line));
        } catch {
          /* torn line */
        }
      }
    } catch {
      /* no log yet */
    }
    cache.set(agentId, list);
  }
  return list;
}

export function addEvent(agentId: string, ev: Omit<AgentEvent, 'id' | 'agentId' | 'ts'> & { ts?: number }): AgentEvent {
  const full: AgentEvent = { id: uid('ev'), agentId, ts: Date.now(), ...ev };
  readEvents(agentId).push(full);
  if (!halted) fs.appendFile(path.join(EVENTS_DIR, `${agentId}.jsonl`), JSON.stringify(full) + '\n', () => {});
  bus.emit('event', full);
  return full;
}

/** Chief's earlier conversations, kept when a new one starts (the memory review reads them). */
export const ARCHIVE_DIR = path.join(EVENTS_DIR, 'archive');

/** Keep an agent's events in the archive instead of deleting them (Chief's chat, on "New conversation"). */
export function archiveEvents(agentId: string) {
  cache.delete(agentId);
  const from = path.join(EVENTS_DIR, `${agentId}.jsonl`);
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  fs.renameSync(from, path.join(ARCHIVE_DIR, `${agentId}-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`));
}

/** Archived events of an agent, oldest file first (for reading back old conversations). */
export function readArchivedEvents(agentId: string): AgentEvent[] {
  let names: string[] = [];
  try {
    names = fs
      .readdirSync(ARCHIVE_DIR)
      .filter((n) => n.startsWith(`${agentId}-`) && n.endsWith('.jsonl'))
      .sort();
  } catch {
    return [];
  }
  return names.flatMap((n) =>
    fs
      .readFileSync(path.join(ARCHIVE_DIR, n), 'utf8')
      .split('\n')
      .flatMap((l) => {
        try {
          return l.trim() ? [JSON.parse(l) as AgentEvent] : [];
        } catch {
          return [];
        }
      }),
  );
}

export function deleteEvents(agentId: string) {
  cache.delete(agentId);
  fs.rm(path.join(EVENTS_DIR, `${agentId}.jsonl`), { force: true }, () => {});
}

/** Remove an agent's archived conversations too (e.g. a deleted project's old chats). */
export function deleteArchivedEvents(agentId: string) {
  try {
    for (const n of fs.readdirSync(ARCHIVE_DIR)) if (n.startsWith(`${agentId}-`) && n.endsWith('.jsonl')) fs.rmSync(path.join(ARCHIVE_DIR, n), { force: true });
  } catch {
    /* no archive yet */
  }
}

export const getAgent = (id: string): Agent | undefined => state.agents.find((a) => a.id === id);

export function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'project'
  );
}
