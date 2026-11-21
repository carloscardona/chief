import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { BellRing, Copy, Monitor, ShieldQuestion, Smartphone, Trash2 } from 'lucide-react';
import type { AppState, Settings } from '../shared/types';
import { api } from './store';
import { currentSubscription, disablePush, enablePush, pushState } from './phone';

const PHONE_NOTIFY: { id: Settings['phoneNotifications']; title: string; body: string }[] = [
  { id: 'scheduled', title: 'Scheduled', body: 'Reminders, briefings, and what Chief reports after a scheduled run or follow-up.' },
  { id: 'all', title: 'Everything', body: 'Also whenever Chief reports on agents that finished.' },
  { id: 'off', title: 'Off', body: 'No phone notifications.' },
];

export function PhoneSettings({
  app,
  phoneNotifications,
  onPhoneNotifications,
}: {
  app: AppState;
  phoneNotifications: AppState['settings']['phoneNotifications'];
  onPhoneNotifications: (v: AppState['settings']['phoneNotifications']) => void;
}) {
  const r = app.remote;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [qr, setQr] = useState('');
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const here = pushState();
  const onPhoneAddress = !!r.host && location.hostname === r.host;

  useEffect(() => {
    currentSubscription().then(
      (s) => setSubscribed(!!s && app.pushDevices.length > 0),
      () => setSubscribed(false),
    );
  }, [app.pushDevices.length]);

  useEffect(() => {
    if (!r.serving || !r.url) return setQr('');
    QRCode.toDataURL(r.url, { margin: 1, width: 360, color: { dark: '#111114', light: '#ffffff' } }).then(setQr, () => setQr(''));
  }, [r.serving, r.url]);

  const act = async (label: string, fn: () => Promise<unknown>, done = '') => {
    setBusy(label);
    setError('');
    setNote('');
    try {
      await fn();
      if (done) setNote(done);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy('');
    }
  };

  return (
    <>
      <h3>Phone</h3>
      {!r.running || !r.host ? (
        <p className="hint">{r.detail === 'checking…' ? 'Checking Tailscale…' : r.detail} Chief reaches your phone through Tailscale.</p>
      ) : !r.https ? (
        <p className="hint">
          Turn on HTTPS for your Tailscale network: in the Tailscale admin console, open <b>DNS</b>, then <b>Enable HTTPS</b> under HTTPS Certificates. Then come back here.{' '}
          <button className="link" onClick={() => act('check', () => api('POST', '/remote/refresh'))}>
            Check again
          </button>
        </p>
      ) : !r.serving ? (
        <div className="phone-off">
          <p className="hint">
            Make Chief reachable at <code>{r.url}</code>. Only devices signed in to your own Tailscale account can open it; it isn’t on the public internet.
          </p>
          <button className="btn primary" disabled={!!busy} onClick={() => act('on', () => api('POST', '/remote', { on: true }))}>
            <Smartphone size={14} /> {busy === 'on' ? 'Turning on…' : 'Turn on phone access'}
          </button>
        </div>
      ) : (
        <div className="phone-on">
          {qr && !onPhoneAddress && <img className="phone-qr" src={qr} alt="QR code for Chief’s Tailscale address" />}
          <div className="phone-steps">
            <p className="phone-url">
              <code>{r.url}</code>
              <button className="icon-btn ghost" title="Copy" onClick={() => navigator.clipboard?.writeText(r.url).then(() => setNote('Copied.'))}>
                <Copy size={13} />
              </button>
            </p>
            {!onPhoneAddress && (
              <ol>
                <li>On your iPhone, make sure Tailscale is connected.</li>
                <li>Scan the code with the Camera app, or type the address in Safari.</li>
                <li>
                  Tap <b>Share</b>, then <b>Add to Home Screen</b>.
                </li>
                <li>
                  Open Chief from the home screen, then <b>Settings › Phone › Turn on notifications</b>.
                </li>
              </ol>
            )}
            <button
              className="link"
              disabled={!!busy}
              onClick={() => confirm('Stop serving Chief on your Tailscale address? Phones lose access until you turn it back on.') && act('off', () => api('POST', '/remote', { on: false }))}
            >
              Turn off phone access
            </button>
          </div>
        </div>
      )}

      {r.serving && <Devices app={app} />}

      {here !== 'unsupported' && (
        <div className="phone-device">
          <BellRing size={15} />
          <div className="grow">
            <b>Notifications on this device</b>
            <span>
              {here === 'needs-home-screen'
                ? 'Add Chief to your home screen first (Share › Add to Home Screen), then open it from there.'
                : here === 'blocked'
                  ? 'Blocked. Allow notifications for Chief in the device’s Settings › Notifications.'
                  : subscribed
                    ? 'On. Chief can reach this device.'
                    : 'Off.'}
            </span>
          </div>
          {here === 'ready' &&
            (subscribed ? (
              <button
                className="btn ghost small"
                disabled={!!busy}
                onClick={() =>
                  act('offdev', async () => {
                    await disablePush();
                    setSubscribed(false);
                  })
                }
              >
                Turn off
              </button>
            ) : (
              <button
                className="btn primary small"
                disabled={!!busy}
                onClick={() =>
                  act(
                    'ondev',
                    async () => {
                      await enablePush();
                      setSubscribed(true);
                    },
                    'Notifications are on. Send a test to check.',
                  )
                }
              >
                {busy === 'ondev' ? 'Turning on…' : 'Turn on notifications'}
              </button>
            ))}
        </div>
      )}

      {app.pushDevices.length > 0 && (
        <>
          <ul className="memory devices">
            {app.pushDevices.map((d) => (
              <li key={d.id}>
                <Smartphone size={14} />
                <span>
                  {d.name} <small>since {new Date(d.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</small>
                </span>
                <button className="icon-btn ghost" title="Stop notifying this device" onClick={() => api('DELETE', `/push/devices/${d.id}`)}>
                  <Trash2 size={13} />
                </button>
              </li>
            ))}
          </ul>
          <button className="btn ghost small" disabled={!!busy} onClick={() => act('test', () => api('POST', '/push/test'), 'Test sent. It should arrive within a few seconds.')}>
            Send a test notification
          </button>
          <div className="choices phone-choices">
            {PHONE_NOTIFY.map((n) => (
              <button key={n.id} className={`choice ${phoneNotifications === n.id ? 'on' : ''}`} onClick={() => onPhoneNotifications(n.id)}>
                <b>{n.title}</b>
                <span>{n.body}</span>
              </button>
            ))}
          </div>
        </>
      )}
      {(error || note) && <p className={`hint ${error ? 'err' : ''}`}>{error || note}</p>}
    </>
  );
}

/** Which devices on your Tailscale account may open Chief. */
function Devices({ app }: { app: AppState }) {
  const s = app.settings;
  const act = (id: string, action: 'allow' | 'remove' | 'dismiss') => api('POST', `/devices/${encodeURIComponent(id)}`, { action });
  const ago = (t?: number) => (t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');
  return (
    <div className="devices-box">
      <b className="devices-title">Devices that can open Chief</b>
      <ul className="memory devices">
        <li>
          <Monitor size={14} />
          <span>
            This Mac <small>always</small>
          </span>
        </li>
        {s.trustedDevices.map((d) => (
          <li key={d.id}>
            {/ios|android/i.test(d.os) ? <Smartphone size={14} /> : <Monitor size={14} />}
            <span>
              {d.name}{' '}
              <small>
                {d.os} · last used {ago(d.lastSeen)}
              </small>
            </span>
            <button className="icon-btn ghost" title="Remove access" onClick={() => confirm(`Stop ${d.name} from opening Chief?`) && act(d.id, 'remove')}>
              <Trash2 size={13} />
            </button>
          </li>
        ))}
      </ul>
      {app.deviceRequests.length > 0 && (
        <>
          <b className="devices-title ask">Asking for access</b>
          <ul className="memory devices">
            {app.deviceRequests.map((d) => (
              <li key={d.id}>
                <ShieldQuestion size={14} />
                <span>
                  {d.name}{' '}
                  <small>
                    {d.os || 'unknown'} · tried {ago(d.lastSeen)}
                  </small>
                </span>
                <button className="btn ghost small" onClick={() => act(d.id, 'dismiss')}>
                  Ignore
                </button>
                <button className="btn primary small" onClick={() => confirm(`Allow ${d.name} to open and control Chief? Only do this for your own phone, tablet or computer.`) && act(d.id, 'allow')}>
                  Allow
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="hint">Other devices on your Tailscale account, such as servers or bots, are refused until you allow them here.</p>
    </div>
  );
}
