// Run with: npm test
// Chief's notifications to the bot webhook (botNotify.ts), against a fake receiver on this Mac:
// off by default, the same choices as phone notifications, only who and where for a step waiting
// for an OK, never Chief's answer to a bot, the same notice once in 5 minutes, retries on 5xx but
// not 4xx, and the job-finished payload left exactly as it was.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
process.env.CHIEF_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-botnotify-test-'));
process.env.CHIEF_WEBHOOK_RETRY_MS = '50,50,50';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- a fake bot: records what arrives, answers with the next queued status (200 when empty)
const got: { headers: http.IncomingHttpHeaders; body: any }[] = [];
let replies: number[] = [];
const server = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => (data += c));
  req.on('end', () => {
    got.push({ headers: req.headers, body: JSON.parse(data || '{}') });
    res.writeHead(replies.shift() ?? 200).end('{}');
  });
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(server.address() as any).port}/hook`;

const { state, bus } = await import('./store.ts');
const webhook = await import('./webhook.ts');
const bn = await import('./botNotify.ts');
const bot = await import('./bot.ts');
bn.startBotNotify();

const emit = (n: any) => bus.emit('notify', n);
const queued = () => state.botNotices.length;
const reset = () => void (state.botNotices = []);
async function deliver() {
  for (let i = 0; i < 40; i++) {
    await webhook.deliverDue(bn.noticeDeliveries());
    if (!state.botNotices.some((b) => b.webhook.status === 'pending')) return;
    await sleep(30);
  }
}

state.projects.push({ id: 'pr_1', name: 'Landing page' } as any);
state.agents.push({ id: 'ag_1', name: 'Email writer', role: 'worker', projectId: 'pr_1' } as any);
state.approvals.push({ id: 'ap_1', agentId: 'ag_1', projectId: 'pr_1', summary: 'Send email to alex@example.com: "Contract draft"', reason: 'Sends an email', status: 'pending' } as any);
const approval = { title: 'Chief needs your OK', body: 'Send email to alex@example.com: "Contract draft" (Email writer, Landing page). Sends an email.', reason: 'approval', approvalId: 'ap_1' };
const update = { title: 'Chief', body: 'The landing page is ready.', reason: 'update' };

// ---- off unless the user turns it on, and nothing without a webhook
t('off by default', state.settings.botNotifications === 'off');
emit(approval);
emit(update);
t('…so nothing is queued, not even a step waiting for an OK', queued() === 0);
state.settings.botNotifications = 'all';
emit(approval);
t('nothing without a webhook set', queued() === 0);
webhook.saveWebhook({ url, keyHeader: 'Authorization', key: 'Bearer tok' });

// ---- the same choices as phone notifications
state.settings.botNotifications = 'scheduled';
emit(update);
t('scheduled: Chief’s reports on agents don’t go', queued() === 0);
emit(approval);
emit({ title: 'Reminder: call the contractor', body: 'call the contractor', reason: 'reminder' });
t(
  'scheduled: a step waiting for an OK and a reminder do',
  queued() === 2 && state.botNotices.map((b) => b.kind).join() === 'approval,reminder',
  state.botNotices.map((b) => b.kind),
);
state.settings.botNotifications = 'all';
emit(update);
t('everything: Chief’s reports go too', queued() === 3);

// ---- what the bot learns
const a = state.botNotices[0];
t('a step waiting for an OK: who and which project', a.text === 'A step is waiting for your OK (Email writer, Landing page). Open Chief to answer it.' && a.project?.id === 'pr_1', a);
t('…never what the step is', !/alex@|Contract|Sends an email/.test(JSON.stringify(a)));
const p = bn.noticePayload(a);
t(
  'the payload: id, type notify, kind, title, text, project, created_at',
  Object.keys(p).join() === 'id,type,kind,title,text,project,created_at' && p.type === 'notify' && /^bn_/.test(p.id) && !Number.isNaN(Date.parse(p.created_at)),
  p,
);
t('…project is null when there isn’t one', bn.noticePayload(state.botNotices[2]).project === null);
reset();
emit({ title: 'Chief', body: 'x'.repeat(10_000), reason: 'update' });
t('the text is capped at 8,000 characters', state.botNotices[0]?.text.length === 8_000);

// ---- loops and repeats
reset();
emit({ ...update, fromBot: true });
t('Chief’s answer to a bot isn’t sent back as a notification', queued() === 0);
emit(update);
emit(update);
t('the same notification twice within 5 minutes goes once', queued() === 1);
const later = bn.toBotNotice(update as any, Date.now() + 6 * 60_000);
t('…and again after 5 minutes', !!later);

// ---- delivery
reset();
got.length = 0;
emit({ title: 'Watch: flights to Lisbon', body: 'Down to $410.', reason: 'scheduled' });
await deliver();
const sent = state.botNotices[0];
t('delivered to the webhook with its key', sent.webhook.status === 'sent' && got[0]?.headers.authorization === 'Bearer tok' && got[0]?.body.type === 'notify', sent.webhook);
reset();
replies = [500, 200];
emit({ title: 'Goal met: run 10k', body: 'Done.', reason: 'scheduled' });
await deliver();
t('a 5xx is tried again', state.botNotices[0].webhook.status === 'sent' && state.botNotices[0].webhook.attempts === 2, state.botNotices[0].webhook);
reset();
replies = [401];
emit({ title: 'Goal paused: run 10k', body: 'Paused.', reason: 'scheduled' });
await deliver();
const w = state.botNotices[0].webhook;
t('a 4xx isn’t, and the status code is kept', w.status === 'failed' && w.attempts === 1 && w.code === 401, w);

// ---- off turns everything off
reset();
state.settings.botNotifications = 'off';
emit(approval);
emit(update);
t('off: nothing goes, steps waiting for an OK included', queued() === 0);

// ---- the test button
got.length = 0;
await bn.testNotice();
t('Send test notification', got[0]?.body.type === 'notify' && got[0]?.body.kind === 'update' && got[0]?.body.text === 'Test notification from Chief', got[0]?.body);

// ---- the job-finished webhook is unchanged
state.botMessages.push({ id: 'bm_1', from: 'Grok Bot', text: 'Build the page', projectId: 'pr_1', at: 1, status: 'done', finalReply: 'Done.', finishedAt: 2 } as any);
const job = bot.payload(state.botMessages[0]);
t('the job-finished payload has exactly its old fields', Object.keys(job).join() === 'id,from,request,status,reply,project,tasks,finished_at' && !('type' in job), job);

server.close();
fs.rmSync(process.env.CHIEF_HOME!, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
