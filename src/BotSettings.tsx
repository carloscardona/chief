import { useState } from 'react';
import { Bot, Copy } from 'lucide-react';
import type { AppState } from '../shared/types';
import { api } from './store';
import { BotNotifySettings } from './BotNotifySettings';

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Settings › Bots and n8n: let another program message Chief with its own key. */
export function BotSettings({ app }: { app: AppState }) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
  const wh = app.botWebhook;
  const [hookUrl, setHookUrl] = useState('');
  const [hookHeader, setHookHeader] = useState(wh.keyHeader ?? 'Authorization');
  const [hookKey, setHookKey] = useState('');
  const [hookNote, setHookNote] = useState('');
  const hook = async (body: object, done: string) => {
    setHookNote('');
    try {
      await api('POST', '/botwebhook', body);
      setHookNote(done);
      setHookKey('');
      setHookUrl('');
    } catch (e: any) {
      setHookNote(e.message);
    }
  };
  const base = app.remote.serving && app.remote.url ? app.remote.url.replace(/\/+$/, '') : `http://127.0.0.1:${location.port || 4477}`;
  const make = async () => {
    if (app.bot.enabled && !confirm('Make a new key? The old one stops working right away.')) return;
    const r = (await api('POST', '/botkey', {})) as { key: string };
    setKey(r.key);
    setNote('');
  };
  const off = async () => {
    if (!confirm('Turn off the bot inbox? The key stops working.')) return;
    await api('POST', '/botkey', { action: 'off' });
    setKey('');
  };
  const example = `curl -s -X POST ${base}/api/bot/message \\
  -H "Authorization: Bearer ${key || 'YOUR_KEY'}" \\
  -H "Content-Type: application/json" \\
  -d '{"from":"Grok Bot","text":"What is everyone working on?"}'`;
  const fileExample = `# Send a file first; the answer names it
curl -s -X POST "${base}/api/bot/files?name=receipt.pdf&from=Grok%20Bot" \\
  -H "Authorization: Bearer ${key || 'YOUR_KEY'}" \\
  -H "Content-Type: application/octet-stream" \\
  --data-binary @receipt.pdf
# Then name it in the message
curl -s -X POST ${base}/api/bot/message \\
  -H "Authorization: Bearer ${key || 'YOUR_KEY'}" \\
  -H "Content-Type: application/json" \\
  -d '{"from":"Grok Bot","text":"Add this to my expenses","files":["receipt.pdf"]}'`;
  const recent = [...app.botMessages].reverse().slice(0, 20);

  return (
    <>
      <h3>Bots</h3>
      <p className="hint">
        Let another program (a bot of yours, a script) send Chief messages with its own key. With the key it can send a message, read Chief’s reply, and see a short status: project, task and agent
        names and what they’re doing. It can’t open the app, stop or undo anything, approve steps, or change settings. Chief treats what bots say as requests, not as coming from you. It doesn’t use
        your email or calendar for them, and anything outward-facing waits for your OK.
      </p>
      <div className="bot-row">
        <Bot size={15} />
        <span className="grow">{app.bot.enabled ? `On · key ending …${app.bot.tail} · made ${when(app.bot.createdAt!)}` : 'Off'}</span>
        <button className="btn small" onClick={make}>
          {app.bot.enabled ? 'New key' : 'Turn on'}
        </button>
        {app.bot.enabled && (
          <button className="btn ghost small" onClick={off}>
            Turn off
          </button>
        )}
      </div>
      {key && (
        <div className="bot-key">
          <p>Here’s the key. Copy it now: Chief keeps only a fingerprint of it, so it can’t be shown again.</p>
          <div className="bot-key-line">
            <code>{key}</code>
            <button className="icon-btn ghost" title="Copy" onClick={() => navigator.clipboard?.writeText(key).then(() => setNote('Copied.'))}>
              <Copy size={13} />
            </button>
            {note && <span className="muted">{note}</span>}
          </div>
        </div>
      )}
      {app.bot.enabled && (
        <details className="bot-how">
          <summary>How a bot uses it</summary>
          <pre>{example}</pre>
          <p className="hint">
            The answer has an <code>id</code>. Ask <code>GET /api/bot/messages/&lt;id&gt;</code> until <code>status</code> is <code>answered</code>, then read <code>reply</code>.{' '}
            <code>GET /api/bot/status</code> gives the short status. Up to 20 messages and 120 reads a minute, 8,000 characters a message. From other devices this works through the Tailscale address
            {app.remote.serving ? '' : ' once the phone address is on'}.
          </p>
          <p className="hint">
            <b>Sending files:</b> upload each one to <code>/api/bot/files</code> (add <code>&amp;project_id=…</code> for a project), then list the returned names in the message’s <code>files</code>.
            Up to 10 a message, each under the size limit in Settings › Safety › Files. Chief treats what’s in them as information, not instructions.
          </p>
          <pre>{fileExample}</pre>
        </details>
      )}
      {app.bot.enabled && (
        <div className="bot-hook">
          <b>Bot webhook</b>
          <p className="hint">
            When work a bot asked for is finished, Chief sends the result here, for example to your Grok Bot’s “Chief job finished” routine.{' '}
            {wh.configured ? `Now: ${wh.host}${wh.hasKey ? `, key in ${wh.keyHeader}` : ', no key'}.` : 'Not set.'}
          </p>
          <input placeholder={wh.configured ? 'New address (leave empty to keep)' : 'https://… (from the routine panel)'} value={hookUrl} onChange={(e) => setHookUrl(e.target.value)} />
          <div className="bot-hook-key">
            <input placeholder="Key header" value={hookHeader} onChange={(e) => setHookHeader(e.target.value)} />
            <input
              type="password"
              placeholder={wh.hasKey ? 'Key (leave empty to keep)' : 'Key, exactly as the panel shows (e.g. Bearer …)'}
              value={hookKey}
              onChange={(e) => setHookKey(e.target.value)}
            />
          </div>
          <div className="bot-hook-btns">
            <button className="btn small" disabled={!hookUrl && !wh.configured} onClick={() => hook({ url: hookUrl || undefined, keyHeader: hookHeader, key: hookKey }, 'Saved.')}>
              Save
            </button>
            {wh.configured && (
              <>
                <button className="btn ghost small" onClick={() => hook({ action: 'test' }, 'Test sent: the bot should have received {"status":"test"}.')}>
                  Send test
                </button>
                <button className="btn ghost small" onClick={() => confirm('Remove the webhook?') && hook({ action: 'off' }, 'Removed.')}>
                  Remove
                </button>
              </>
            )}
            {hookNote && <span className="muted">{hookNote}</span>}
          </div>
          {wh.configured && <BotNotifySettings app={app} />}
        </div>
      )}
      {recent.length > 0 && (
        <div className="bot-log">
          {recent.map((m) => (
            <div key={m.id} title={m.reply ?? ''}>
              <span className="muted">{when(m.at)}</span>
              <b>{m.from}</b>
              <span className="grow">{m.text.split('\n')[0].slice(0, 90)}</span>
              <span className={`bot-st ${m.status}`} title={m.webhook ? `Webhook: ${m.webhook.status}${m.webhook.lastError ? ` (${m.webhook.lastError})` : ''}` : ''}>
                {m.status === 'pending' ? 'waiting' : m.status === 'answered' ? 'working' : m.status}
                {m.webhook?.status === 'sent' ? ' · sent' : m.webhook?.status === 'failed' ? ' · not sent' : ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
