import { useState } from 'react';
import type { AppState, HostedKeyState } from '../shared/types';
import { HOSTED, type HostedId } from '../shared/hosted';
import { api } from './store';

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

/** A hosted provider's credit for the key, in a few words. */
export function hostedCredit(o: HostedKeyState | null | undefined): string {
  if (!o) return '';
  if (o.error) return `Credit unknown: ${o.error}`;
  // Charged in another currency: the dollar amounts are converted at the day's rate.
  if (o.billedIn) return `about ${dollars(o)} (charged in ${o.billedIn})`;
  return dollars(o);
}

function dollars(o: HostedKeyState): string {
  if (typeof o.remaining === 'number') return `${usd(o.remaining)} left of the key’s ${usd(o.limit ?? 0)} limit`;
  if (typeof o.usage === 'number') return `${usd(o.usage)} spent · no limit on this key`;
  return 'Key saved';
}

/** What each provider is, and how to make a key with a cap on it. */
function Intro({ id }: { id: HostedId }) {
  const h = HOSTED[id];
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer">
      {text}
    </a>
  );
  return id === 'openrouter' ? (
    <>
      <p className="hint">Pay as you go: one key and prepaid credit for hundreds of models from many companies (Gemini, Kimi, GLM, DeepSeek, Qwen, GPT and more).</p>
      <p className="hint">
        Make a key at {link(h.keysPage, h.keyWhere)} and give it a <b>credit limit</b> there: that’s the surest cap on what Chief can spend. Prompts aren’t logged by OpenRouter by default; to keep
        providers that train on your data out, check {link(h.privacyPage, 'its privacy settings')}.
      </p>
    </>
  ) : (
    <>
      <p className="hint">
        Pay as you go: one key and prepaid credit for open and commercial models, served by inference providers your Stav workspace allows. The workspace’s policy decides where requests may run (for
        example only in the EU), and only the models it allows are listed.
      </p>
      <p className="hint">
        Make a key at {link(h.keysPage, h.keyWhere)} and give it a <b>hard spend cap</b>: that’s the surest cap on what Chief can spend. Chief counts in US dollars; a workspace that pays in another
        currency is shown in dollars at the day’s rate, so those amounts are approximate. Where requests may run is set in {link(h.privacyPage, 'the workspace’s policy')}.
      </p>
    </>
  );
}

/** A hosted provider: paste a key; Chief checks it with the provider (which costs nothing) and keeps it. */
export function HostedSetup({ app, id }: { app: AppState; id: HostedId }) {
  const h = HOSTED[id];
  const [key, setKey] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const o = app[id] ?? null;
  const call = async (what: string, body: object) => {
    setBusy(what);
    setNote(null);
    try {
      const r = await api('POST', `/${id}`, body);
      setNote({ ok: r.ok, text: r.message });
      if (what === 'save') setKey('');
    } catch (e: any) {
      setNote({ ok: false, text: e.message });
    } finally {
      setBusy('');
    }
  };
  const remove = () => {
    if (!confirm(`Remove ${h.name} from Chief? Its key is deleted from this Mac’s Keychain. Your ${h.name} account and credit aren’t touched.`)) return;
    call('off', { off: true });
  };
  return (
    <div className="coding-plan">
      <Intro id={id} />
      <p className="hint">
        Every request spends credit, so Chief uses it only for agents put there on purpose, or when you pause every other model (never when one just runs out of usage), and stops an agent at the cost
        limit per turn (under Models).
      </p>
      <p className="hint">
        <b>No Claude account needed.</b> Chief runs these models with the Claude Code program on this Mac, but pointed at {h.name} and paid from your key, not your Claude subscription. So it works
        while Claude is paused or signed out; only the program has to be installed. It was made for Claude, so some other models handle it better than others: Test one before relying on it.
      </p>
      {o && (
        <p className={`hint ${o.error ? 'warn' : ''}`}>
          <b>Credit:</b> {hostedCredit(o)}
          {typeof o.limit !== 'number' && !o.error ? ` (set one at ${h.keyWhere})` : ''}{' '}
          <button className="btn ghost small" disabled={!!busy} onClick={() => call('credit', { credit: true })}>
            {busy === 'credit' ? 'Checking…' : 'Check again'}
          </button>
        </p>
      )}
      <div className="local-search-key">
        <input
          type="password"
          autoComplete="off"
          placeholder={o ? `Key saved (${o.key}); paste a new one to replace it` : h.keyPlaceholder}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key.trim() && !busy && call('save', { key })}
        />
        <button className="btn small primary" disabled={!!busy || !key.trim()} onClick={() => call('save', { key })} title={`Checks the key with ${h.name} (free), then saves it`}>
          {busy === 'save' ? 'Checking…' : 'Check and save'}
        </button>
        {o && (
          <button className="btn ghost small" disabled={!!busy} onClick={remove}>
            Remove
          </button>
        )}
      </div>
      {note && <p className={`hint ${note.ok ? '' : 'warn'}`}>{note.text}</p>}
    </div>
  );
}
