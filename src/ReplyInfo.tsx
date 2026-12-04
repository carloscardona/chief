import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { AgentEvent, Provider } from '../shared/types';
import { fmtUsd } from '../shared/spending';
import { providerName } from './bits';

type Reply = NonNullable<AgentEvent['reply']>;

/** The quiet line under one of Chief's replies: who answered, how many actions it took, what it cost. */
export function ReplyLine({ reply, error, onTold }: { reply: Reply; error?: boolean; onTold?: () => void }) {
  const bits = [
    `${providerName[reply.provider] ?? reply.provider}${reply.model ? ` · ${reply.model}` : ''}`,
    reply.steps ? `${reply.steps} action${reply.steps > 1 ? 's' : ''}` : 'answered directly',
    ...(reply.costUsd ? [fmtUsd(reply.costUsd)] : []),
  ];
  return (
    <div className={`reply-line${error ? ' err' : ''}`} title={error ? 'This turn didn’t finish' : 'Who answered this reply'}>
      <span>
        {error ? 'Didn’t finish · ' : ''}
        {bits.join(' · ')}
      </span>
      {onTold && (
        <button className="reply-told" onClick={onTold}>
          What Chief was told
        </button>
      )}
    </div>
  );
}

interface Told {
  at: number;
  provider: Provider;
  model?: string;
  system: string;
  prompt: string;
}

/** Read-only: the instructions and message Chief was sent for the last turn in this conversation. */
export function ToldModal({ thread, onClose }: { thread: string; onClose: () => void }) {
  const [told, setTold] = useState<Told | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`/api/pm/told?thread=${encodeURIComponent(thread)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Couldn’t load it (${r.status})`))))
      .then((d) => setTold(d.told ?? null))
      .catch((e) => setError(e.message));
  }, [thread]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <>
      <div className="scrim strong" onClick={onClose} />
      <section className="modal told" role="dialog" aria-label="What Chief was told">
        <header>
          <h2>What Chief was told</h2>
          <button className="icon-btn ghost" onClick={onClose} aria-label="Close">
            <X size={17} />
          </button>
        </header>
        <div className="modal-body">
          {error ? (
            <p className="hint">{error}</p>
          ) : told === undefined ? (
            <p className="hint">Loading…</p>
          ) : told === null ? (
            <p className="hint">Nothing to show yet. Chief keeps the last turn of each conversation until it restarts; send a message and look again.</p>
          ) : (
            <>
              <p className="hint">
                The last turn in this conversation, {new Date(told.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, sent to {providerName[told.provider] ?? told.provider}
                {told.model ? ` (${told.model})` : ''}. Keys and tokens are hidden.
              </p>
              <h3>Its message, with what Chief knew at the time</h3>
              <pre className="told-text">{told.prompt}</pre>
              <h3>Its standing instructions</h3>
              <pre className="told-text">{told.system}</pre>
            </>
          )}
        </div>
      </section>
    </>
  );
}
