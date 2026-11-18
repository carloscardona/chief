// The bot inbox: another program (a bot on Carlos's tailnet, a script on this Mac) can send Chief
// a message, read Chief's reply to it, and see a trimmed status. That's all its key allows. It
// can't open the app, stop or undo anything, approve steps, or change settings.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type express from 'express';
import type { BotMessage } from '../shared/types.ts';
import { HOME, changed, state, uid } from './store.ts';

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
function authorized(header: unknown): boolean {
  const m = /^Bearer\s+(\S+)$/i.exec(String(header ?? ''));
  const given = sha(m?.[1] ?? '');
  const want = key ? Buffer.from(key.hash, 'hex') : DUMMY;
  return timingSafeEqual(given, want) && !!key && !!m;
}

const recent = { send: [] as number[], read: [] as number[] };
function rateLimited(kind: 'send' | 'read') {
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

/** Mounted at /api/bot, ahead of the app's own access rules: the key is what lets a bot in. */
export function botRoutes(req: express.Request, res: express.Response) {
  // A browser page must never be able to use a leaked key from inside someone's browser.
  if (req.headers.origin) return void res.status(403).json({ error: 'forbidden' });
  if (!authorized(req.headers.authorization)) return void res.status(403).json({ error: 'forbidden' });
  const kind = req.method === 'POST' ? 'send' : 'read';
  if (rateLimited(kind)) return void res.status(429).set('Retry-After', '60').json({ error: `Too many requests: up to ${PER_MINUTE[kind]} ${kind === 'send' ? 'messages' : 'reads'} a minute.` });

  const p = req.path.replace(/\/+$/, '') || '/';
  if (req.method === 'POST' && p === '/message') {
    if (!req.is('application/json')) return void res.status(415).end();
    const from = clip(String(req.body?.from ?? '').replace(/[\r\n\t]+/g, ' ').trim(), 60) || 'a bot';
    const text = String(req.body?.text ?? '').trim();
    if (!text) return void res.status(400).json({ error: 'text is required' });
    if (text.length > MAX_TEXT) return void res.status(413).json({ error: `text is over ${MAX_TEXT} characters` });
    const projectId = req.body?.project_id ? String(req.body.project_id) : undefined;
    if (projectId && !state.projects.some((x) => x.id === projectId)) return void res.status(400).json({ error: 'no such project_id' });
    const m: BotMessage = { id: uid('bm'), from, text, projectId, at: Date.now(), status: 'pending' };
    state.botMessages.push(m);
    if (state.botMessages.length > KEEP) state.botMessages = state.botMessages.slice(-KEEP);
    changed();
    deliver(m);
    return void res.status(202).json({ id: m.id, status: m.status, poll: `/api/bot/messages/${m.id}` });
  }
  if (req.method === 'GET' && p.startsWith('/messages/')) {
    const m = state.botMessages.find((x) => x.id === p.slice('/messages/'.length));
    if (!m) return void res.status(404).json({ error: 'no such message' });
    return void res.json({ id: m.id, status: m.status, reply: m.reply, answered_at: m.answeredAt });
  }
  if (req.method === 'GET' && p === '/status') return void res.json(status());
  res.status(404).json({ error: 'not found' });
}
