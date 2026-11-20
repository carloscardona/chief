import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Agent, AgentEvent, AppState, Settings } from '../shared/types.ts';
import { CLAUDE_MODELS, emptyModelPrefs } from '../shared/models.ts';

/** Model choices, filled in for older state files. The first time, every model already chosen in
 *  Settings is marked on, so the picker never switches off something in use. */
export function withModels(saved: Partial<Settings> | undefined): Settings['models'] {
  const m = emptyModelPrefs();
  if (saved?.models) {
    for (const p of ['claude', 'codex', 'local'] as const) {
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
  autonomy: 'auto',
  notifications: 'scheduled',
  phoneNotifications: 'scheduled',
  connectors: { email: true, calendar: true },
  trustedDevices: [],
  approvals: 'risky',
  approvalTimeoutMin: 30,
  fallback: 'cloud',
  paused: {},
  checkins: { mode: 'morning', morning: '08:00', evening: '18:00', allClear: false },
  models: emptyModelPrefs(),
  localSearch: 'duckduckgo',
};

const blankHealth = { installed: false, loggedIn: false, version: '', detail: 'checking…' };

function load(): AppState {
  let saved: Partial<AppState> = {};
  try {
    saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    /* first run */
  }
  const state: AppState = {
    projects: saved.projects ?? [],
    tasks: saved.tasks ?? [],
    agents: saved.agents ?? [],
    schedules: saved.schedules ?? [],
    approvals: saved.approvals ?? [],
    settings: {
      ...defaultSettings,
      ...(saved.settings ?? {}),
      connectors: { ...defaultSettings.connectors, ...(saved.settings?.connectors ?? {}) },
      checkins: { ...defaultSettings.checkins, ...(saved.settings?.checkins ?? {}) },
      paused: { ...(saved.settings?.paused ?? {}) },
      models: withModels(saved.settings),
    },
    limits: saved.limits ?? {},
    bot: { enabled: false },
    botWebhook: { configured: false },
    n8n: { configured: false, workflows: [], events: { configured: false, on: [] }, build: false },
    n8nOutbox: saved.n8nOutbox ?? [],
    playbooks: [],
    botMessages: saved.botMessages ?? [],
    checkins: saved.checkins ?? [],
    memory: saved.memory ?? [],
    health: { claude: { ...blankHealth }, codex: { ...blankHealth }, local: { ...blankHealth } },
    search: { braveKey: null },
    remote: { installed: false, running: false, host: '', https: false, serving: false, url: '', detail: 'checking…' },
    pushDevices: [],
    connectorsReady: [],
    deviceRequests: [],
    thisDevice: '',
    mock: MOCK,
  };
  for (const m of state.botMessages) if (m.status === 'pending') Object.assign(m, { status: 'failed', reply: 'Chief restarted before answering. Send it again.', answeredAt: Date.now() });
  // An approval can't outlive the agent that was waiting for it.
  for (const a of state.approvals)
    if (a.status === 'pending') Object.assign(a, { status: 'expired', decidedBy: 'restart', decidedAt: Date.now() });
  // Nothing survives a restart mid-turn: the child processes are gone.
  for (const a of state.agents) {
    if (a.status === 'running' || a.status === 'queued') {
      a.status = a.role === 'pm' ? 'done' : 'stopped';
      a.activity = '';
      if (a.role === 'worker') a.error = 'Interrupted when Chief restarted. Message the agent to resume.';
      a.endedAt = Date.now();
    }
  }
  return state;
}

export const state: AppState = load();
export const bus = new EventEmitter();
bus.setMaxListeners(200);

let saveTimer: NodeJS.Timeout | null = null;
function writeState() {
  saveTimer = null;
  const { health: _h, mock: _m, remote: _r, pushDevices: _p, connectorsReady: _c, deviceRequests: _d, thisDevice: _t, bot: _b, botWebhook: _w, n8n: _n8, playbooks: _pb, nextCheckin: _nc, search: _se, ...persisted } = state;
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

export function addEvent(agentId: string, ev: Omit<AgentEvent, 'id' | 'agentId' | 'ts'>): AgentEvent {
  const full: AgentEvent = { id: uid('ev'), agentId, ts: Date.now(), ...ev };
  readEvents(agentId).push(full);
  fs.appendFile(path.join(EVENTS_DIR, `${agentId}.jsonl`), JSON.stringify(full) + '\n', () => {});
  bus.emit('event', full);
  return full;
}

export function deleteEvents(agentId: string) {
  cache.delete(agentId);
  fs.rm(path.join(EVENTS_DIR, `${agentId}.jsonl`), { force: true }, () => {});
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
