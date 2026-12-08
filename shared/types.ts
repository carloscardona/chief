import type { AcpId } from './acp.ts';
import type { HostedId } from './hosted.ts';

export type Provider = RealProvider | 'mock';
/** HostedId (openrouter, stav): pay-per-use credit for many companies' models, run through Claude
 *  Code (shared/hosted.ts). AcpId (opencode): an agent's own program, driven over the Agent Client
 *  Protocol (server/acp.ts); agents only, never Chief itself. */
export type RealProvider = 'claude' | 'codex' | 'local' | HostedId | AcpId;

export type AgentStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped';
export type TaskStatus = 'todo' | 'in_progress' | 'blocked' | 'done';
export type ProjectStatus = 'active' | 'paused' | 'done';

export interface Project {
  id: string;
  name: string;
  description: string;
  status: ProjectStatus;
  path: string;
  notes: string;
  /** Actions the user said to always allow in this project (exact command or file). */
  allowRules?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface Task {
  id: string;
  projectId: string;
  title: string;
  description: string;
  status: TaskStatus;
  notes: string;
  /** Deadline as a local date, YYYY-MM-DD. */
  due?: string;
  createdAt: number;
  updatedAt: number;
}

export interface Repeat {
  unit: 'hour' | 'day' | 'week' | 'month';
  every: number;
  /** Weekly only: which days, 0 = Sunday. Empty means the weekday of the first run. */
  weekdays?: number[];
}

export interface Schedule {
  id: string;
  projectId?: string;
  title: string;
  /** reminder: shown to the user as is. task: instructions Chief carries out when it fires. */
  kind: 'reminder' | 'task';
  text: string;
  /** First run; recurring schedules keep its time of day (and day of month). */
  startAt: number;
  /** Next time it fires; 0 once a one-off has run. */
  nextRun: number;
  repeat?: Repeat;
  status: 'active' | 'paused' | 'done';
  lastRun?: number;
  runs: number;
  /** Who set it up: Chief on the user's request, or Chief for its own follow-up. */
  origin: 'user' | 'followup';
  createdAt: number;
  updatedAt: number;
}

/** Something Chief keeps an eye on (server/watches.ts): a source read on a timer, a condition the
 *  cheapest model checks only when the source changed, and a note to the user when it matches. */
export type WatchSource = { kind: 'connector'; connector: string; tool: string; args: Record<string, unknown> } | { kind: 'page'; url: string };

export interface Watch {
  id: string;
  projectId?: string;
  title: string;
  /** What to look for, in plain language ("an email from a client about an invoice"). */
  condition: string;
  source: WatchSource;
  everyMin: number;
  /** tell: a note, a notification, and Chief suggests a next step. notify: the note and notification only. */
  action: 'tell' | 'notify';
  status: 'active' | 'paused';
  nextCheck: number;
  lastCheck?: number;
  /** What the last check found: a hash to spot "nothing new", and a shortened copy to compare against. */
  lastHash?: string;
  lastText?: string;
  /** Items already reported (an email id, a row id, a price), so nothing is reported twice. */
  seenKeys: string[];
  hits: { at: number; summary: string }[];
  /** How the last check went, in a few words ("Nothing new", "Changed, nothing for you"). */
  lastResult?: string;
  checks: number;
  /** Paid-model checks today, for the daily cap: the local date and how many. */
  paidDay?: string;
  paidChecks?: number;
  lastProblem?: string;
  failures: number;
  createdAt: number;
  updatedAt: number;
}

/** A standing objective Chief owns (server/goals.ts): a measure read on a timer, a target, a weekly
 *  plan the user approves, and a budget of jobs. */
export type GoalSource = WatchSource | { kind: 'manual' };

export interface GoalReading {
  at: number;
  value: number;
  /** code: read straight from the source; model: picked out by the cheapest model; user / chief: recorded by hand. */
  by: 'code' | 'model' | 'user' | 'chief';
  note?: string;
}

export interface GoalPlan {
  /** The Monday the plan's week starts, local date YYYY-MM-DD. */
  week: string;
  steps: string[];
  status: 'draft' | 'approved' | 'declined';
  proposedAt: number;
  decidedAt?: number;
}

export interface Goal {
  id: string;
  projectId?: string;
  title: string;
  why?: string;
  measure: { source: GoalSource; what: string; unit?: string };
  target: { op: 'at_least' | 'at_most'; value: number };
  /** reach: get there once, then the goal is met. keep: stay there; never met, planned every week.
   *  Missing on goals made before keep goals existed: reach. */
  kind?: 'reach' | 'keep';
  /** A keep goal whose number starts again from zero each week or month (workouts this week,
   *  revenue this month): judged on its pace through the period, not on its trend. */
  resets?: 'week' | 'month';
  readings: GoalReading[];
  /** Day of the week Chief drafts the week's plan, 0 = Sunday. */
  planDay: number;
  plan?: GoalPlan;
  budget: { jobsPerWeek: number; usdPerWeek: number };
  /** Use so far in the current week (start = its Monday, YYYY-MM-DD; agentIds = the week's jobs). */
  week: { start: string; jobs: number; usd: number; agentIds: string[] };
  /** The week (its Monday) Chief was last asked to draft a plan, so it's asked once. */
  planAsked?: string;
  status: 'active' | 'paused' | 'met' | 'stopped';
  /** When the target was reached. */
  metAt?: number;
  nextRead: number;
  lastHash?: string;
  lastProblem?: string;
  createdAt: number;
  updatedAt: number;
}

/** A skill the user added (server/skills.ts): a SKILL.md plus helper files in ~/.chief/skills/<slug>,
 *  listed in the instructions of the agents allowed to use it. */
export type SkillScope = 'all' | 'off' | { projects: string[] };

export interface SkillFile {
  path: string;
  bytes: number;
  /** A script or program an agent could run. */
  runnable: boolean;
}

export interface SkillInfo {
  slug: string;
  name: string;
  description: string;
  source: 'mac' | 'github' | 'upload' | 'playbook';
  /** Where it came from: a folder on this Mac, a GitHub address, or `playbook:<slug>`. */
  origin: string;
  scope: SkillScope;
  files: SkillFile[];
  bytes: number;
  /** Made from a playbook: that playbook's `hash` then, to tell when it changed. */
  playbookHash?: string;
  addedAt: number;
}

/** A skill waiting for the user to look it over: nothing is saved until they press Add. */
export interface SkillReview {
  id: string;
  name: string;
  description: string;
  source: SkillInfo['source'];
  origin: string;
  files: SkillFile[];
  bytes: number;
  /** The SKILL.md, shown as text. */
  text: string;
  /** Hidden files and folders that weren't taken (.git, .gitignore). */
  leftOut?: string[];
  /** The cheapest model's read of what it does that needs care; advice only. */
  safety?: { concerns: string[]; summary: string; by?: string; problem?: string };
  /** Replacing a skill already added under this slug. */
  replaces?: string;
  /** Chief suggested it: why. */
  why?: string;
  playbookHash?: string;
  createdAt: number;
}

export interface Todo {
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/** Connectors Chief can grant to an agent. email/calendar read (and draft); send_email and
 *  edit_calendar also allow sending and changing events, each one only after the user's yes. airtable reads
 *  the user's Airtable bases; edit_airtable also creates, updates and deletes records and adds comments, each after a yes. */
export type Access = string;
/** Old grant names, still accepted: they mean "<connector>:read" or "<connector>:edit". */
export const LEGACY_ACCESS: Record<string, string> = {
  email: 'gmail:read',
  send_email: 'gmail:edit',
  calendar: 'google_calendar:read',
  edit_calendar: 'google_calendar:edit',
  airtable: 'airtable:read',
  edit_airtable: 'airtable:edit',
};

/** How much agents may do with one connector (Settings › Connectors). */
export type ConnectorMode = 'off' | 'read' | 'edit';
/** Where a tool falls: runs freely, waits for the user's OK, or is never available. */
export type ToolClass = 'read' | 'ask' | 'never';
export interface ConnectorPref {
  mode: ConnectorMode;
  /** The user's own sorting of particular tools, over Chief's. */
  overrides?: Record<string, ToolClass>;
}
/** One connector as Settings shows it (its tools are fetched when the row is opened). */
export interface ConnectorSummary {
  id: string;
  name: string;
  /** chatgpt: a ChatGPT app (through Codex); codex: an MCP server in Codex's config; claude: a claude.ai connector; custom: one the user added. */
  sources: ('chatgpt' | 'codex' | 'claude' | 'custom')[];
  /** hub: Chief calls it itself, so any agent can use it. claude: only inside a Claude agent. */
  route: 'hub' | 'claude';
  mode: ConnectorMode;
  counts: Record<ToolClass, number>;
  customId?: string;
  error?: string;
}
export interface ConnectorToolInfo {
  name: string;
  description: string;
  /** Chief's own sorting, and the one in effect (the user's, if they moved it). */
  auto: ToolClass;
  cls: ToolClass;
  readOnly?: boolean;
  destructive?: boolean;
}
/** The read connectors a user can switch on in Settings (each with a send/edit variant above). */
export type Connector = 'email' | 'calendar' | 'airtable';

export interface FileChange {
  path: string;
  status: 'added' | 'modified' | 'deleted';
}

/** What a worker changed in its folder, from Chief's snapshots. */
export interface AgentEdits {
  /** Snapshot taken before its first turn. */
  before: string;
  /** Snapshot taken after its latest turn. */
  after: string;
  files: FileChange[];
  /** Another worker was changing the same folder at the same time, so `files` may include its work. */
  overlap: boolean;
  /** Set once the user undid these changes; `snapshot` is the folder just before the undo, for redo. */
  undone?: { at: number; snapshot: string };
  error?: string;
  /** No snapshot because this Mac has no git yet (Apple's command line tools): undo isn't available. */
  noGit?: boolean;
}

export interface Agent {
  id: string;
  role: 'pm' | 'worker';
  name: string;
  projectId?: string;
  taskId?: string;
  /** The goal this job works toward (server/goals.ts), counted against its weekly budget. */
  goalId?: string;
  provider: Provider;
  /** Model requested for this agent; empty means the provider's default. */
  model?: string;
  /** Model the provider reported it actually ran on, most recent turn. */
  activeModel?: string;
  /** Why Chief picked this provider and model, in its words. */
  modelWhy?: string;
  /** What kind of job this is, as Chief classed it (for the track record). */
  kind?: JobKind;
  /** The conversation Chief started it from ('main' or a project id): its report goes back there. */
  askedIn?: string;
  /** The playbook Chief was following when it started this agent. */
  playbook?: string;
  /** Set when a restart interrupted this worker mid-turn (or while queued): when it was last active. */
  interruptedAt?: number;
  /** Chief already resumed it once after a restart; it won't again until a turn finishes. */
  autoResumed?: boolean;
  /** Bot messages this agent's work was started for (directly, or as follow-up work). */
  botMessageIds?: string[];
  /** A quick job: one direct request to the local model, no tools. */
  quick?: { json: boolean; inputs: string[] };
  /** Moved here from another provider when that one hit its usage limit. */
  fellBackFrom?: { provider: Provider; model?: string; at: number };
  /** The PM's conversations on other providers, so it can go back to one after a fallback. */
  savedSessions?: Partial<Record<Provider, { id: string; live: boolean; at: number }>>;
  status: AgentStatus;
  sessionId?: string;
  /** True once the provider has a conversation we can resume. */
  sessionLive?: boolean;
  cwd: string;
  prompt: string;
  /** One-line description of what the agent is doing right now. */
  activity: string;
  result: string;
  error: string;
  todos: Todo[];
  /** Live subagents the worker itself has spawned. */
  subagents: { id: string; label: string; done: boolean }[];
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  turns: number;
  toolCalls: number;
  edits?: AgentEdits;
  /** PM only: the version of Chief's tools it last saw, to notice when they changed. */
  toolsVersion?: string;
  /** Connectors this agent may read, granted by Chief for its task. */
  /** May build, change and fix n8n workflows (through Chief's n8n proxy). */
  /** May build, change and fix workflows on this n8n. `true` is from before there were two (read as the one with building on). */
  n8n?: N8nSlot | true;
  /** May use a web browser (a fresh, signed-out one; see server/browser.ts). */
  browser?: boolean;
  /** The user asked Chief not to keep this job in its log of past jobs (server/jobLog.ts). */
  noRecall?: boolean;
  access?: Access[];
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  endedAt?: number;
}

export type EventKind =
  | 'user' // message from the human
  | 'manager' // message from the PM to a worker
  | 'notice' // system note (agent finished, etc.)
  | 'text'
  | 'thinking'
  | 'tool'
  | 'tool_result'
  | 'result'
  | 'error'
  | 'reminder'; // a reminder the user scheduled, shown in Chief's chat

/** A file the user attached in the chat, saved on the Mac (server/uploads.ts). */
export interface Attachment {
  /** Its name in the conversation's uploads folder. */
  name: string;
  /** Full path on the Mac. */
  path: string;
  size: number;
  type: string;
}

export interface UploadRecord {
  path: string;
  size: number;
  at: number;
  /** A bot's name, if a bot sent it. */
  bot?: string;
}

export interface AgentEvent {
  id: string;
  agentId: string;
  ts: number;
  kind: EventKind;
  text?: string;
  toolId?: string;
  toolName?: string;
  input?: unknown;
  isError?: boolean;
  /** Set when the event came from a subagent of this agent. */
  parentToolId?: string;
  /** A message to Chief from a bot, not the user: the bot's name. */
  from?: string;
  /** The user invoked this playbook with /name. */
  playbook?: string;
  /** Files the user attached to this message. */
  files?: Attachment[];
  /** A notice that points to a project's conversation (opens it when clicked). */
  thread?: string;
  /** Copied from the main chat into a project's conversation (shown under "From the main chat"). */
  imported?: boolean;
  /** Chief's result for a project, in the main chat: shown as a card; a newer one replaces it. */
  result?: boolean;
  /** On Chief's own result events: who answered the turn, its tool steps, and its cost when paid per use. */
  reply?: { provider: Provider; model?: string; steps: number; costUsd?: number };
}

/** A saved playbook: how a kind of job was done well. The steps live in its file. */
export interface PlaybookInfo {
  slug: string;
  name: string;
  description: string;
  /** When Chief should reach for it. */
  useWhen: string;
  uses: number;
  lastUsed?: number;
  updatedAt: number;
  /** When the user last looked it over: made it, edited it, or pressed "Looks fine". */
  reviewedAt?: number;
  /** The last time following it went wrong (an agent failed, or Chief had to work around a step). */
  lastProblem?: { at: number; note: string };
  /** The review reason the last check-in already raised, so it isn't raised again. */
  flagged?: string;
  /** Why it needs a look now, if it does. */
  review?: { kind: 'problem' | 'stale' | 'unused'; text: string };
  /** A fingerprint of what it says (name, description, use when, steps), not of its bookkeeping:
   *  a skill made from it keeps the one it was made from, to tell when the playbook changed. */
  hash: string;
}

export type NoteKind = 'decision' | 'fact' | 'shipped' | 'flag';
/** One line of a project's notebook. */
export interface NotebookEntry {
  /** d1, f2, s3, !4: the letter says the kind. */
  id: string;
  kind: NoteKind;
  /** YYYY-MM-DD. */
  date: string;
  text: string;
  why?: string;
  /** user, chief, or "agent ag_…". */
  source?: string;
  /** Decisions: replaced by this entry id, or "withdrawn". */
  superseded?: string;
  /** Flags. */
  status?: 'open' | 'resolved';
  waitingOn?: 'user' | 'external' | 'agent';
  task?: string;
  resolvedOn?: string;
  resolution?: string;
}
/** A project's notebook: decisions, facts, what shipped and open blockers, kept in NOTEBOOK.md. */
export interface Notebook {
  projectId: string;
  path: string;
  notes: string;
  entries: NotebookEntry[];
  /** The file couldn't be read: Chief won't write it until it's fixed. */
  error?: string;
  exists: boolean;
}

/** An action with effects outside Chief that was done: approved by the user, or run automatically.
 *  Used to catch repeats after a retry, a provider switch or a restart. */
export interface LedgerEntry {
  /** Hash of the tool and its input. */
  key: string;
  tool: string;
  summary: string;
  agentId: string;
  projectId?: string;
  taskId?: string;
  at: number;
  via: 'approved' | 'auto';
}

/** What kind of job a worker did, as Chief classed it when starting it (for the track record). */
export type JobKind = 'research' | 'coding' | 'writing' | 'data' | 'lookup' | 'other';
export const JOB_KINDS: JobKind[] = ['research', 'coding', 'writing', 'data', 'lookup', 'other'];

/** How a worker's job turned out, kept after the agent is cleared: the track record Chief picks
 *  models from (shared/scorecard.ts). One per worker, updated as each turn ends. */
export interface Outcome {
  agentId: string;
  /** The agent's name then. */
  agent: string;
  projectId?: string;
  /** The task it worked on, to tell when a later job redid it. */
  taskId?: string;
  /** The goal it worked toward (missing on outcomes from before 0.1.26). */
  goalId?: string;
  kind: JobKind;
  provider: Provider;
  model: string;
  /** How its latest turn ended. (A turn that hit a usage limit moves or waits; it isn't recorded.) */
  status: 'done' | 'failed' | 'stopped';
  turns: number;
  /** Tool calls, all turns. */
  steps: number;
  /** Minutes working, all turns. */
  minutes: number;
  /** Money spent per use (hosted providers only: OpenRouter, Stav). */
  usd: number;
  /** Tokens, all turns (missing on outcomes from before 0.1.22). */
  tokensIn?: number;
  tokensOut?: number;
  /** It ran here because the provider Chief picked was out: not held against this model. */
  fellBack?: boolean;
  /** Follow-ups after it finished: the work wasn't usable as delivered (shared/grades.ts). */
  sentBack?: number;
  /** A later job of the same kind on the same task, which redid this one. */
  redoneBy?: string;
  verdict?: 'good' | 'bad';
  by?: 'user' | 'chief';
  reason?: string;
  at: number;
  updatedAt: number;
}

/** One agent turn that cost money per use (a hosted provider), for spending by project (shared/spending.ts). */
export interface SpendEntry {
  at: number;
  /** None: an errand, or Chief itself in the main conversation. */
  projectId?: string;
  agentId: string;
  /** The agent's name then ("Hotel comparer"; "Chief" for Chief itself). */
  agent: string;
  provider: Provider;
  model: string;
  /** US dollars, at the provider's prices. */
  usd: number;
}

/** A memory change the nightly review proposed, waiting for Keep or Skip. */
export interface MemoryProposal {
  id: string;
  kind: 'add' | 'update' | 'remove';
  /** The memory it changes (update, remove), as it was. */
  old?: string;
  /** The new memory (add, update). */
  text?: string;
  why: string;
  at: number;
  /** Which model proposed it. */
  by: string;
}
/** One run of the memory review. */
export interface MemoryReviewRun {
  at: number;
  by?: string;
  proposals: number;
  error?: string;
  /** Models that couldn't do it, and why (e.g. the local model wasn't available). */
  skipped?: string[];
  /** The newest chat event it read: the next review starts after it. */
  until?: number;
}

/** One thing waiting for Chief's next turn. */
export interface PMQueued {
  kind: 'user' | 'update' | 'scheduled' | 'bot';
  text: string;
  bot?: BotMessage;
  links?: string[];
  /** The conversation it belongs to: a project id, or missing for the main chat. */
  thread?: string;
  /** What came back, in a few words ("Researcher finished"), for the main chat's line about it. */
  label?: string;
}

/** One of Chief's conversations other than the one it's in right now: its provider session, kept
 *  while Chief talks in another. The main chat is "main"; a project's conversation is its id. */
export interface PMThread {
  sessionId?: string;
  sessionLive?: boolean;
  /** The provider the session is on. */
  provider?: Provider;
  savedSessions?: Partial<Record<Provider, { id: string; live: boolean; at: number }>>;
  toolsVersion?: string;
  /** The last time anything was said in it (for the unread dot). */
  lastAt?: number;
  /** Older talk about the project was already looked for in the main chat. */
  backfilled?: boolean;
}

/** A message a bot sent Chief through the bot inbox, and Chief's reply to it. */
export interface BotMessage {
  id: string;
  from: string;
  text: string;
  projectId?: string;
  /** Files the bot sent with it (uploaded first to /api/bot/files). */
  files?: Attachment[];
  at: number;
  /** pending → answered (Chief's first reply) → done or failed, once the work it started is finished. */
  status: 'pending' | 'answered' | 'done' | 'failed';
  /** Chief's first reply. */
  reply?: string;
  answeredAt?: number;
  /** The result once everything is finished: the agents' reports, or Chief's reply if it started none. */
  finalReply?: string;
  finishedAt?: number;
  /** Sending the result to the bot webhook. */
  webhook?: { status: 'pending' | 'sent' | 'failed' | 'off'; attempts: number; nextAt?: number; lastError?: string; sentAt?: number; /** The receiver's last HTTP status. */ code?: number };
}

/** A notification for the bot webhook: the same short title and line a phone gets. */
export interface BotNotice {
  id: string;
  /** What it's about: a step waiting for an OK, Chief reporting, a reminder, a scheduled run, a usage limit. */
  kind: 'approval' | 'update' | 'reminder' | 'scheduled' | 'limit';
  title: string;
  text: string;
  project?: { id: string; name: string };
  at: number;
  webhook: NonNullable<BotMessage['webhook']>;
}

export interface Settings {
  pmProvider: Provider;
  pmModel: string;
  defaultWorkerProvider: Provider;
  claudeWorkerModel: string;
  codexWorkerModel: string;
  maxConcurrentAgents: number;
  /** Where LM Studio (or another Anthropic-compatible local server) listens. */
  localBaseUrl: string;
  /** Local model id; empty means automatic: the loaded one, else the one used last. */
  localModel: string;
  /** The local model Chief used most recently, for automatic choice while none is loaded. */
  lastLocalModel?: string;
  /** OpenRouter model id; empty means the first one switched on. */
  openrouterModel: string;
  /** Stav model id; empty means the first one switched on. */
  stavModel: string;
  /** OpenCode free model id (opencode/…); empty means the first one switched on. */
  opencodeModel: string;
  /** Cline free model id; empty means the first one switched on. */
  clineModel: string;
  /** How much workers may do without anyone approving it.
   *  edits: edit files in their workspace; anything else that needs approval is denied.
   *  auto:  Claude Code's auto mode decides per action (Codex: sandboxed to the workspace).
   *  full:  every permission check and sandbox is off. */
  autonomy: 'edits' | 'auto' | 'full';
  /** Desktop notifications. scheduled: reminders and what Chief says after a scheduled run.
   *  all: also whenever Chief reports on finished agents. */
  notifications: 'all' | 'scheduled' | 'off';
  /** Same choices, for phones that signed up for notifications. */
  phoneNotifications: 'all' | 'scheduled' | 'off';
  /** Same choices, for the bot webhook (off until the user turns it on). */
  botNotifications: 'all' | 'scheduled' | 'off';
  /** Which of the user's connectors Chief may read and grant to agents. */
  /** Before per-connector settings: Gmail, Calendar and Airtable on or off. Read once, to fill connectorPrefs. */
  connectors: Record<Connector, boolean>;
  connectorPrefs: Record<string, ConnectorPref>;
  /** Devices allowed to open Chief through Tailscale, besides this Mac. */
  trustedDevices: Device[];
  /** risky: agents wait for the user's yes before risky steps. off: they never ask (risky steps are
   *  left to Claude Code's own judgement, as before). */
  approvals: 'risky' | 'off';
  /** How long an approval waits before the step is skipped. */
  approvalTimeoutMin: number;
  /** The largest file that can be attached (app or bot), in MB. */
  uploadLimitMb: number;
  /** Delete uploads older than this many days; 0 keeps them. */
  uploadsKeepDays: number;
  /** When Claude or Codex hits its usage limit. cloud: move the work to the other one.
   *  any: also to the local model. off: wait for the limit to reset. */
  fallback: 'cloud' | 'any' | 'off';
  /** Move new work off a subscription once this much of a usage window is used (percent), so it
   *  doesn't run out mid-job. 0: only when it's used up. Follows `fallback` for where work goes. */
  usageReserve: number;
  /** Providers the user paused: no new work goes to them until they unpause. */
  paused: Partial<Record<RealProvider, boolean>>;
  /** Daily check-ins: Chief reviews everything and tells you what needs you. Times are HH:MM, local. */
  checkins: { mode: 'off' | 'morning' | 'twice'; morning: string; evening: string; allClear: boolean };
  /** Settings › Models: which models Chief may use. `on` overrides a model's default (most are on;
   *  older ones start off); `added` are ids the user typed in themselves. */
  models: Record<RealProvider, { on: Record<string, boolean>; added: string[] }>;
  /** Where local agents' web searches go (Chief runs them; local models have no search of their own). */
  localSearch: 'duckduckgo' | 'brave' | 'off';
  /** Limits on each worker turn (a follow-up gets a fresh allowance). 0 means no limit. Time spent
   *  waiting for the user's approvals doesn't count. Cost applies to Claude workers. */
  agentLimits: { minutes: number; toolCalls: number; costUsd: number };
  /** Nightly memory review: a model reads the day's chat and proposes memory changes for the user to keep or skip. */
  memoryReview: { on: boolean; at: string };
  /** Keep a log of past jobs on this Mac (brief and report), searched for Chief and new jobs. */
  pastJobs: { on: boolean; keep: number };
  /** After a restart, carry on with agents it interrupted (once each, if they were active in the last 6 hours). */
  resumeAfterRestart: boolean;
  /** Look for a newer Chief on GitHub once a day (the downloaded app only). */
  checkUpdates: boolean;
  /** A web browser Chief may give agents. fresh: a new, signed-out Chrome for each job, thrown away
   *  after it (`headed` shows its window instead of running it hidden). chrome: the user's own Chrome,
   *  signed in as them, through Microsoft's Playwright Extension in `profile` (a folder name like
   *  "Profile 12"); `connect` token: with the extension's token (kept in ~/.chief/browser.json, not
   *  here), ask: the user approves each connection in Chrome. */
  browser: { mode: 'off' | 'fresh' | 'chrome'; headed: boolean; profile: string; connect: 'ask' | 'token' };
  /** Quiet hours: notifications (except reminders, and approvals if allowed) wait and arrive as one summary. Times are HH:MM, local. */
  quietHours: { on: boolean; from: string; to: string; approvals: 'through' | 'hold' };
  /** When the user finished (or skipped) the setup screen; 0 shows it. Installs from before it existed count as done. */
  setupDoneAt: number;
}

/** One check-in: what Chief's review found, and whether it woke Chief to deal with it. */
export interface CheckinRun {
  at: number;
  /** "2026-11-19 08:00" for a scheduled one; none for "Check in now". */
  slot?: string;
  items: number;
  woke: boolean;
  summary?: string;
}

/** A subscription that said its usage limit is used up. */
export interface ProviderLimit {
  /** When it should work again. */
  until: number;
  since: number;
  /** What the provider said. */
  message: string;
  /** Claude's limit window: five_hour, seven_day… */
  kind?: string;
  /** False when the message gave no reset time and `until` is a guess. */
  known: boolean;
}

/** One of a subscription's usage windows, as the provider last reported it (shared/usage.ts). */
export interface UsageWindow {
  /** five_hour, seven_day, seven_day_opus… (Claude), or the window's length (Codex: 300 or 10080 minutes). */
  kind: string;
  /** Share of the window used, 0–100. Unknown when the provider only said it's fine. */
  usedPct?: number;
  resetsAt?: number;
  /** The provider itself warned that this window is nearly used up. */
  warning?: boolean;
}

/** What Chief last heard about a subscription's usage. */
export interface ProviderUsage {
  windows: UsageWindow[];
  /** When it was reported. */
  at: number;
}

export interface ProviderHealth {
  installed: boolean;
  loggedIn: boolean;
  version: string;
  detail: string;
  /** Local provider only: chat models the server offers, loaded ones first. */
  models?: string[];
  /** Local provider only: models loaded right now. */
  loaded?: string[];
  /** An ACP agent that needs signing in first (Settings › AI accounts has the button). */
  needsSignIn?: boolean;
  /** The CLI is too old for options Chief uses (and why): it counts as not ready. */
  outdated?: string;
  /** Codex and the hosted providers: the model list, with names and descriptions (and, for
   *  the hosted ones, prices in USD per token). */
  catalog?: { id: string; label: string; note?: string; price?: { in: number; out: number; cacheRead?: number; cacheWrite?: number } }[];
}

/** Something an agent wants to do that waits for the user's yes. */
export interface Approval {
  id: string;
  agentId: string;
  projectId?: string;
  tool: string;
  /** One plain line: "Run: git push origin main". */
  summary: string;
  /** Why it needs a yes: "Pushes code to a remote repository". */
  reason: string;
  input: unknown;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decidedBy?: 'user' | 'timeout' | 'stopped' | 'restart';
  /** The user chose "always allow this in this project". */
  always?: boolean;
  /** Approved with changes: the input that actually ran, and what changed ("to: a → b"). */
  editedInput?: unknown;
  editNote?: string;
  createdAt: number;
  decidedAt?: number;
  expiresAt: number;
}

/** A device on the user's tailnet, identified by Tailscale's stable node ID. */
export interface Device {
  id: string;
  name: string;
  os: string;
  /** Trusted: when it was allowed. Asking: when it first tried. */
  at: number;
  lastSeen?: number;
  /** Set once the device is paired with a code from the Mac: the hash of the key it keeps. */
  keyHash?: string;
}

/** Chief on this Mac's Tailscale address, for the phone. */
export interface RemoteInfo {
  installed: boolean;
  running: boolean;
  /** e.g. my-mac.tail1234.ts.net */
  host: string;
  /** HTTPS certificates are enabled for the tailnet. */
  https: boolean;
  /** `tailscale serve` is pointing that address at Chief. */
  serving: boolean;
  url: string;
  detail: string;
}

/** How Chief may use an n8n workflow: ask the user first (default), run on its own, or not at all. */
export type N8nMode = 'ask' | 'auto' | 'off';
export const N8N_EVENTS = ['agent.finished', 'agent.failed', 'approval.waiting', 'checkin', 'limit', 'reminder', 'bot.failed'] as const;
export type N8nEvent = (typeof N8N_EVENTS)[number];
/** Which n8n: the one on this Mac, or a hosted one (yourname.app.n8n.cloud). */
export type N8nSlot = 'local' | 'cloud';
export interface N8nWorkflow {
  id: string;
  /** "local:<id>" or "cloud:<id>": the two instances can reuse ids. */
  ref: string;
  instance: N8nSlot;
  name: string;
  description?: string;
  /** Published in n8n (only published workflows can run). */
  active: boolean;
  mode: N8nMode;
  builtByChief?: boolean;
}
/** n8n as Chief sees it. The access token and the events secret are never sent here. */
export interface N8nInstanceInfo {
  slot: N8nSlot;
  url: string;
  workflows: N8nWorkflow[];
  checkedAt?: number;
  error?: string;
  /** Chief's agents may build, change and fix workflows on this instance. */
  build: boolean;
  built?: { id: string; name: string; at: number }[];
}
export interface N8nInfo {
  /** At least one instance is connected. */
  configured: boolean;
  instances: N8nInstanceInfo[];
  /** Every connected instance's workflows. */
  workflows: N8nWorkflow[];
  events: { configured: boolean; host?: string; on: N8nEvent[]; failed?: number; lastError?: string };
  /** Building is on for at least one instance. */
  build: boolean;
  /** Recent failed runs of workflows Chief knows. */
  failures?: { instance: N8nSlot; ref: string; workflowId: string; name: string; executionId: string; at: number }[];
}
export interface N8nDelivery {
  id: string;
  event: N8nEvent;
  at: number;
  payload: unknown;
  attempts: number;
  nextAt?: number;
  status: 'pending' | 'sent' | 'failed';
  lastError?: string;
}

export interface AppState {
  projects: Project[];
  tasks: Task[];
  agents: Agent[];
  schedules: Schedule[];
  watches: Watch[];
  goals: Goal[];
  skills: SkillInfo[];
  skillReviews: SkillReview[];
  /** Pending approvals, and the most recent decided ones. */
  approvals: Approval[];
  settings: Settings;
  /** Bot inbox: whether a key is set (the key itself is never sent), and recent messages. */
  bot: { enabled: boolean; createdAt?: number; tail?: string };
  botMessages: BotMessage[];
  /** Notifications sent to the bot webhook (the last 50), with how each delivery went. */
  botNotices: BotNotice[];
  /** What waits for Chief's next turn (your messages, agent reports, scheduled runs). Saved, so a
   *  restart doesn't lose it; bot messages aren't kept (they're answered as failed on restart). */
  pmInbox: PMQueued[];
  /** Chief's conversations, by thread ("main" or a project id). The one it's in now keeps its
   *  session on the pm agent itself; the others keep it here. */
  pmThreads: Record<string, PMThread>;
  /** The conversation Chief's agent record holds the session for right now. */
  pmActiveThread: string;
  /** Actions with outside effects that were done (see LedgerEntry). */
  ledger: LedgerEntry[];
  /** Turns that cost money per use (hosted providers), kept after their agents are cleared. */
  spending: SpendEntry[];
  /** How each worker's job turned out, for the track record. Missing on a server older than 0.1.4. */
  outcomes: Outcome[];
  /** Files saved as uploads (from the app or a bot): the only files the upload cleanup deletes. */
  uploads: UploadRecord[];
  /** Uploads the cleanup deleted: old messages show them as "Removed". Missing on servers before 0.1.6. */
  removedUploads: string[];
  /** This version, and the newest release on GitHub when it was last checked. Missing before 0.1.8. */
  update: UpdateInfo;
  memoryProposals: MemoryProposal[];
  /** Notifications held during quiet hours, sent as one summary when they end. */
  quietHeld: { title: string; body: string; reason: string; at: number; url?: string }[];
  memoryReviews: MemoryReviewRun[];
  /** Recent check-ins, newest last. */
  checkins: CheckinRun[];
  /** When the next scheduled check-in is. */
  nextCheckin?: number;
  /** Playbooks in ~/.chief/playbooks (read from disk; not saved in state.json). */
  playbooks: PlaybookInfo[];
  /** Each project's notebook, read from its NOTEBOOK.md (not saved in state.json). */
  notebooks: Record<string, Notebook>;
  /** The webhook bots are told about finished work on. The key itself is never sent here. */
  botWebhook: { configured: boolean; host?: string; keyHeader?: string; hasKey?: boolean };
  n8n: N8nInfo;
  /** Chief's events waiting to go to n8n, and the most recent sent ones. */
  n8nOutbox: N8nDelivery[];
  /** Providers whose usage limit is used up right now. */
  limits: Partial<Record<RealProvider, ProviderLimit>>;
  /** How much of each subscription's usage windows is used, as Claude Code and Codex last reported it. */
  usage: Partial<Record<RealProvider, ProviderUsage>>;
  memory: string[];
  /** Web search for local agents: whether a Brave key is saved (never the key itself). */
  search: { braveKey: string | null };
  /** Each hosted provider: the end of its key and the key's credit, as the provider last reported it (USD). */
  openrouter: HostedKeyState | null;
  stav: HostedKeyState | null;
  health: Record<RealProvider, ProviderHealth>;
  remote: RemoteInfo;
  /** Devices on the user's tailnet that tried to open Chief but aren't allowed (yet). */
  deviceRequests: Device[];
  /** Pairing codes waiting to be typed on a device, by device id. Never saved. */
  pairCodes: Record<string, string>;
  /** This Mac's own Tailscale device id; it is always allowed. */
  thisDevice: string;
  /** Connectors that are switched on and were found connected in the user's Claude account. */
  /** Connectors switched on (read or edit) and reachable right now: their ids. */
  connectorsReady: string[];
  /** Every connector Chief found, for Settings. */
  connectorCatalog: ConnectorSummary[];
  /** The last look at Claude Code's claude.ai connectors: how many it listed, whether Chief will look
   *  again soon, and, when it listed none but the same account is signed in, when the list Chief kept
   *  was listed. */
  connectorLook?: { at: number; claudeAi: number; retrying: boolean; keptFrom?: number };
  /** Devices signed up for phone notifications. */
  pushDevices: { id: string; name: string; createdAt: number }[];
  mock: boolean;
}

/** What Chief knows about newer versions. */
export interface UpdateInfo {
  /** The version running now, e.g. "0.1.7". */
  current: string;
  /** The newest release on GitHub, when one is newer than `current`. */
  latest?: string;
  /** Its release page, with what's new. */
  url?: string;
  /** The installer itself (Chief-X.Y.Z.dmg), so Download starts it. Always a file on Chief's own releases. */
  download?: string;
  checkedAt?: number;
  /** Why the last check didn't work. */
  problem?: string;
  /** The version whose notice the user closed. */
  dismissed?: string;
}

/** A hosted provider's key, as the app sees it: the key's end and its credit (USD), never the key. */
export interface HostedKeyState {
  key: string;
  usage?: number;
  limit?: number | null;
  remaining?: number | null;
  free?: boolean;
  checkedAt?: number;
  error?: string;
  /** Charged in another currency: the amounts are converted, so approximate. */
  billedIn?: string;
}
