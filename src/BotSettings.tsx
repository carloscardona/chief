import { useState } from 'react';
import { Bot, Copy } from 'lucide-react';
import type { AppState } from '../shared/types';
import { api } from './store';

const when = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Settings › Bots: let another program message Chief with its own key. */
export function BotSettings({ app }: { app: AppState }) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState('');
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
  const recent = [...app.botMessages].reverse().slice(0, 20);

  return (
    <>
      <h3>Bots</h3>
      <p className="hint">
        Let another program (a bot of yours, a script) send Chief messages with its own key. With the key it can send a message, read Chief’s reply, and see a short status: project, task and agent names and what they’re doing. It can’t open the app, stop or undo anything, approve steps, or change settings. Chief treats what bots say as requests, not as coming from you. It doesn’t use your email or calendar for them, and anything outward-facing waits for your OK.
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
            The answer has an <code>id</code>. Ask <code>GET /api/bot/messages/&lt;id&gt;</code> until <code>status</code> is <code>answered</code>, then read <code>reply</code>. <code>GET /api/bot/status</code> gives the short status. Up to 20 messages and 120 reads a minute, 8,000 characters a message. From other devices this works through the Tailscale address{app.remote.serving ? '' : ' once the phone address is on'}.
          </p>
        </details>
      )}
      {recent.length > 0 && (
        <div className="bot-log">
          {recent.map((m) => (
            <div key={m.id} title={m.reply ?? ''}>
              <span className="muted">{when(m.at)}</span>
              <b>{m.from}</b>
              <span className="grow">{m.text.split('\n')[0].slice(0, 90)}</span>
              <span className={`bot-st ${m.status}`}>{m.status === 'pending' ? 'waiting' : m.status}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
