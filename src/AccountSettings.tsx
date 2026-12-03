import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field } from './bits';
import { ProviderRows } from './ProviderRows';
import { UsageReserve } from './UsageReserve';
import { OPENROUTER } from '../shared/openrouter';

const FALLBACK: { id: Settings['fallback']; title: string; body: string }[] = [
  { id: 'cloud', title: 'Switch to the other one', body: 'Work moves between Claude and Codex until the limit resets. Agents with email or calendar access wait for Claude.' },
  { id: 'any', title: 'Also use the local model', body: 'Same, and if both are out, work moves to the local model (slower, and weaker on hard tasks).' },
  { id: 'off', title: 'Wait for the reset', body: 'Agents pause and carry on by themselves when the limit resets.' },
];

/** Settings › AI accounts: the subscriptions and keys Chief works through, and what happens when one
 *  runs out of usage. Which models to use is under Models. */
export function AccountSettings({ app, s, save, onClose }: { app: AppState; s: Settings; save: (p: Partial<Settings>) => void; onClose: () => void }) {
  const [checking, setChecking] = useState(false);
  const recheck = async () => {
    setChecking(true);
    try {
      await api('POST', '/health');
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      <h3>
        Subscriptions
        <span className="h3-actions">
          {!app.mock && (
            <button className="btn ghost small" onClick={() => api('POST', '/setup/done', { done: false }).then(onClose)} title="Walk through setup again: AI accounts, safety, connectors, extras">
              Run setup again
            </button>
          )}
          <button className="btn ghost small" onClick={recheck} disabled={checking}>
            <RefreshCw size={12} className={checking ? 'rot' : ''} /> Check again
          </button>
        </span>
      </h3>
      <p className="hint">
        Chief runs agents through the Claude Code and Codex command-line tools, so usage counts against the subscription each one is signed in with. OpenRouter is the exception: it’s pay per use, from
        the credit on its key. Local models run on this computer through LM Studio and cost nothing. One that isn’t ready has a button for the next step. <b>Pause</b> stops Chief from giving a ready
        one new work, without signing out: agents already running on it finish their step, new work goes to another (or waits, for the local model), and Resume picks it all up again.
      </p>
      <ProviderRows app={app} s={s} save={save} />

      {!app.mock && (
        <>
          <h3>Local models</h3>
          <Field label="LM Studio server">
            <input value={s.localBaseUrl} placeholder="http://localhost:1234" spellCheck={false} onChange={(e) => save({ localBaseUrl: e.target.value })} />
          </Field>

          <h3 id="openrouter-setup">OpenRouter</h3>
          <OpenRouterSetup app={app} />

          <h3>When a subscription hits its usage limit</h3>
          <div className="choices">
            {FALLBACK.map((f) => (
              <button key={f.id} className={`choice ${s.fallback === f.id ? 'on' : ''}`} onClick={() => save({ fallback: f.id })}>
                <b>{f.title}</b>
                <span>{f.body}</span>
              </button>
            ))}
          </div>
          <p className="hint">
            An agent that moves starts a fresh conversation on the other provider, in the same folder, and is told to check what’s already done. Chief itself moves too, with the recent chat, and goes
            back to {s.pmProvider === 'codex' ? 'Codex' : s.pmProvider === 'local' ? 'the local model' : s.pmProvider === 'openrouter' ? 'OpenRouter' : 'Claude'} once the limit resets.
          </p>
          <UsageReserve s={s} save={save} />
        </>
      )}
    </>
  );
}

const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;

/** OpenRouter's credit for the key, in a few words. */
export function openrouterCredit(o: AppState['openrouter'] | undefined): string {
  if (!o) return '';
  if (o.error) return `Credit unknown: ${o.error}`;
  if (typeof o.remaining === 'number') return `${usd(o.remaining)} left of the key’s ${usd(o.limit ?? 0)} limit`;
  if (typeof o.usage === 'number') return `${usd(o.usage)} spent · no limit on this key`;
  return 'Key saved';
}

/** OpenRouter: paste a key; Chief checks it with OpenRouter (which costs nothing) and keeps it. */
function OpenRouterSetup({ app }: { app: AppState }) {
  const [key, setKey] = useState('');
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const o = app.openrouter ?? null;
  const call = async (what: string, body: object) => {
    setBusy(what);
    setNote(null);
    try {
      const r = await api('POST', '/openrouter', body);
      setNote({ ok: r.ok, text: r.message });
      if (what === 'save') setKey('');
    } catch (e: any) {
      setNote({ ok: false, text: e.message });
    } finally {
      setBusy('');
    }
  };
  const remove = () => {
    if (!confirm('Remove OpenRouter from Chief? Its key is deleted from this Mac’s Keychain. Your OpenRouter account and credit aren’t touched.')) return;
    call('off', { off: true });
  };
  return (
    <div className="coding-plan">
      <p className="hint">
        Pay as you go: one key and prepaid credit for hundreds of models from many companies (Gemini, Kimi, GLM, DeepSeek, Qwen, GPT and more). Every request spends credit, so Chief uses it only for
        agents put there on purpose, or when you pause every other model (never when one just runs out of usage), and stops an agent at the cost limit per turn (under Models).
      </p>
      <p className="hint">
        <b>No Claude account needed.</b> Chief runs these models with the Claude Code program on this Mac, but pointed at OpenRouter and paid from your key, not your Claude subscription. So it works
        while Claude is paused or signed out; only the program has to be installed. It was made for Claude, so some other models handle it better than others: Test one before relying on it.
      </p>
      <p className="hint">
        Make a key at{' '}
        <a href={OPENROUTER.keysPage} target="_blank" rel="noreferrer">
          openrouter.ai › Keys
        </a>{' '}
        and give it a <b>credit limit</b> there: that’s the surest cap on what Chief can spend. Prompts aren’t logged by OpenRouter by default; to keep providers that train on your data out, check{' '}
        <a href={OPENROUTER.privacyPage} target="_blank" rel="noreferrer">
          its privacy settings
        </a>
        .
      </p>
      {o && (
        <p className={`hint ${o.error ? 'warn' : ''}`}>
          <b>Credit:</b> {openrouterCredit(o)}
          {typeof o.limit !== 'number' && !o.error ? ' (set one at openrouter.ai › Keys)' : ''}{' '}
          <button className="btn ghost small" disabled={!!busy} onClick={() => call('credit', { credit: true })}>
            {busy === 'credit' ? 'Checking…' : 'Check again'}
          </button>
        </p>
      )}
      <div className="local-search-key">
        <input
          type="password"
          autoComplete="off"
          placeholder={o ? `Key saved (${o.key}); paste a new one to replace it` : 'OpenRouter key (sk-or-…)'}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && key.trim() && !busy && call('save', { key })}
        />
        <button className="btn small primary" disabled={!!busy || !key.trim()} onClick={() => call('save', { key })} title="Checks the key with OpenRouter (free), then saves it">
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
