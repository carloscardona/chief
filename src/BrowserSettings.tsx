import { useEffect, useState } from 'react';
import type { AppState } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';

interface Status {
  chrome: boolean;
  problem: string | null;
  running: number;
}

/** Settings › Browser: whether Chief may give agents a web browser, and how it shows. */
export function BrowserSettings({ app }: { app: AppState }) {
  const b = app.settings.browser ?? { mode: 'off', headed: false };
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () =>
    fetch('/api/browser')
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => {});
  useEffect(() => {
    load();
  }, [b.mode, app.settings.approvals]);

  const save = async (patch: Partial<typeof b>) => {
    setBusy(true);
    setError('');
    try {
      await api('POST', '/settings', { browser: { ...b, ...patch } });
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
    setBusy(false);
    load();
  };

  const why = b.mode === 'fresh' && !app.mock && status?.problem ? status.problem : '';
  return (
    <>
      <h3>Browser</h3>
      <p className="hint">
        Agents read web pages as text. With the browser on, Chief can also give an agent a real browser for pages that need it: ones that only work with JavaScript, take several steps, or have a form
        to fill in.
      </p>
      <Field label="Browser for agents">
        <Seg
          value={b.mode}
          onChange={(v) => v !== b.mode && !busy && save({ mode: v as 'off' | 'fresh' })}
          options={[
            ['off', 'Off'],
            ['fresh', 'Fresh browser'],
          ]}
        />
      </Field>
      {b.mode === 'fresh' && (
        <Field label="Show its window">
          <Seg
            value={b.headed ? 'on' : 'off'}
            onChange={(v) => !busy && save({ headed: v === 'on' })}
            options={[
              ['off', 'Hidden'],
              ['on', 'Show'],
            ]}
          />
        </Field>
      )}
      {error && <p className="hint sk-error">{error}</p>}
      {why && <p className="hint sk-error">{why}</p>}
      {app.mock && <p className="hint">The demo can’t run a browser, so this only shows the setting.</p>}
      {status && !status.chrome && !app.mock && <p className="hint sk-error">It uses Google Chrome, which isn’t installed on this Mac.</p>}

      <h3>How it works</h3>
      <ul className="hint browser-rules">
        <li>
          <b>A fresh browser each time.</b> Every agent gets its own Chrome, signed in to nothing, and it’s thrown away with everything in it when the agent’s turn ends. It never uses your Chrome,
          your sign-ins or your cookies.
        </li>
        <li>
          <b>Reading and clicking</b> happen without asking. In Careful mode, clicking on a website asks once per site.
        </li>
        <li>
          <b>Typing into a website</b> asks the first time on each site, because what’s typed can be sent to it. <b>Uploads</b> and <b>password or card fields</b> ask every time.
        </li>
        <li>
          <b>Never:</b> pages on this Mac or your home network (Chief’s own window among them), running code in the page, or reading cookies. Agents are told never to sign in, pay or solve a CAPTCHA.
        </li>
        <li>Only Chief decides when an agent gets the browser, never a bot. Codex agents don’t get it. At most two agents use it at once.</li>
      </ul>
      {b.mode === 'fresh' && status && status.running > 0 && (
        <p className="hint">
          {status.running} agent{status.running === 1 ? ' is' : 's are'} using the browser now.
        </p>
      )}
    </>
  );
}
