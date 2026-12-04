// Chief's notifications, sent to the bot webhook as well (Settings › Bots and n8n). The bot is one
// more place notifications go, next to the Mac banner and the phone (notify.ts, push.ts), with the
// same choice: all, scheduled only, or off (the default). It gets the same short title and line a
// phone gets, never more:
//   - a step waiting for an OK says only who is waiting and in which project, not what the step
//     is (an email's recipient or subject, a command), because the bot is someone else's service;
//   - Chief's answer to a bot isn't sent back as a notification: the job-finished webhook already
//     carries it, and a bot woken by its own answer could start a loop;
//   - the same notification twice within 5 minutes is sent once.
// Delivery uses the webhook's address, key, retries and per-minute cap (webhook.ts). The bot still
// can't do anything new: its key only sends messages and reads status.
import { randomBytes } from 'node:crypto';
import type { BotNotice } from '../shared/types.ts';
import { bus, changed, state } from './store.ts';
import { wanted, type Notice } from './notify.ts';
import { post, webhookSet } from './webhook.ts';

const KEEP = 50;
const MAX_TEXT = 8_000;
const SAME_WITHIN_MS = 5 * 60_000;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** What the bot may hear about a notice, or null when it shouldn't hear about it at all. */
export function toBotNotice(n: Notice, now = Date.now()): BotNotice | null {
  const mode = state.settings.botNotifications;
  if (n.fromBot || !webhookSet() || !(n.reason === 'approval' ? mode !== 'off' : wanted(mode, n.reason))) return null;
  let text = n.body;
  let project: BotNotice['project'];
  if (n.approvalId) {
    const a = state.approvals.find((x) => x.id === n.approvalId);
    const agent = state.agents.find((x) => x.id === a?.agentId);
    const p = state.projects.find((x) => x.id === (a?.projectId ?? agent?.projectId));
    if (p) project = { id: p.id, name: p.name };
    const who = !agent || agent.role === 'pm' ? 'Chief' : agent.name;
    text = `A step is waiting for your OK (${who}${p ? `, ${p.name}` : ''}). Open Chief to answer it.`;
  }
  const notice: BotNotice = {
    id: `bn_${randomBytes(6).toString('hex')}`,
    kind: n.reason,
    title: clip(n.title, 200),
    text: clip(text, MAX_TEXT),
    project,
    at: now,
    webhook: { status: 'pending', attempts: 0, nextAt: now },
  };
  const same = state.botNotices.some((b) => now - b.at < SAME_WITHIN_MS && b.kind === notice.kind && b.title === notice.title && b.text === notice.text);
  return same ? null : notice;
}

/** What the webhook receives. `type: "notify"` tells it apart from a finished job. */
export const noticePayload = (b: BotNotice) => ({
  id: b.id,
  type: 'notify',
  kind: b.kind,
  title: b.title,
  text: b.text,
  project: b.project ?? null,
  created_at: new Date(b.at).toISOString(),
});

/** For the webhook's delivery timer (bot.ts). */
export const noticeDeliveries = () => state.botNotices.map((b) => ({ webhook: b.webhook, body: () => noticePayload(b) }));

export function startBotNotify() {
  bus.on('notify', (n: Notice) => {
    const b = toBotNotice(n);
    if (!b) return;
    state.botNotices = [...state.botNotices, b].slice(-KEEP);
    changed();
  });
}

/** Settings › Send test notification: straight to the webhook, not kept. */
export async function testNotice() {
  if (!webhookSet()) throw new Error('Set the bot webhook first.');
  const r = await post(
    noticePayload({ id: `bn_${randomBytes(6).toString('hex')}`, kind: 'update', title: 'Chief', text: 'Test notification from Chief', at: Date.now(), webhook: { status: 'sent', attempts: 1 } }),
  );
  if (!r.ok) throw new Error(`The test didn’t go through: ${r.error}.`);
  return { status: r.status };
}
