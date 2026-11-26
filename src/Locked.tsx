import { useState } from 'react';
import { Lock } from 'lucide-react';
import { Logo } from './bits';

/** The server turned this page away: it doesn't have this launch's key (server/uiKey.ts). On this
 *  Mac, Chief opens from the Mac app (or the link it printed); a phone pairs once with a code. */
export function Locked({ pair }: { pair: boolean }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      const res = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? `Pairing failed (${res.status})`);
      location.reload();
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  return (
    <div className="locked">
      <Logo />
      {pair ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <h2>Pair this device</h2>
          <p>On your Mac, open Chief and go to Settings › Phone › Devices. Type the code shown next to this device.</p>
          <input autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" autoCapitalize="characters" autoComplete="one-time-code" />
          <button className="btn primary" disabled={busy || code.replace(/\W/g, '').length < 8}>
            {busy ? 'Pairing…' : 'Pair'}
          </button>
          {err && <p className="hint warn">{err}</p>}
        </form>
      ) : (
        <div>
          <h2>
            <Lock size={16} /> Open Chief from the Mac app
          </h2>
          <p>Chief only answers the Mac app, or the link it printed when it started, so other programs on this Mac can’t use it. If Chief just restarted, open it again from there.</p>
        </div>
      )}
    </div>
  );
}
