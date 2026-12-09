import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import express from 'express';
import type { AgentEvent, Device, RealProvider } from '../shared/types.ts';
import { ACP_MODEL_SETTING, ALL_PROVIDERS, HOSTED_MODEL_SETTING, cleanModelPrefs, resetOffDefaults, validModelId } from '../shared/models.ts';
import { isAcpId } from '../shared/acp.ts';
import { addEvent, bus, changed, flush, loadProblem, readEvents, state, HOME } from './store.ts';
import { keepLogTrimmed } from './serverLog.ts';
import { botRoutes, newKey, turnOff } from './bot.ts';
import { removeWebhook, saveWebhook, testWebhook } from './webhook.ts';
import { startBotNotify, testNotice } from './botNotify.ts';
import { deletePlaybook, markReviewed, playbookFile, writePlaybookFile } from './playbooks.ts';
import { nextCheckin, runCheckin, startCheckins } from './checkins.ts';
import { proxyRpc } from './n8nproxy.ts';
import { cleanProfile, mountBrowser } from './browser.ts';
import { forgetJobs, mountJobLog } from './jobLog.ts';
import { mountTold } from './pmTold.ts';
import { emit as emitN8n, setBuild, refreshN8n, removeEvents, removeN8n, saveEvents, saveN8n, setChiefUrl, setMode, startN8n, testEvents } from './n8n.ts';
import { setMacAppCheck } from './notify.ts';
import { stopLocal } from './lmstudio.ts';
import {
  backfillThreads,
  connectTools,
  deleteAgent,
  forgetThread,
  inBotTurn,
  resumeInterrupted,
  resumePM,
  messageAgent,
  pm,
  redoAgent,
  resetPM,
  retryLimited,
  stopAgent,
  undoAgent,
  userMessage,
} from './agents.ts';
import { fileDiff } from './checkpoints.ts';
import { startUploadCleanup } from './uploads.ts';
import { checkForUpdate, dismissUpdate, startUpdateChecks } from './updates.ts';
import { rateAgent, resetOutcomes } from './outcomes.ts';
import { seedDemo } from './demoSeed.ts';
import { filesRouter } from './files.ts';
import { runRouter, stopAllProjects } from './runProject.ts';
import { acpRouter } from './acp.ts';
import { callTool, contextSize, mcpHandler, toolsVersion, warnIfLarge, workerMcpHandler } from './tools.ts';
import { isAction, newlyReady, openInTerminal, shownActions } from './setup.ts';
import { checkHealth, childEnv, killAll, killAllNow, testModel } from './providers.ts';
import { applyUsageReserve } from './usage.ts';
import { forgetOldPlanKey, hosted, publishHosted } from './hosted.ts';
import { HOSTED, HOSTED_IDS, isHostedId } from '../shared/hosted.ts';
import { publishSearch, saveBraveKey, searchWeb } from './search.ts';
import { startBackups } from './backup.ts';
import { decideProposal, runMemoryReview, startMemoryReview } from './memoryReview.ts';
import { confirmOnMac } from './confirm.ts';
import { addNote, raiseFlag, refreshNotebooks, resolveFlag, reviseNote, setNotes, startNotebooks, userResolution } from './notebook.ts';
import { probeClaude, probeCodex } from './connectors.ts';
import { addCustomServer, connectorRpc, hubStatus, pmAccess, refreshCatalog, removeCustomServer, republish, setPref, toolsOf } from './connectorHub.ts';
import { setAppServerEnv } from './appServer.ts';
import { fire, startScheduler, updateSchedule } from './schedules.ts';
import { startWatches } from './watches.ts';
import { startGoals } from './goals.ts';
import { startGoalPlans } from './goalPlans.ts';
import { forgetProject as forgetSkillProject } from './skills.ts';
import { goalRouter, skillRouter, watchRouter } from './listRoutes.ts';
import { uninstallRouter } from './uninstall.ts';
import { resetRouter } from './reset.ts';
import { fromOwner, isOwner, refreshTailnet, selfId, setServing, tailnet, whois, type Who } from './tailnet.ts';
import { notify } from './notify.ts';
import { addDevice, publicKey, pushTest, removeDevice, startPush } from './push.ts';
import { cancelPairing, deviceCookie, keyGate, newKey as newUiKey, pair, pairCodes, readKeyFromInput, setUiKey, startPairing, uiKey, under } from './uiKey.ts';
import { mountCodexGate } from './codexGate.ts';
import { agentForToken, decide, gateRpc, hookDecision, onApprovalAsked, prepareEdit, setBase } from './approvals.ts';

const PORT = Number(process.env.PORT) || 4477;
const HOST = '127.0.0.1';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prod = process.env.NODE_ENV === 'production';

// The MCP endpoint can start agents on this machine, so it lives at an unguessable path that
// only the PM process is told about.
const mcpToken = randomBytes(18).toString('hex');
const webToken = randomBytes(18).toString('hex');
connectTools(`http://${HOST}:${PORT}/mcp/${mcpToken}`, callTool, `http://${HOST}:${PORT}/mcp/${webToken}`, toolsVersion);
seedDemo();
pm();
startScheduler();
startWatches();
startGoals();
startGoalPlans();
startCheckins();
startN8n();
startNotebooks();
startBackups();
startUploadCleanup();
startUpdateChecks();
startMemoryReview();
// Chief's per-turn context: logged if it grows unusually large.
setInterval(warnIfLarge, 10 * 60_000).unref();
setChiefUrl(`http://${HOST}:${PORT}`);
onApprovalAsked((a, agent) => {
  const project = state.projects.find((p) => p.id === agent.projectId);
  emitN8n('approval.waiting', {
    title: 'Chief needs your OK',
    text: `${a.summary} (${agent.role === 'pm' ? 'Chief' : agent.name}${project ? `, ${project.name}` : ''}). ${a.reason}.`,
    path: '/?approvals',
    approval: { id: a.id, summary: a.summary },
    agent: agent.role === 'worker' ? { id: agent.id, name: agent.name, status: agent.status, provider: agent.provider, project: project?.name } : undefined,
  });
});
state.nextCheckin = nextCheckin();
// Keep "next check-in" current as days roll over.
setInterval(() => {
  const n = nextCheckin();
  if (n !== state.nextCheckin) {
    state.nextCheckin = n;
    changed();
  }
}, 60_000).unref();
setBase(`http://${HOST}:${PORT}`);
startPush();
startBotNotify();
state.remote = tailnet;

async function refreshHealth(refreshModels = false) {
  // A hosted provider's model list is only loaded for someone using it (daily, or when asked to refresh).
  const ready = HOSTED_IDS.filter((id) => hosted[id].has());
  await Promise.all(ready.flatMap((id) => [hosted[id].refreshModels(refreshModels), hosted[id].refreshCredit(refreshModels)]));
  const before = state.health;
  const lists = Object.fromEntries(HOSTED_IDS.map((id) => [id, { hasKey: hosted[id].has(), models: hosted[id].models() }]));
  state.health = await checkHealth(state.settings.localBaseUrl, refreshModels, lists);
  // Just signed in to Claude or Codex (e.g. during setup): find that account's connectors now.
  if (before && newlyReady(before, state.health)) void refreshConnectors();
  // Remember what's loaded, so Chief reloads the same model if LM Studio is restarted.
  const loaded = state.health.local.loaded?.[0];
  if (loaded) state.settings.lastLocalModel = loaded;
  changed();
}
refreshHealth();
setInterval(refreshHealth, 120_000).unref();
publishSearch();
forgetOldPlanKey();
publishHosted();

// What the user's Claude account and Codex would load into an agent, so Chief can switch it off.
let looking: Promise<void> | null = null;
function refreshConnectors(): Promise<void> {
  if (state.mock) return Promise.resolve();
  // One look at a time: asking while one runs (signing in and opening setup's step together) joins it.
  // Claude Code's claude.ai connectors (probeClaude feeds the catalog), Codex's own servers to
  // switch off, and the ChatGPT apps and custom servers Chief can call itself.
  looking ??= Promise.all([probeClaude(childEnv, HOME), probeCodex(), refreshCatalog()])
    .then(() => changed())
    .finally(() => (looking = null));
  return looking;
}
setAppServerEnv(childEnv);
refreshConnectors();
setInterval(refreshConnectors, 30 * 60_000).unref();

async function refreshRemote() {
  await refreshTailnet(PORT);
  state.thisDevice = selfId;
  changed();
}
refreshRemote();
setInterval(refreshRemote, 60_000).unref();

const app = express();
// Routes match only as written ("/API/…" isn't "/api/…"), and the path checks below ignore case
// anyway (uiKey.ts `under`), so a capitalised path can't get past the key.
app.set('case sensitive routing', true);
const server = http.createServer(app);
app.use(express.json({ limit: '4mb' }));

// Chief drives agents with access to your files. Refuse anything that is not this page talking
// to its own server: other websites open in the browser must not be able to reach the API.
// From other devices, only requests that came through `tailscale serve` from this Mac's own
// Tailscale account are let in.
const LOCAL_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
const PROXY_HEADERS = ['tailscale-user-login', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'];
// Being on the owner's account isn't enough either: other machines can share that account (a
// server, a bot). Only this Mac and devices the user allowed get in; others are listed in
// Settings as asking for access.
async function deviceAllowed(req: express.Request): Promise<{ ok: boolean; who?: Who }> {
  const ip = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')[0]
    .trim();
  const who = ip ? await whois(ip) : null;
  if (!who || !isOwner(who.login) || !fromOwner(req.headers)) return { ok: false };
  const trusted = state.settings.trustedDevices.find((d) => d.id === who.id);
  if (who.id === selfId || trusted) {
    if (trusted && (!trusted.lastSeen || Date.now() - trusted.lastSeen > 60_000)) {
      trusted.lastSeen = Date.now();
      changed();
    }
    return { ok: true, who };
  }
  const known = state.deviceRequests.find((d) => d.id === who.id);
  if (known) known.lastSeen = Date.now();
  else {
    state.deviceRequests.push({ id: who.id, name: who.name, os: who.os, at: Date.now(), lastSeen: Date.now() });
    notify({ title: 'Chief: a device wants access', body: `${who.name} (${who.os || 'unknown'}) tried to open Chief. Allow it in Settings › Phone if it's yours.`, reason: 'reminder' });
  }
  changed();
  return { ok: false, who };
}

const BLOCKED_PAGE = (name: string) =>
  `<!doctype html><meta name="viewport" content="width=device-width"><title>Chief</title><body style="font:16px -apple-system,sans-serif;max-width:30em;margin:15vh auto;padding:0 20px;color:#333"><h2>This device isn't allowed yet</h2><p>Chief only opens on devices you've allowed. To allow <b>${name.replace(/[<>&"]/g, '')}</b>, open Chief on your Mac and go to <b>Settings › Phone › Devices</b>.</p></body>`;

// Bots come in with their own key and reach only the bot inbox (bot.ts); the rules below don't
// apply to them, and their key opens nothing else.
app.use('/api/bot', botRoutes);

app.use(async (req, res, next) => {
  const host = (req.headers.host ?? '').toLowerCase();
  const proxied = PROXY_HEADERS.some((h) => req.headers[h] != null);
  let remote = false;
  let device: Device | undefined;
  if (proxied) {
    const d = await deviceAllowed(req).catch(() => ({ ok: false as const, who: undefined }));
    if (!d.ok) {
      if (d.who && req.method === 'GET' && !under(req, '/api/') && req.accepts('html')) return void res.status(403).type('html').send(BLOCKED_PAGE(d.who.name));
      return void res.status(403).end();
    }
    remote = true;
    device = state.settings.trustedDevices.find((x) => x.id === d.who?.id);
    res.locals.device = device;
  } else if (!LOCAL_HOST.test(host)) return void res.status(403).end();
  if (remote && (under(req, '/mcp/') || under(req, '/hook/'))) return void res.status(403).end();
  res.locals.remote = remote;
  const origin = req.headers.origin;
  if (origin) {
    let o = '';
    try {
      o = new URL(origin).host.toLowerCase();
    } catch {
      return void res.status(403).end();
    }
    if (o !== host && !(remote && o === tailnet.host.toLowerCase())) return void res.status(403).end();
  }
  // Being on this Mac isn't enough (an agent's script is too): the API needs this launch's key,
  // or on a device, the key it got when it was paired (uiKey.ts).
  if (keyGate(req, res, remote, device)) return;
  // A page on another site can post forms and plain text here, but not JSON and not a custom
  // header (both need a preflight, which this server never answers). Changes must carry one.
  const forgeable = !req.is('application/json') && req.headers['x-chief-upload'] !== '1';
  if (req.method !== 'GET' && req.method !== 'HEAD' && under(req, '/api/') && forgeable) return void res.status(415).end();
  next();
});

app.all(`/mcp/${mcpToken}`, mcpHandler);
app.all(`/mcp/${webToken}`, workerMcpHandler);

// Approvals: the worker's PreToolUse hook, and its permission prompt tool. The token says which agent.
app.post('/hook/:token', (req, res) => {
  const agent = agentForToken(req.params.token);
  if (!agent) return void res.status(404).json({});
  res.json(hookDecision(agent, req.body));
});
app.all('/mcp/gate/:token', async (req, res) => {
  const agent = agentForToken(req.params.token);
  if (!agent) return void res.status(404).end();
  if (req.method !== 'POST') return void res.status(405).set('Allow', 'POST').end();
  const out = await gateRpc(agent, req.body ?? {});
  return void (out ? res.json(out) : res.status(202).end());
});

// Connectors Chief calls itself, for any agent: only what it was granted (Chief itself: reading).
app.all('/mcp/connectors/:token', async (req, res) => {
  const agent = agentForToken(req.params.token);
  if (!agent) return void res.status(404).end();
  if (req.method !== 'POST') return void res.status(405).set('Allow', 'POST').end();
  const access = agent.role === 'pm' ? (inBotTurn() ? [] : pmAccess()) : agent.access;
  const out = await connectorRpc(agent, access, req.body ?? {});
  return void (out ? res.json(out) : res.status(202).end());
});

mountBrowser(app);
mountJobLog(app);
mountTold(app);
mountCodexGate(app);
app.all('/mcp/n8n/:token', async (req, res) => {
  const agent = agentForToken(req.params.token);
  if (!agent || !agent.n8n) return void res.status(404).end();
  if (req.method !== 'POST') return void res.status(405).set('Allow', 'POST').end();
  const out = await proxyRpc(agent, req.body ?? {});
  return void (out ? res.json(out) : res.status(202).end());
});

const wrap = (fn: (req: express.Request, res: express.Response) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    res.json((await fn(req, res)) ?? { ok: true });
  } catch (e: any) {
    res.status(400).json({ error: e?.message ?? String(e) });
  }
};

app.get('/api/state', (_req, res) => void res.json(state));
// Whether Chief is busy, with no details: open without a key, for scripts that restart it.
app.get('/api/idle', (_req, res) => {
  const n = (s: string) => state.agents.filter((a) => a.status === s).length;
  res.json({ running: n('running'), queued: n('queued'), approvals: state.approvals.filter((a) => a.status === 'pending').length });
});
// A device types the code shown on the Mac and gets its own key, kept as a cookie.
app.post(
  '/api/pair',
  wrap((req, res) => {
    const device = res.locals.device as Device | undefined;
    if (!res.locals.remote) throw new Error('This Mac doesn’t need pairing: open Chief from the Mac app.');
    if (!device) throw new Error('Allow this device on your Mac first, in Settings › Phone › Devices.');
    const key = pair(device, String(req.body?.code ?? ''));
    res.setHeader('Set-Cookie', deviceCookie(key));
    state.pairCodes = pairCodes();
    changed();
  }),
);

/** Mac app windows listening right now (that show notifications themselves). */
let macClients = 0;
/** Once the Mac app shows notifications (or started this server), the old osascript banners are
 *  never used: they open Script Editor when clicked. Notices from moments the app is
 *  reconnecting (a restart) are held and handed to it when it's back. */
let macAppSeen = process.env.CHIEF_MAC_APP === '1';
setMacAppCheck(() => macAppSeen);
const heldForApp: { at: number; n: any }[] = [];
bus.on('notify', (n: any) => {
  if (!macAppSeen || macClients > 0) return;
  heldForApp.push({ at: Date.now(), n });
  if (heldForApp.length > 20) heldForApp.shift();
});

app.get('/api/agents/:id/events', (req, res) => void res.json(readEvents(req.params.id)));

app.get('/api/stream', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  // The Mac app (its menu bar and notifications) only needs a short summary and the notices.
  if (req.query.client === 'mac') {
    // Only an app that shows notifications itself silences the osascript banners.
    const notifies = req.query.notify === '1';
    if (notifies) {
      macClients++;
      macAppSeen = true;
    } else if (macClients === 0) {
      // The app isn't allowed to show notifications: the old banners are better than none.
      macAppSeen = false;
      heldForApp.length = 0;
    }
    const summary = () => ({
      working: state.agents.filter((a) => a.role === 'worker' && a.status === 'running').length,
      chiefBusy: state.agents.some((a) => a.role === 'pm' && a.status === 'running'),
      approvals: state.approvals.filter((a) => a.status === 'pending').map((a) => ({ id: a.id, summary: a.summary, agent: state.agents.find((x) => x.id === a.agentId)?.name ?? '' })),
    });
    let last = '';
    const push = () => {
      const s = JSON.stringify(summary());
      if (s !== last) res.write(`event: summary\ndata: ${(last = s)}\n\n`);
    };
    push();
    let t: NodeJS.Timeout | null = null;
    const onState = () => void (t ??= setTimeout(() => ((t = null), push()), 300));
    const onNotify = (n: unknown) => send('notify', n);
    const onRemoved = (r: unknown) => send('removed', r); // Chief was removed: the app does its part, then quits
    if (notifies) {
      // Hand over what came up while the app was away (the last 10 minutes), minus answered approvals.
      for (const h of heldForApp.splice(0)) {
        if (Date.now() - h.at > 10 * 60_000) continue;
        if (h.n.approvalId && !state.approvals.some((a) => a.id === h.n.approvalId && a.status === 'pending')) continue;
        send('notify', h.n);
      }
    }
    bus.on('state', onState).on('notify', onNotify).on('removed', onRemoved);
    const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => {
      if (notifies) macClients--;
      clearInterval(beat);
      if (t) clearTimeout(t);
      bus.off('state', onState).off('notify', onNotify).off('removed', onRemoved);
    });
    return;
  }
  send('state', state);

  let pending: NodeJS.Timeout | null = null;
  const onState = () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      send('state', state);
    }, 80);
  };
  const onEvent = (ev: AgentEvent) => send('event', ev);
  const onDelta = (d: unknown) => send('delta', d);
  const onReset = (id: string) => send('reset', { agentId: id });
  bus.on('state', onState).on('event', onEvent).on('delta', onDelta).on('reset', onReset);
  const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(beat);
    if (pending) clearTimeout(pending);
    bus.off('state', onState).off('event', onEvent).off('delta', onDelta).off('reset', onReset);
  });
});

const text = (req: express.Request) => {
  const t = String(req.body?.text ?? '').trim();
  if (!t) throw new Error('Empty message');
  return t;
};

app.use('/api', filesRouter);
app.use('/api', runRouter);
app.use(
  '/api',
  acpRouter(() => refreshHealth(true)),
);
app.use('/api', watchRouter);
app.use('/api', goalRouter);
app.use('/api', uninstallRouter);
app.use('/api', resetRouter);
app.use('/api', skillRouter);

app.post(
  '/api/chat',
  wrap((req) => userMessage(String(req.body?.text ?? ''), req.body?.playbook ? String(req.body.playbook) : undefined, req.body?.thread ? String(req.body.thread) : undefined, req.body?.files)),
);
app.post(
  '/api/pm/stop',
  wrap(() => stopAgent('pm')),
);
app.post(
  '/api/pm/reset',
  wrap((req) => resetPM(req.body?.thread ? String(req.body.thread) : 'main')),
);
app.post(
  '/api/agents/:id/message',
  wrap((req) => ({ result: messageAgent(req.params.id, text(req), 'user') })),
);
// Errands: agents with no project. Remove the finished ones and their transcripts; their files stay.
app.post(
  '/api/agents/clear-errands',
  wrap(() => {
    const done = state.agents.filter((a) => a.role === 'worker' && !a.projectId && ['done', 'failed', 'stopped'].includes(a.status));
    // Never one with a step still waiting for an answer.
    const waiting = new Set(state.approvals.filter((x) => x.status === 'pending').map((x) => x.agentId));
    let cleared = 0;
    for (const a of done) {
      if (waiting.has(a.id)) continue;
      deleteAgent(a.id);
      cleared++;
    }
    return { cleared };
  }),
);
app.post(
  '/api/agents/:id/stop',
  wrap((req) => stopAgent(req.params.id)),
);
app.delete(
  '/api/agents/:id',
  wrap((req) => deleteAgent(req.params.id)),
);
// The track record: the user's verdict on a worker's result (null clears it), and starting over.
app.post(
  '/api/agents/:id/verdict',
  wrap((req) => {
    const v = req.body?.verdict;
    if (v !== 'good' && v !== 'bad' && v !== null) throw new Error('verdict is "good", "bad" or null');
    return { result: rateAgent(req.params.id, v, 'user', typeof req.body?.reason === 'string' ? req.body.reason : undefined) };
  }),
);
app.post(
  '/api/outcomes/reset',
  wrap(() => resetOutcomes()),
);
app.post(
  '/api/updates/check',
  wrap(async () => {
    await checkForUpdate();
    return state.update;
  }),
);
app.post(
  '/api/updates/dismiss',
  wrap((req) => dismissUpdate(req.body?.version)),
);
app.post(
  '/api/agents/:id/undo',
  wrap((req) => undoAgent(req.params.id)),
);
app.post(
  '/api/agents/:id/redo',
  wrap((req) => redoAgent(req.params.id)),
);
app.get(
  '/api/agents/:id/diff',
  wrap(async (req) => {
    const a = state.agents.find((a) => a.id === req.params.id);
    const ed = a?.edits;
    const file = String(req.query.file ?? '');
    if (!a || !ed?.before || !ed.files.some((f) => f.path === file)) throw new Error('No such change');
    return { diff: await fileDiff(a.cwd, ed.before, ed.after, file) };
  }),
);

app.post(
  '/api/tasks/:id',
  wrap((req) => {
    const t = state.tasks.find((t) => t.id === req.params.id);
    if (!t) throw new Error('No such task');
    if (['todo', 'in_progress', 'blocked', 'done'].includes(req.body?.status)) t.status = req.body.status;
    t.updatedAt = Date.now();
    changed();
  }),
);

app.post(
  '/api/projects/:id',
  wrap((req) => {
    const p = state.projects.find((p) => p.id === req.params.id);
    if (!p) throw new Error('No such project');
    if (['active', 'paused', 'done'].includes(req.body?.status)) p.status = req.body.status;
    p.updatedAt = Date.now();
    changed();
  }),
);

app.post(
  '/api/schedules/:id',
  wrap((req) => {
    const s = state.schedules.find((s) => s.id === req.params.id);
    if (!s) throw new Error('No such schedule');
    const b = req.body ?? {};
    if (b.action === 'run') fire(s, Date.now(), true);
    else if (b.action === 'pause' || b.action === 'resume') updateSchedule(s, { status: b.action === 'pause' ? 'paused' : 'active' });
    else throw new Error('action must be run, pause or resume');
  }),
);

app.delete(
  '/api/schedules/:id',
  wrap((req) => {
    state.schedules = state.schedules.filter((s) => s.id !== req.params.id);
    changed();
  }),
);

// Removes the project from Chief. Its workspace directory on disk is left alone.
app.delete(
  '/api/projects/:id',
  wrap((req) => {
    const id = req.params.id;
    // Its conversation with Chief goes too (while the project still exists).
    forgetThread(id);
    for (const a of state.agents.filter((a) => a.projectId === id)) deleteAgent(a.id);
    forgetJobs({ projectId: id });
    state.tasks = state.tasks.filter((t) => t.projectId !== id);
    state.schedules = state.schedules.filter((s) => s.projectId !== id);
    state.watches = state.watches.filter((w) => w.projectId !== id);
    state.goals = state.goals.filter((g) => g.projectId !== id);
    forgetSkillProject(id);
    state.projects = state.projects.filter((p) => p.id !== id);
    refreshNotebooks();
    changed();
  }),
);

app.post(
  '/api/settings',
  wrap(async (req) => {
    const b = req.body ?? {};
    const s = state.settings;
    // Turning safety off waits for a yes on the Mac's screen, which programs on the Mac (agents among
    // them) can't give: they can call this API like the app does.
    const weakens = [
      b.approvals === 'off' && s.approvals !== 'off' && 'turn off approvals (agents would no longer ask before risky steps)',
      b.autonomy === 'full' && s.autonomy !== 'full' && 'set agents to Unrestricted (no permission checks or sandbox)',
      b.browser?.mode === 'fresh' && s.browser.mode === 'off' && 'let agents use a web browser',
      b.browser?.mode === 'chrome' && s.browser.mode !== 'chrome' && 'let agents use your own Chrome, signed in as you',
    ].filter(Boolean) as string[];
    if (weakens.length && !(await confirmOnMac(`Allow Chief to ${weakens.join(' and ')}?\n\nOnly do this if you just changed it yourself.`, 'Allow'))) {
      throw new Error(`Not saved: ${weakens.length > 1 ? 'these need' : 'this needs'} a yes on the Mac’s screen. Chief asks there because programs on the Mac can call its settings too.`);
    }
    const provider = (v: unknown) => (v === 'claude' || v === 'codex' || v === 'local' || isHostedId(v) ? v : undefined);
    if (!state.mock) {
      s.pmProvider = provider(b.pmProvider) ?? s.pmProvider;
      // ACP agents run agents only: Chief itself needs its tools, which they aren't given.
      s.defaultWorkerProvider = (isAcpId(b.defaultWorkerProvider) ? b.defaultWorkerProvider : provider(b.defaultWorkerProvider)) ?? s.defaultWorkerProvider;
    }
    for (const k of ['pmModel', 'claudeWorkerModel', 'codexWorkerModel', 'localModel', ...Object.values(HOSTED_MODEL_SETTING), ...Object.values(ACP_MODEL_SETTING)] as const)
      if (typeof b[k] === 'string') {
        const v = b[k].trim();
        if (v && !validModelId(v)) throw new Error(`"${v}" isn’t a valid model name.`);
        s[k] = v;
      }
    if (b.models && typeof b.models === 'object') s.models = cleanModelPrefs(b.models, s.models);
    if (['duckduckgo', 'brave', 'off'].includes(b.localSearch)) s.localSearch = b.localSearch;
    if (typeof b.resumeAfterRestart === 'boolean') s.resumeAfterRestart = b.resumeAfterRestart;
    if (typeof b.checkUpdates === 'boolean') s.checkUpdates = b.checkUpdates;
    if (b.browser && typeof b.browser === 'object') {
      if (['off', 'fresh', 'chrome'].includes(b.browser.mode)) s.browser.mode = b.browser.mode;
      if (typeof b.browser.headed === 'boolean') s.browser.headed = b.browser.headed;
      if (b.browser.connect === 'ask' || b.browser.connect === 'token') s.browser.connect = b.browser.connect;
      if (typeof b.browser.profile === 'string') s.browser.profile = cleanProfile(b.browser.profile);
    }
    if (b.quietHours && typeof b.quietHours === 'object') {
      const q = b.quietHours;
      const hhmm = (v: unknown, what: string) => {
        if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new Error(`The quiet hours ${what} time should look like 22:00.`);
        return v;
      };
      if (typeof q.on === 'boolean') s.quietHours.on = q.on;
      if (q.from !== undefined) s.quietHours.from = hhmm(q.from, 'start');
      if (q.to !== undefined) s.quietHours.to = hhmm(q.to, 'end');
      if (q.approvals === 'through' || q.approvals === 'hold') s.quietHours.approvals = q.approvals;
    }
    if (b.memoryReview && typeof b.memoryReview === 'object') {
      const r = b.memoryReview;
      if (typeof r.on === 'boolean') s.memoryReview.on = r.on;
      if (r.at !== undefined) {
        if (typeof r.at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.at)) throw new Error('The memory review time should look like 06:30.');
        s.memoryReview.at = r.at;
      }
    }
    if (b.pastJobs && typeof b.pastJobs === 'object') {
      if (typeof b.pastJobs.on === 'boolean') s.pastJobs.on = b.pastJobs.on;
      if (Number.isFinite(b.pastJobs.keep)) s.pastJobs.keep = Math.max(50, Math.min(10_000, Math.round(b.pastJobs.keep)));
    }
    if (b.agentLimits && typeof b.agentLimits === 'object') {
      const n = (v: unknown, max: number) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.min(max, Number(v)) : undefined);
      const L = b.agentLimits;
      s.agentLimits = {
        minutes: Math.round(n(L.minutes, 24 * 60) ?? s.agentLimits.minutes),
        toolCalls: Math.round(n(L.toolCalls, 5000) ?? s.agentLimits.toolCalls),
        costUsd: Math.round((n(L.costUsd, 1000) ?? s.agentLimits.costUsd) * 100) / 100,
      };
    }
    resetOffDefaults(s, state.health);
    if (typeof b.localBaseUrl === 'string') {
      const url = b.localBaseUrl.trim().replace(/\/+$/, '') || 'http://localhost:1234';
      if (!/^https?:\/\/[^\s/]+(\/.*)?$/.test(url)) throw new Error('The local server address must start with http:// or https://');
      if (url !== s.localBaseUrl) {
        s.localBaseUrl = url;
        refreshHealth();
      }
    }
    if (['edits', 'auto', 'full'].includes(b.autonomy)) s.autonomy = b.autonomy;
    if (['all', 'scheduled', 'off'].includes(b.notifications)) s.notifications = b.notifications;
    if (['all', 'scheduled', 'off'].includes(b.phoneNotifications)) s.phoneNotifications = b.phoneNotifications;
    if (['all', 'scheduled', 'off'].includes(b.botNotifications)) s.botNotifications = b.botNotifications;
    if (b.approvals === 'risky' || b.approvals === 'off') s.approvals = b.approvals;
    if (Number.isFinite(b.uploadLimitMb)) s.uploadLimitMb = Math.max(1, Math.min(500, Math.round(b.uploadLimitMb)));
    if (Number.isFinite(b.uploadsKeepDays)) s.uploadsKeepDays = Math.max(0, Math.min(3650, Math.round(b.uploadsKeepDays)));
    if (Number.isFinite(b.approvalTimeoutMin)) s.approvalTimeoutMin = Math.max(5, Math.min(240, Math.round(b.approvalTimeoutMin)));
    if (b.connectors && typeof b.connectors === 'object') {
      for (const k of ['email', 'calendar', 'airtable'] as const) if (typeof b.connectors[k] === 'boolean') s.connectors[k] = b.connectors[k];
      republish();
    }
    if (Number.isFinite(b.maxConcurrentAgents)) s.maxConcurrentAgents = Math.max(1, Math.min(12, Math.round(b.maxConcurrentAgents)));
    if (b.checkins && typeof b.checkins === 'object') {
      const c = b.checkins;
      const time = (v: unknown) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : undefined);
      if (['off', 'morning', 'twice'].includes(c.mode)) s.checkins.mode = c.mode;
      if (c.morning !== undefined)
        s.checkins.morning =
          time(c.morning) ??
          (() => {
            throw new Error('The morning check-in time should look like 08:00.');
          })();
      if (c.evening !== undefined)
        s.checkins.evening =
          time(c.evening) ??
          (() => {
            throw new Error('The evening check-in time should look like 18:00.');
          })();
      if (typeof c.allClear === 'boolean') s.checkins.allClear = c.allClear;
      state.nextCheckin = nextCheckin();
    }
    if (b.paused && typeof b.paused === 'object') {
      for (const k of ALL_PROVIDERS) if (typeof b.paused[k] === 'boolean') s.paused[k] = b.paused[k];
      if (!ALL_PROVIDERS.some((k) => s.paused[k])) s.paused = {};
      // Work held for a provider that's back can go; work for one just paused moves on its next start.
      setImmediate(() => retryLimited());
    }
    applyUsageReserve(b, s);
    if (['cloud', 'any', 'off'].includes(b.fallback) && b.fallback !== s.fallback) {
      s.fallback = b.fallback;
      // Held work may be able to move now.
      setImmediate(() => retryLimited());
    }
    changed();
  }),
);

// Stop the local model: pause it, stop local agents, unload it and stop LM Studio's server.
app.post(
  '/api/local/stop',
  wrap(async () => {
    const pmOnLocal = state.agents.some((a) => a.role === 'pm' && a.status === 'running' && a.provider === 'local');
    if (pmOnLocal) throw new Error('Chief is answering on the local model right now. Try again when it has finished.');
    state.settings.paused.local = true;
    const stopped = state.agents.filter((a) => a.role === 'worker' && a.provider === 'local' && (a.status === 'running' || a.status === 'queued'));
    for (const a of stopped) stopAgent(a.id);
    changed();
    await stopLocal(state.settings.localBaseUrl);
    await refreshHealth();
    return { stoppedAgents: stopped.length };
  }),
);

// Bot inbox key: shown once when made; only its hash is kept.
// Check in now: the same review as the scheduled check-ins.
app.post(
  '/api/checkin',
  wrap(() => runCheckin('now')),
);

// Playbooks: the file as it is, for reading and editing in the app.
app.get(
  '/api/playbooks/:slug',
  wrap((req) => ({ text: playbookFile(req.params.slug) })),
);
app.post(
  '/api/playbooks/:slug',
  wrap((req) => writePlaybookFile(req.params.slug, String(req.body?.text ?? ''))),
);
app.delete(
  '/api/playbooks/:slug',
  wrap((req) => deletePlaybook(req.params.slug)),
);
// A project's notebook, changed from the project view. Changes made here are the user's own.
app.post(
  '/api/notebook/:projectId',
  wrap((req) => {
    const pid = req.params.projectId;
    const b = req.body ?? {};
    const kind = ['decision', 'fact', 'shipped'].includes(b.kind) ? b.kind : null;
    switch (b.action) {
      case 'add':
        if (b.kind === 'flag') return { id: raiseFlag(pid, String(b.text ?? ''), b.waiting_on, b.task_id || undefined, 'user') };
        if (!kind) throw new Error('kind must be decision, fact, shipped or flag.');
        return { id: addNote(pid, kind, String(b.text ?? ''), b.why ? String(b.why) : undefined, 'user') };
      case 'edit':
        return { id: reviseNote(pid, String(b.id), { text: b.text != null ? String(b.text) : undefined, why: b.why != null ? String(b.why) : undefined }, 'user') };
      case 'remove':
        return { id: reviseNote(pid, String(b.id), { remove: true }, 'user') };
      case 'resolve':
        return resolveFlag(pid, String(b.id), userResolution(b.outcome, b.resolution), 'user');
      case 'notes':
        return setNotes(pid, String(b.text ?? ''));
      default:
        throw new Error('Unknown notebook action.');
    }
  }),
);
// The user looked a playbook over and it's fine: no review flag until something new happens.
app.post(
  '/api/playbooks/:slug/reviewed',
  wrap((req) => markReviewed(req.params.slug)),
);

// n8n: Chief runs the user's workflows, and sends its events to a Webhook node. Owner-only, like the bot settings.
app.post(
  '/api/n8n',
  wrap(async (req) => {
    const b = req.body ?? {};
    // Which n8n: "local" (this Mac) or "cloud" (a hosted one). Older clients send none: local.
    const slot = b.instance === 'cloud' ? 'cloud' : 'local';
    if (b.instance !== undefined && b.instance !== 'local' && b.instance !== 'cloud') throw new Error('instance must be local or cloud.');
    if (b.action === 'off') return removeN8n(slot);
    if (b.action === 'refresh') return refreshN8n(slot);
    if (b.action === 'build') return setBuild(slot, !!b.on);
    return saveN8n({ ...b, instance: slot });
  }),
);
// A workflow's mode, by its ref ("local:<id>" or "cloud:<id>").
app.post(
  '/api/n8n/workflows/:ref',
  wrap((req) => setMode(req.params.ref, req.body?.mode)),
);
app.post(
  '/api/n8n/events',
  wrap(async (req) => {
    const b = req.body ?? {};
    if (b.action === 'off') return removeEvents();
    if (b.action === 'test') return testEvents();
    return saveEvents(b);
  }),
);

// Bot webhook: where finished bot work is reported. Set only here, by the owner, never by a bot.
app.post(
  '/api/botwebhook',
  wrap(async (req) => {
    const b = req.body ?? {};
    if (b.action === 'off') return removeWebhook();
    if (b.action === 'test') return testWebhook();
    if (b.action === 'test-notice') return testNotice();
    saveWebhook(b);
  }),
);
app.post(
  '/api/botkey',
  wrap((req) => (req.body?.action === 'off' ? (turnOff(), { ok: true }) : { key: newKey() })),
);

// "Try again now": forget a provider's usage limit and start whatever was waiting for it.
app.post(
  '/api/limits/:provider/clear',
  wrap((req) => {
    const p = req.params.provider;
    if (!(ALL_PROVIDERS as string[]).includes(p)) throw new Error('Unknown provider');
    retryLimited(p as RealProvider);
  }),
);

app.get('/api/push/key', (_req, res) => void res.json({ publicKey: publicKey() }));
app.post(
  '/api/push/subscribe',
  wrap((req) => ({ id: addDevice(req.body?.subscription, String(req.body?.name ?? '')) })),
);
app.post(
  '/api/push/unsubscribe',
  wrap((req) => removeDevice(String(req.body?.endpoint ?? ''))),
);
app.post(
  '/api/push/test',
  wrap((req) => pushTest(req.body?.id ? String(req.body.id) : undefined)),
);
app.delete(
  '/api/push/devices/:id',
  wrap((req) => removeDevice(req.params.id)),
);
app.post(
  '/api/remote',
  wrap(async (req) => {
    await setServing(!!req.body?.on, PORT);
    changed();
  }),
);
// Connectors (Settings › Connectors): the catalog is in state; tools load when a row is opened.
app.get(
  '/api/connectors/:id/tools',
  wrap((req) => ({ tools: toolsOf(req.params.id) })),
);
app.post(
  '/api/connectors/refresh',
  wrap(async () => {
    await refreshConnectors();
    return hubStatus();
  }),
);
app.post(
  '/api/connectors/servers',
  wrap((req) => addCustomServer(req.body ?? {})),
);
app.delete(
  '/api/connectors/servers/:id',
  wrap((req) => removeCustomServer(req.params.id)),
);
app.post(
  '/api/connectors/:id',
  wrap((req) => {
    const b = req.body ?? {};
    setPref(req.params.id, { mode: b.mode, tool: b.tool ? String(b.tool) : undefined, cls: b.cls ?? null });
  }),
);

app.post(
  '/api/approvals/:id',
  wrap((req) => {
    const d = req.body?.decision;
    if (d !== 'approve' && d !== 'deny') throw new Error('decision must be approve or deny');
    const note = String(req.body?.note ?? '').slice(0, 300);
    // Approving with changes: an edit that makes the step riskier needs a second, confirmed click.
    if (d === 'approve' && req.body?.input !== undefined) {
      const p = prepareEdit(req.params.id, req.body.input);
      if (p.risk && req.body?.confirm !== true) return { confirm: p.risk, changes: p.note };
      decide(req.params.id, d, false, note, req.body.input);
      return { changes: p.note };
    }
    decide(req.params.id, d, !!req.body?.always, note);
  }),
);

app.post(
  '/api/devices/:id',
  wrap((req) => {
    const id = req.params.id;
    const s = state.settings;
    const action = req.body?.action;
    // Allowing a device (or pairing it again) shows a code to type on it; it's in until then.
    const code = () => {
      startPairing(id);
      setTimeout(() => ((state.pairCodes = pairCodes()), changed()), 10 * 60_000 + 1000).unref();
    };
    if (action === 'allow') {
      const r = state.deviceRequests.find((d) => d.id === id);
      if (!r) throw new Error('No such device request');
      if (!s.trustedDevices.some((d) => d.id === id)) s.trustedDevices.push({ id, name: r.name, os: r.os, at: Date.now() });
      state.deviceRequests = state.deviceRequests.filter((d) => d.id !== id);
      code();
    } else if (action === 'pair') {
      if (!s.trustedDevices.some((d) => d.id === id)) throw new Error('No such device');
      code();
    } else if (action === 'remove') {
      s.trustedDevices = s.trustedDevices.filter((d) => d.id !== id);
      cancelPairing(id);
    } else if (action === 'dismiss') {
      state.deviceRequests = state.deviceRequests.filter((d) => d.id !== id);
    } else throw new Error('action must be allow, pair, remove or dismiss');
    state.pairCodes = pairCodes();
    changed();
  }),
);

app.post(
  '/api/remote/refresh',
  wrap(async () => {
    await refreshRemote();
  }),
);

// The nightly memory review: run it now, and keep or skip what it proposed.
app.post(
  '/api/memory/review',
  wrap((req) => runMemoryReview(Date.now(), Math.max(0, Math.min(30, Number(req.body?.days) || 0)))),
);
app.post(
  '/api/memory/proposals/:id',
  wrap((req) => decideProposal(req.params.id, req.body?.keep === true)),
);
app.post(
  '/api/memory',
  wrap((req) => {
    if (!Array.isArray(req.body?.memory)) throw new Error('memory must be a list');
    state.memory = req.body.memory.map(String).filter((m: string) => m.trim());
    changed();
  }),
);

// The setup screen: open Terminal with one of a fixed list of commands (install or sign in to
// Claude Code or Codex). Only from this Mac: a phone can't start programs here.
app.post(
  '/api/setup/terminal',
  wrap(async (req, res) => {
    if (res.locals.remote) throw new Error('This only works on the Mac Chief runs on.');
    const action = req.body?.action;
    if (!isAction(action)) throw new Error('Unknown setup step.');
    return openInTerminal(action);
  }),
);
app.get('/api/setup/actions', (_req, res) => void res.json(shownActions()));
app.post(
  '/api/setup/done',
  wrap((req) => {
    state.settings.setupDoneAt = req.body?.done === false ? 0 : Date.now();
    changed();
  }),
);
app.post('/api/health', async (req, res) => {
  // quick: just whether Claude Code and Codex are installed and signed in (the setup screen asks every few seconds).
  if (req.query.quick) await refreshHealth();
  else await Promise.all([refreshHealth(true), refreshConnectors()]);
  res.json(state.health);
});
// Settings › Models › web search for local agents: the Brave key (kept in ~/.chief/search.json).
app.post(
  '/api/search/key',
  wrap((req) => {
    saveBraveKey(req.body?.off ? '' : String(req.body?.key ?? ''));
    changed();
    return state.search;
  }),
);
// One search with the saved choice, to check it works.
app.post(
  '/api/search/test',
  wrap(async (req) => {
    const q = String(req.body?.query ?? '').trim() || 'Sphere Las Vegas address';
    const results = await searchWeb(q, 3);
    return { query: q, results };
  }),
);
// What Chief reads at the start of each turn, by part (Settings › Memory shows it).
app.get(
  '/api/context',
  wrap(() => contextSize()),
);
// Settings › Models: load the Codex and LM Studio model lists again.
app.post(
  '/api/models/refresh',
  wrap(async () => {
    await refreshHealth(true);
    return {
      codex: state.health.codex.models?.length ?? 0,
      local: state.health.local.models?.length ?? 0,
      ...Object.fromEntries(HOSTED_IDS.map((id) => [id, state.health[id].models?.length ?? 0])),
    };
  }),
);
// One tiny request with a model, to check its id works.
app.post(
  '/api/models/test',
  wrap(async (req) => {
    const p = req.body?.provider;
    const id = String(req.body?.id ?? '').trim();
    if (p !== 'claude' && p !== 'codex' && !isHostedId(p)) throw new Error('Only Claude, Codex, OpenRouter and Stav models can be tested here.');
    if (!validModelId(id)) throw new Error('That doesn’t look like a model id.');
    if (state.mock) throw new Error('Demo mode has no real models.');
    if (isHostedId(p)) {
      const r = await testModel(p, id, hosted[p].run());
      hosted[p].refreshCredit(true);
      return r;
    }
    return testModel(p, id);
  }),
);

// Settings › AI accounts › a hosted provider (/api/openrouter, /api/stav): save its key (after the
// provider accepts it), refresh its credit, or remove it.
for (const id of HOSTED_IDS) {
  const acct = hosted[id];
  const name = HOSTED[id].name;
  app.post(
    `/api/${id}`,
    wrap(async (req) => {
      const b = req.body ?? {};
      if (state.mock) throw new Error(`Demo mode can’t use ${name}.`);
      if (b.off) {
        const running = state.agents.filter((a) => a.provider === id && (a.status === 'running' || a.status === 'queued'));
        if (running.length) throw new Error(`${running.length} agent${running.length > 1 ? 's are' : ' is'} working on ${name}. Stop ${running.length > 1 ? 'them' : 'it'} first.`);
        acct.remove();
        await refreshHealth();
        return { ok: true, message: `${name} removed.` };
      }
      if (b.credit) {
        await acct.refreshCredit(true);
        return { ok: !state[id]?.error, message: state[id]?.error ?? 'Credit updated.' };
      }
      await acct.saveKey(b.key);
      const n = await acct.refreshModels(true);
      await refreshHealth();
      return { ok: true, message: `Key accepted and saved. ${n} models that can use tools are listed below: switch on the ones you want.` };
    }),
  );
}

if (prod) {
  app.use(express.static(path.join(root, 'dist')));
  app.get('*', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
} else {
  const { createServer } = await import('vite');
  // Live reload rides on Chief's own port, so it also works through the Tailscale address.
  // Chief's own check above decides who gets in, so Vite's host check is turned off.
  const vite = await createServer({ root, server: { middlewareMode: true, hmr: { server }, allowedHosts: true }, appType: 'spa' });
  app.use(vite.middlewares);
}

// This launch's key: from the Mac app, on the server's input, or made here and shown as a link.
const keyFromApp = process.env.CHIEF_MAC_APP === '1' && !process.stdin.isTTY ? await readKeyFromInput(process.stdin) : '';
setUiKey(keyFromApp || newUiKey());

// ~/.chief/logs/chief.log, where the Mac app and the login item send this output, stays bounded.
keepLogTrimmed(HOME);

server.listen(PORT, HOST, () => {
  if (loadProblem) {
    addEvent('pm', { kind: 'notice', text: loadProblem });
    changed();
  }
  // Projects from before they had conversations: bring their earlier talk in from the main chat.
  try {
    const n = backfillThreads();
    if (n) console.log(`[chief] copied ${n} earlier messages into project conversations`);
  } catch (e: any) {
    console.error('[chief] project conversation backfill failed:', e?.message ?? e);
  }
  // Whatever was waiting for Chief when it stopped (saved with its state).
  setTimeout(resumePM, 3000).unref();
  // Agents a restart interrupted carry on (Settings › Models › Resume agents after a restart).
  setTimeout(() => resumeInterrupted(), 4000).unref();
  // The Mac app's output goes to a log file anyone on this Mac can read, so its key is never printed.
  const open = keyFromApp
    ? `http://localhost:${PORT} (in the Chief app)`
    : process.env.CHIEF_MAC_APP === '1'
      ? `http://localhost:${PORT}, but the Mac app didn’t send its key: update the app`
      : `http://localhost:${PORT}/?key=${uiKey()}\n  Open that link: the key in it is how Chief knows it's you.`;
  console.log(`\n  Chief is running${state.mock ? ' (mock providers)' : ''} at ${open}\n  Data: ${HOME}\n`);
});

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`\n  Port ${PORT} is already in use — Chief is probably already running at http://localhost:${PORT}.\n  Open that, or start a second copy on another port: PORT=4500 npm run dev\n`);
  process.exit(1);
});

function shutdown() {
  killAll();
  stopAllProjects();
  flush();
  server.close();
  // Agents get a moment to finish up; whatever ignores that is killed before Chief exits.
  setTimeout(() => {
    killAllNow();
    process.exit(0);
  }, 2000);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
