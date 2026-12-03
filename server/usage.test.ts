// Run with: npm test
// How full each subscription is, and moving new work off one that's nearly used up.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-usage-test-'));
let fails = 0;
const ok = (label: string, cond: boolean, got?: unknown) => {
  if (!cond) fails++;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : `  — got ${JSON.stringify(got)}`}`);
};

const { state } = await import('./store.ts');
const { claudeWindow, codexWindows, liveWindows, mergeUsage, openrouterWindow, overReserve, usageText, windowName, windowsFor } = await import('../shared/usage.ts');
const { codexUsage, findRollout, lastRateLimits } = await import('./codexUsage.ts');
const { applyUsageReserve, nearLimit, noteUsage } = await import('./usage.ts');
const { earlyMove, usedUp } = await import('./limits.ts');
const { parseClaude } = await import('./providers.ts');

const now = Date.now();
const inAnHour = Math.floor((now + 3_600_000) / 1000);

// Claude Code's rate_limit_event
let w = claudeWindow({ status: 'allowed_warning', utilization: 0.85, rateLimitType: 'five_hour', resetsAt: inAnHour });
ok('Claude warning: 0.85 is 85%', w?.usedPct === 85 && w.warning === true && w.kind === 'five_hour', w);
ok('Claude reset time in seconds becomes ms', w?.resetsAt === inAnHour * 1000, w);
w = claudeWindow({ status: 'allowed_warning', surpassedThreshold: 0.75, rateLimitType: 'seven_day' });
ok('Claude warning with only a threshold uses it', w?.usedPct === 75, w);
w = claudeWindow({ status: 'rejected', rateLimitType: 'five_hour' });
ok('Claude rejected is 100%', w?.usedPct === 100 && !!w.warning, w);
w = claudeWindow({ status: 'allowed', rateLimitType: 'five_hour' });
ok('Claude allowed with no figure: known fine, no warning', !!w && w.usedPct === undefined && !w.warning, w);
ok('Claude event naming no window is ignored', claudeWindow({ status: 'allowed' }) === null);
ok('Claude event with a strange status is ignored', claudeWindow({ status: 'odd', rateLimitType: 'five_hour' }) === null);

// The stream parser passes it on
const seen: any[] = [];
parseClaude({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.9, rateLimitType: 'seven_day' } }, (n) => seen.push(n), { todos: [] });
ok('parseClaude emits the usage reading', seen.length === 1 && seen[0].kind === 'quota' && seen[0].windows[0].usedPct === 90, seen);
seen.length = 0;
parseClaude({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: inAnHour } }, (n) => seen.push(n), { todos: [] });
ok('parseClaude still reports a used-up limit', seen[0]?.kind === 'limit' && seen[1]?.kind === 'quota', seen);

// Codex's rate_limits snapshot: percentages, never fractions
const snap = { limit_id: 'codex', primary: { used_percent: 0.5, window_minutes: 300, resets_at: inAnHour }, secondary: { used_percent: 41, window_minutes: 10080, resets_at: inAnHour + 86400 } };
const cw = codexWindows(snap);
ok('Codex 0.5 is half a percent, not 50%', cw[0]?.usedPct === 0.5 && cw[0].kind === '300m', cw);
ok('Codex weekly window', cw[1]?.usedPct === 41 && windowName(cw[1].kind) === 'weekly', cw);
ok('Codex 300 minutes reads as 5-hour', windowName('300m') === '5-hour');
ok('Codex per-model limits are left out', codexWindows({ ...snap, limit_id: 'codex_other' }).length === 0);
ok('Codex over 100% is shown as 100%', codexWindows({ primary: { used_percent: 130, window_minutes: 300 } })[0]?.usedPct === 100);

// Codex's session file
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-usage-test-codex-'));
const d = new Date(now);
const dir = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
fs.mkdirSync(dir, { recursive: true });
const thread = '5973b6c0-94b8-487b-a530-2aeb6098ae0e';
const file = path.join(dir, `rollout-2026-12-03T01-02-03-${thread}.jsonl`);
const line = (o: object) => JSON.stringify(o) + '\n';
fs.writeFileSync(
  file,
  '{"cut off line with "rate_limits" in it\n' +
    line({ type: 'event_msg', payload: { type: 'token_count', rate_limits: { ...snap, primary: { ...snap.primary, used_percent: 10 } } } }) +
    line({ type: 'event_msg', payload: { type: 'token_count', rate_limits: snap } }) +
    line({ type: 'event_msg', payload: { type: 'token_count', rate_limits: null } }) +
    line({ type: 'event_msg', payload: { type: 'agent_message', message: 'done' } }),
);
ok('finds the thread’s session file', findRollout(thread, home, now) === file, findRollout(thread, home, now));
ok('no file for another thread', findRollout('00000000-0000-0000-0000-000000000000', home, now) === null);
ok('a thread id with a path in it is refused', findRollout('../../etc', home, now) === null);
const last = lastRateLimits(file);
ok('reads the last reading, skipping empty ones', last[0]?.usedPct === 0.5 && last[1]?.usedPct === 41, last);
ok('codexUsage with no thread is empty', codexUsage(undefined, home, now).length === 0);
ok('codexUsage for a missing file is empty', codexUsage('11111111-2222-3333-4444-555555555555', home, now).length === 0);

// Keeping and trusting readings
let u = mergeUsage(undefined, [{ kind: 'five_hour', usedPct: 40, resetsAt: now + 3_600_000 }], now);
u = mergeUsage(u, [{ kind: 'seven_day', usedPct: 20, resetsAt: now + 86_400_000 }], now);
u = mergeUsage(u, [{ kind: 'five_hour', usedPct: 60, resetsAt: now + 3_600_000 }], now);
ok('a new reading replaces the same window and keeps the others', u.windows.length === 2 && u.windows.find((x) => x.kind === 'five_hour')?.usedPct === 60, u);
ok('a window past its reset is dropped', liveWindows({ windows: [{ kind: 'five_hour', usedPct: 95, resetsAt: now - 1000 }], at: now - 5000 }, now).length === 0);
ok('a reading with no reset time goes stale after an hour', liveWindows({ windows: [{ kind: 'five_hour', usedPct: 95 }], at: now - 2 * 3_600_000 }, now).length === 0);
ok('usage text, fullest first', usageText(u.windows) === '5-hour 60% · weekly 20%', usageText(u.windows));
ok('reserve 0 never counts as near', !overReserve([{ kind: 'five_hour', usedPct: 99 }], 0));
ok('a bare warning counts as near', !!overReserve([{ kind: 'five_hour', warning: true }], 90));
ok('OpenRouter credit limit as a percentage', openrouterWindow({ limit: 20, remaining: 5 })?.usedPct === 75);
ok('OpenRouter credit without a limit has no percentage', openrouterWindow({ limit: null, remaining: null }) === null);

// Moving new work early
const ready = { installed: true, loggedIn: true, version: '', detail: '' };
state.health = { claude: ready, codex: ready, local: ready, openrouter: ready } as any;
state.limits = {};
state.settings.paused = {};
state.settings.fallback = 'cloud';
state.settings.usageReserve = 90;
state.usage = {};
noteUsage('local', [{ kind: 'five_hour', usedPct: 99 }]);
ok('local models report no usage', !state.usage.local);
noteUsage('claude', [{ kind: 'five_hour', usedPct: 92, resetsAt: Date.now() + 3_600_000 }]);
const fresh = { role: 'worker', provider: 'claude' } as any;
const going = { role: 'worker', provider: 'claude', sessionId: 'abc' } as any;
const pm = { role: 'pm', provider: 'claude', sessionId: 'abc' } as any;
ok('Claude at 92% is near the limit', nearLimit('claude')?.usedPct === 92);
ok('a new worker moves to Codex', earlyMove(fresh) === 'codex', earlyMove(fresh));
ok('a worker already under way stays', earlyMove(going) === null);
ok('Chief’s next reply moves to Codex', earlyMove(pm, 'claude') === 'codex');
ok('the notice says why', usedUp('claude') === "Claude's 5-hour limit is 92% used", usedUp('claude'));
state.settings.fallback = 'off';
ok('fallback off: nothing moves early', earlyMove(fresh) === null);
state.settings.fallback = 'cloud';
noteUsage('codex', [{ kind: '10080m', usedPct: 95, resetsAt: Date.now() + 86_400_000 }]);
ok('both nearly full: stays on Claude', earlyMove(fresh) === null);
state.usage.codex = undefined;
state.settings.usageReserve = 0;
ok('reserve off: nothing moves early', earlyMove(fresh) === null);
state.settings.usageReserve = 95;
ok('92% is under a 95% reserve', earlyMove(fresh) === null);
state.settings.usageReserve = 90;
state.health = { ...state.health, codex: { ...ready, loggedIn: false } } as any;
ok('Codex signed out: stays on Claude', earlyMove(fresh) === null);
state.health = { ...state.health, codex: ready } as any;
ok('worker on Codex with Claude full stays on Codex', earlyMove({ role: 'worker', provider: 'codex' } as any) === null);
ok('windowsFor reads the app state', windowsFor(state, 'claude').length === 1);

// The setting
const s = { ...state.settings, usageReserve: 90 };
ok('setting 80 is kept', applyUsageReserve({ usageReserve: 80 }, s) && s.usageReserve === 80);
ok('setting 0 turns it off', applyUsageReserve({ usageReserve: 0 }, s) && s.usageReserve === 0);
for (const bad of [30, 100, 85.5, 'x', -1]) ok(`setting ${JSON.stringify(bad)} is refused`, !applyUsageReserve({ usageReserve: bad }, s) && s.usageReserve === 0);
ok('no setting given: unchanged', !applyUsageReserve({}, s) && s.usageReserve === 0);

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
