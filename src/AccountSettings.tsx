import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field } from './bits';
import { ProviderRows } from './ProviderRows';
import { UsageReserve } from './UsageReserve';
import { HOSTED, HOSTED_IDS, isHostedId } from '../shared/hosted';
import { HostedSetup } from './HostedSetup';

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
        Chief runs agents through the Claude Code and Codex command-line tools, so usage counts against the subscription each one is signed in with. OpenRouter and Stav are the exception: they’re pay
        per use, from the credit on their key. Local models run on this computer through LM Studio and cost nothing. One that isn’t ready has a button for the next step. <b>Pause</b> stops Chief from
        giving a ready one new work, without signing out: agents already running on it finish their step, new work goes to another (or waits, for the local model), and Resume picks it all up again.
      </p>
      <ProviderRows app={app} s={s} save={save} />

      {!app.mock && (
        <>
          <h3>Local models</h3>
          <Field label="LM Studio server">
            <input value={s.localBaseUrl} placeholder="http://localhost:1234" spellCheck={false} onChange={(e) => save({ localBaseUrl: e.target.value })} />
          </Field>

          {HOSTED_IDS.map((id) => (
            <div key={id}>
              <h3 id={`${id}-setup`}>{HOSTED[id].name}</h3>
              <HostedSetup app={app} id={id} />
            </div>
          ))}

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
            back to {s.pmProvider === 'codex' ? 'Codex' : s.pmProvider === 'local' ? 'the local model' : isHostedId(s.pmProvider) ? HOSTED[s.pmProvider].name : 'Claude'} once the limit resets.
          </p>
          <UsageReserve s={s} save={save} />
        </>
      )}
    </>
  );
}
