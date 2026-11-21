import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Circle, ExternalLink, RefreshCw, Smartphone } from 'lucide-react';
import type { AppState } from '../shared/types';
import { api } from './store';

const LINKS = {
  mac: 'https://tailscale.com/download/mac',
  dns: 'https://login.tailscale.com/admin/dns',
  phone: 'https://tailscale.com/download',
};

/** Phone access, step by step: Tailscale on this Mac, signed in, HTTPS on, Chief reachable, then
 *  the phone. Each step shows a check when it's done, or what to do (with a link) when it isn't.
 *  Chief looks again every few seconds until phone access is on. */
export function PhoneChecklist({ app }: { app: AppState }) {
  const r = app.remote;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [qr, setQr] = useState('');
  const tagged = /tagged/i.test(r.detail);
  const steps = [r.installed, r.running && !!r.host && !tagged, r.https, r.serving];
  const current = steps.findIndex((s) => !s);

  const refresh = () => api('POST', '/remote/refresh').catch(() => {});
  useEffect(() => {
    if (r.serving) return;
    const t = setInterval(refresh, 5000);
    return () => clearInterval(t);
  }, [r.serving]);
  useEffect(() => {
    if (!r.serving || !r.url) return setQr('');
    QRCode.toDataURL(r.url, { margin: 1, width: 300, color: { dark: '#111114', light: '#ffffff' } }).then(setQr, () => setQr(''));
  }, [r.serving, r.url]);

  const turnOn = async () => {
    setBusy(true);
    setErr('');
    try {
      await api('POST', '/remote', { on: true });
    } catch (e: any) {
      setErr(e.message);
    }
    setBusy(false);
  };

  const Step = ({ i, title, children }: { i: number; title: string; children?: React.ReactNode }) => {
    const done = steps[i] ?? false;
    const now = i === current || (current === -1 && i === steps.length);
    return (
      <li className={`pstep ${done ? 'done' : now ? 'now' : 'later'}`}>
        <span className="pstep-mark">{done ? <Check size={13} /> : <Circle size={13} />}</span>
        <div>
          <b>{title}</b>
          {!done && now && children}
        </div>
      </li>
    );
  };
  const link = (href: string, text: string) => (
    <a href={href} target="_blank" rel="noreferrer">
      {text} <ExternalLink size={11} />
    </a>
  );

  return (
    <div className="phone-checklist">
      <ol>
        <Step i={0} title="Tailscale on this Mac">
          <p className="hint">Tailscale is a free, private network between your own devices. Install it on this Mac. {link(LINKS.mac, 'Download Tailscale')}</p>
        </Step>
        <Step i={1} title="Signed in to Tailscale">
          <p className="hint">
            {tagged ? r.detail : 'Open Tailscale (in the menu bar) and sign in, or create a free account with Google, Apple, Microsoft or GitHub. Use the same account on your phone.'}
          </p>
        </Step>
        <Step i={2} title="HTTPS turned on for your Tailscale network">
          <p className="hint">
            One switch in Tailscale’s admin page: open <b>DNS</b>, then <b>Enable HTTPS</b> under HTTPS Certificates. {link(LINKS.dns, 'Open the DNS page')}
          </p>
        </Step>
        <Step i={3} title="Phone access on">
          <p className="hint">
            Chief becomes reachable at <code>{r.url}</code>, only from devices signed in to your own Tailscale account. It isn’t on the public internet.
          </p>
          <button className="btn small primary" disabled={busy} onClick={turnOn}>
            <Smartphone size={13} /> {busy ? 'Turning on…' : 'Turn on phone access'}
          </button>
        </Step>
        <Step i={4} title="Your phone">
          <div className="pstep-phone">
            {qr && <img className="phone-qr" src={qr} alt="QR code for Chief’s Tailscale address" />}
            <ol className="hint">
              <li>Install Tailscale on your phone and sign in with the same account. {link(LINKS.phone, 'Get Tailscale')}</li>
              <li>Scan this code with the camera, or open {r.url} in Safari.</li>
              <li>
                Tap <b>Share › Add to Home Screen</b>, open Chief from there, and turn on notifications in its Settings.
              </li>
            </ol>
          </div>
        </Step>
      </ol>
      {current !== -1 && (
        <button className="btn ghost small" onClick={refresh}>
          <RefreshCw size={12} /> Look again
        </button>
      )}
      {err && <p className="hint err">{err}</p>}
    </div>
  );
}
