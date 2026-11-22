// The bot inbox: another program (a bot on the user's tailnet, a script on this Mac) can send Chief
// a message, read Chief's reply to it, and see a trimmed status. That's all its key allows. It
// can't open the app, stop or undo anything, approve steps, or change settings.
import { emit } from './n8n.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type express from 'express';
import type { BotMessage } from '../shared/types.ts';
import { HOME, changed, state, uid } from './store.ts';
import { deliverDue, queueDelivery } from './webhook.ts';
import { MAX_FILES_PER_MESSAGE, resolveUpload, saveUpload } from './uploads.ts';
import { readUpload } from './files.ts';

const KEY_FILE = path.join(HOME, 'bot.json');
const MAX_TEXT = 8_000;
/** Messages to Chief, and reads (status, replies), per minute. */
const PER_MINUTE = { send: 20, read: 120 };
const KEEP = 50;

const sha = (s: string) => createHash('sha256').update(s).digest();

function readKey(): { hash: string; createdAt: number; tail: string } | null {
  try {
    return JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  } catch {
    return null;
  }
}
let key = readKey();
const publish = () => {
  state.bot = key ? { enabled: true, createdAt: key.createdAt, tail: key.tail } : { enabled: false };
};
publish();

/** Turn bot access on, or replace the key. The key is returned once and only its hash is kept. */
export function newKey(): string {
  const token = `chief_bot_${randomBytes(24).toString('base64url')}`;
  key = { hash: sha(token).toString('hex'), createdAt: Date.now(), tail: token.slice(-4) };
  fs.writeFileSync(KEY_FILE, JSON.stringify(key), { mode: 0o600 });
  fs.chmodSync(KEY_FILE, 0o600);
  publish();
  changed();
  return token;
}

export function turnOff() {
  key = null;
  fs.rmSync(KEY_FILE, { force: true });
  publish();
  changed();
}

/** Same work whether or not a key is set or the token is right, so timing gives nothing away. */
const DUMMY = sha(randomBytes(16).toString('hex'));
export function authorized(header: unknown): boolean {
  const m = /^Bearer\s+(\S+)$/i.exec(String(header ?? ''));
  const given = sha(m?.[1] ?? '');
  const want = key ? Buffer.from(key.hash, 'hex') : DUMMY;
  return timingSafeEqual(given, want) && !!key && !!m;
}

const recent = { send: [] as number[], read: [] as number[] };
export function rateLimited(kind: 'send' | 'read') {
  const now = Date.now();
  const r = recent[kind];
  while (r.length && now - r[0] > 60_000) r.shift();
  if (r.length >= PER_MINUTE[kind]) return true;
  r.push(now);
  return false;
}

let deliver: (m: BotMessage) => void = () => {};
/** Wired up by the agents module: hands a bot's message to Chief. */
export const onBotMessage = (fn: typeof deliver) => (deliver = fn);

/** Chief finished the turn that handled these messages. */
export function answerBot(ids: string[], reply: string, ok: boolean) {
  for (const m of state.botMessages) {
    if (!ids.includes(m.id) || m.status !== 'pending') continue;
    m.status = ok ? 'answered' : 'failed';
    m.reply = reply.slice(0, 20_000);
    m.answeredAt = Date.now();
  }
  changed();
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

const FINAL_MAX = 8_000;
let stillWorking: (id: string) => boolean = () => false;
/** Wired up by the agents module: whether work for this bot message is still going (its agents,
 *  or Chief handling their reports, which may start follow-up work). */
export const onBotBusy = (fn: typeof stillWorking) => (stillWorking = fn);

const linked = (id: string) => state.agents.filter((a) => a.botMessageIds?.includes(id));

/** Everything the bot asked for is finished: settle the result and queue it for the webhook. */
function finish(m: BotMessage) {
  const agents = linked(m.id);
  // Agents that finished after Chief's first reply: that reply didn't include their results.
  const later = agents.filter((a) => (a.endedAt ?? 0) > (m.answeredAt ?? 0));
  if (m.status === 'failed') m.finalReply = m.reply ?? 'Chief couldn’t answer.';
  else if (!later.length) {
    m.status = 'done';
    m.finalReply = m.reply ?? '';
  } else {
    const ok = later.filter((a) => a.status === 'done');
    m.status = ok.length ? 'done' : 'failed';
    const one = later.length === 1;
    m.finalReply = later
      .map((a) => {
        const body = a.status === 'done' ? a.result : `Didn’t finish: ${a.error || (a.status === 'stopped' ? 'stopped' : a.status)}`;
        return one ? body : `## ${a.name}\n\n${body}`;
      })
      .join('\n\n');
  }
  m.finalReply = clip(m.finalReply.trim(), FINAL_MAX);
  m.finishedAt = Date.now();
  queueDelivery(m);
  if (m.status === 'failed') emit('bot.failed', { title: `A message from ${m.from} failed`, text: `${m.text.slice(0, 300)}\n\n${m.finalReply}`, path: '/' });
  changed();
}

/** What the webhook sends: the request, its result and the tasks involved. Nothing else. */
export function payload(m: BotMessage) {
  const agents = linked(m.id);
  const projectId = m.projectId ?? agents.find((a) => a.projectId)?.projectId;
  const taskIds = [...new Set(agents.flatMap((a) => (a.taskId ? [a.taskId] : [])))];
  return {
    id: m.id,
    from: m.from,
    request: m.text.slice(0, 500),
    status: m.status,
    reply: m.finalReply ?? m.reply ?? '',
    project: state.projects.find((p) => p.id === projectId)?.name,
    tasks: taskIds.flatMap((t) => {
      const task = state.tasks.find((x) => x.id === t);
      return task ? [{ title: task.title, status: task.status }] : [];
    }),
    finished_at: m.finishedAt,
  };
}

function tick() {
  for (const m of state.botMessages) {
    if (m.finishedAt) continue;
    if (m.status === 'failed' || (m.status === 'answered' && !stillWorking(m.id))) finish(m);
  }
  void deliverDue(payload);
}
setInterval(tick, 3000).unref();

/** What a bot may see: names and statuses, no transcripts, memory, settings or devices. */
function status() {
  const pm = state.agents.find((a) => a.role === 'pm');
  const projectName = (id?: string) => state.projects.find((p) => p.id === id)?.name;
  return {
    chief: pm?.status === 'running' ? 'working' : 'idle',
    projects: state.projects.map((p) => ({ id: p.id, name: p.name, status: p.status })),
    tasks: state.tasks.map((t) => ({ title: t.title, status: t.status, due: t.due, project: projectName(t.projectId) })),
    agents: state.agents
      .filter((a) => a.role === 'worker')
      .slice(-30)
      .map((a) => ({ name: a.name, status: a.status, doing: a.status === 'running' || a.status === 'queued' ? clip(a.activity, 120) : undefined, project: projectName(a.projectId) })),
    waiting_for_user_ok: state.approvals.filter((a) => a.status === 'pending').length,
  };
}

/** POST /api/bot/files?name=&project_id=: a bot sends a file (its bytes as the body) before the
 *  message that names it. Same key, Origin refusal and rate limit as messages. */
export function botFileRoute(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (req.headers.origin) return void res.status(403).json({ error: 'forbidden' });
  if (!authorized(req.headers.authorization)) return void res.status(403).json({ error: 'forbidden' });
  if (rateLimited('send'))
    return void res
      .status(429)
      .set('Retry-After', '60')
      .json({ error: `Too many requests: up to ${PER_MINUTE.send} a minute.` });
  const projectId = req.query.project_id ? String(req.query.project_id) : undefined;
  if (projectId && !state.projects.some((x) => x.id === projectId)) return void res.status(400).json({ error: 'no such project_id' });
  readUpload(req, res, () => {
    try {
      if (!Buffer.isBuffer(req.body)) throw new Error('send the file’s bytes as the body');
      const from =
        clip(
          String(req.query.from ?? '')
            .replace(/[\r\n\t]+/g, ' ')
            .trim(),
          60,
        ) || 'a bot';
      const f = saveUpload(projectId, req.query.name, req.body, from);
      res.status(201).json({ name: f.name, size: f.size, type: f.type });
    } catch (e: any) {
      res.status(400).json({ error: e?.message ?? String(e) });
    }
  });
  void next;
}

/** Mounted at /api/bot, ahead of the app's own access rules: the key is what lets a bot in. */
export function botRoutes(req: express.Request, res: express.Response) {
  // A browser page must never be able to use a leaked key from inside someone's browser.
  if (req.headers.origin) return void res.status(403).json({ error: 'forbidden' });
  if (!authorized(req.headers.authorization)) return void res.status(403).json({ error: 'forbidden' });
  const kind = req.method === 'POST' ? 'send' : 'read';
  if (rateLimited(kind))
    return void res
      .status(429)
      .set('Retry-After', '60')
      .json({ error: `Too many requests: up to ${PER_MINUTE[kind]} ${kind === 'send' ? 'messages' : 'reads'} a minute.` });

  const p = req.path.replace(/\/+$/, '') || '/';
  if (req.method === 'POST' && p === '/message') {
    if (!req.is('application/json')) return void res.status(415).end();
    const from =
      clip(
        String(req.body?.from ?? '')
          .replace(/[\r\n\t]+/g, ' ')
          .trim(),
        60,
      ) || 'a bot';
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.status(400).json({ error: 'text is required' });
    if (text.length > MAX_TEXT) return void res.status(413).json({ error: `text is over ${MAX_TEXT} characters` });
    const projectId = req.body?.project_id ? String(req.body.project_id) : undefined;
    if (projectId && !state.projects.some((x) => x.id === projectId)) return void res.status(400).json({ error: 'no such project_id' });
    // Files it uploaded first (POST /api/bot/files, same project_id), by the names that returned.
    const names = Array.isArray(req.body?.files) ? ([...new Set(req.body.files.map(String))] as string[]) : [];
    if (names.length > MAX_FILES_PER_MESSAGE) return void res.status(400).json({ error: `up to ${MAX_FILES_PER_MESSAGE} files per message` });
    let files;
    try {
      files = names.map((n) => resolveUpload(projectId ?? 'main', n));
    } catch (e: any) {
      return void res.status(400).json({ error: e?.message ?? 'unknown file' });
    }
    const m: BotMessage = { id: uid('bm'), from, text, projectId, files: files.length ? files : undefined, at: Date.now(), status: 'pending' };
    state.botMessages.push(m);
    if (state.botMessages.length > KEEP) state.botMessages = state.botMessages.slice(-KEEP);
    changed();
    deliver(m);
    return void res.status(202).json({ id: m.id, status: m.status, poll: `/api/bot/messages/${m.id}` });
  }
  if (req.method === 'GET' && p.startsWith('/messages/')) {
    const m = state.botMessages.find((x) => x.id === p.slice('/messages/'.length));
    if (!m) return void res.status(404).json({ error: 'no such message' });
    // `reply` stays Chief's first answer; `final_reply` is the result once the work is finished.
    return void res.json({
      id: m.id,
      status: m.status,
      reply: m.reply,
      answered_at: m.answeredAt,
      final_reply: m.finishedAt ? m.finalReply : undefined,
      finished_at: m.finishedAt,
      // Still going: whether anything is waiting for the user's OK.
      waiting_for_user_ok: !m.finishedAt && state.approvals.some((a) => a.status === 'pending' && linked(m.id).some((x) => x.id === a.agentId)) ? true : undefined,
    });
  }
  if (req.method === 'GET' && p === '/status') return void res.json(status());
  res.status(404).json({ error: 'not found' });
}
