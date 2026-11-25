import { useEffect, useState } from 'react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { Field, Seg } from './bits';

interface Status {
  chrome: boolean;
  problem: string | null;
  running: number;
  tokenSet: boolean;
}
type Browser = Settings['browser'];

const EXTENSION = 'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm';

/** Settings › Browser: whether Chief may give agents a web browser, and which one. */
export function BrowserSettings({ app }: { app: AppState }) {
  const b: Browser = app.settings.browser ?? { mode: 'off', headed: false, profile: '', connect: 'token' };
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState(b.profile);
  const [token, setToken] = useState('');

  const load = () =>
    fetch('/api/browser')
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => {});
  useEffect(() => {
    load();
  }, [b.mode, b.profile, b.connect, app.settings.approvals]);
  useEffect(() => setProfile(b.profile), [b.profile]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await fn();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    }
    setBusy(false);
    load();
  };
  const save = (patch: Partial<Browser>) => run(() => api('POST', '/settings', { browser: { ...b, ...patch } }));
  const saveToken = () =>
    run(async () => {
      await api('POST', '/browser/token', { token });
      setToken('');
      setNote('Token saved.');
    });
  const test = () =>
    run(async () => {
      if (profile !== b.profile) await api('POST', '/settings', { browser: { ...b, profile } });
      const r = await api('POST', '/browser/test');
      setNote(r.message ?? 'Connected.');
    });

  const why = b.mode !== 'off' && !app.mock && status?.problem ? status.problem : '';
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
          onChange={(v) => v !== b.mode && !busy && save({ mode: v as Browser['mode'] })}
          options={[
            ['off', 'Off'],
            ['fresh', 'Fresh browser'],
            ['chrome', 'Your Chrome'],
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

      {b.mode === 'chrome' && (
        <div className="browser-chrome">
          <p className="hint">
            Agents work in your own Chrome, <b>signed in as you</b>: what they click or send there is really done. Use a separate Chrome profile with only the sites you want agents to use signed in,
            rather than your main one.
          </p>
          <ol className="hint browser-steps">
            <li>
              In that profile, install{' '}
              <a href={EXTENSION} target="_blank" rel="noreferrer">
                Playwright Extension
              </a>{' '}
              by Microsoft. Look-alikes such as “Playwright CRX” won’t work.
            </li>
            <li>
              In that profile, open <code>chrome://version</code> and copy the last part of <b>Profile Path</b> (for example “Profile 12”).
            </li>
          </ol>
          <Field label="Chrome profile">
            <div className="browser-row">
              <input value={profile} placeholder="Profile 12" onChange={(e) => setProfile(e.target.value)} />
              <button className="btn small" disabled={busy || profile === b.profile} onClick={() => save({ profile })}>
                Save
              </button>
            </div>
          </Field>
          <Field label="Connecting">
            <Seg
              value={b.connect}
              onChange={(v) => !busy && save({ connect: v as Browser['connect'] })}
              options={[
                ['token', 'Without asking'],
                ['ask', 'Ask in Chrome each time'],
              ]}
            />
          </Field>
          {b.connect === 'token' ? (
            <Field label="Extension token">
              <div className="browser-row">
                <input
                  type="password"
                  value={token}
                  placeholder={status?.tokenSet ? 'Saved (paste a new one to replace it)' : 'From the extension’s Manage clients page'}
                  onChange={(e) => setToken(e.target.value)}
                />
                <button className="btn small" disabled={busy || !token.trim()} onClick={saveToken}>
                  Save
                </button>
              </div>
            </Field>
          ) : (
            <p className="hint">Each time an agent starts using the browser, Chrome shows a page where you allow it.</p>
          )}
          <div className="checkin-status">
            <button className="btn small" disabled={busy || app.mock} onClick={test}>
              {busy ? 'Working…' : 'Test'}
            </button>
          </div>
          <p className="hint">If Chrome shows “is blocked”, the extension isn’t installed or turned on in that profile. While an agent works, its tab comes to the front.</p>
        </div>
      )}

      {note && <p className="hint">{note}</p>}
      {error && <p className="hint sk-error">{error}</p>}
      {why && <p className="hint sk-error">{why}</p>}
      {app.mock && <p className="hint">The demo can’t run a browser, so this only shows the setting.</p>}
      {status && !status.chrome && !app.mock && <p className="hint sk-error">It uses Google Chrome, which isn’t installed on this Mac.</p>}

      <h3>How it works</h3>
      {b.mode === 'chrome' ? (
        <ul className="hint browser-rules">
          <li>
            <b>Each website asks you</b> before an agent first sees it in a job, and again before it first clicks or types there. A link or redirect to a new site asks too; if you decline, Chief
            closes that tab and the agent never gets the page.
          </li>
          <li>
            <b>Password or card fields</b> and <b>uploads</b> ask every time. There’s no “always allow” in your Chrome.
          </li>
          <li>Each agent’s tabs are in their own tab group, and close when its turn ends. It can’t see your other tabs.</li>
          <li>
            <b>Never:</b> pages on this Mac or your home network (Chief’s own window among them), running code in the page, or reading cookies. Agents are told never to send, buy, delete or change
            settings unless you asked for exactly that.
          </li>
          <li>Only Chief decides when an agent gets the browser, never a bot. Codex agents don’t get it. At most two agents use it at once.</li>
        </ul>
      ) : (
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
            <b>Never:</b> pages on this Mac or your home network (Chief’s own window among them), running code in the page, or reading cookies. Agents are told never to sign in, pay or solve a
            CAPTCHA.
          </li>
          <li>Only Chief decides when an agent gets the browser, never a bot. Codex agents don’t get it. At most two agents use it at once.</li>
        </ul>
      )}
      {b.mode !== 'off' && status && status.running > 0 && (
        <p className="hint">
          {status.running} agent{status.running === 1 ? ' is' : 's are'} using the browser now.
        </p>
      )}
    </>
  );
}
