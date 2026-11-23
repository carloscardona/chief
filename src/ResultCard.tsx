import { ChevronRight } from 'lucide-react';
import type { AgentEvent } from '../shared/types';

/** Chief's result for a project, in the main chat: the project, the gist, and a way in. */
export function ResultCard({ ev, project, onOpen }: { ev: AgentEvent; project: string; onOpen: () => void }) {
  const prefix = `${project}: `;
  const text = (ev.text ?? '').startsWith(prefix) ? (ev.text ?? '').slice(prefix.length) : (ev.text ?? '');
  return (
    <div className="result-card">
      <label>{project}</label>
      <p>{text}</p>
      <button className="notice-link" onClick={onOpen}>
        Open conversation <ChevronRight size={12} />
      </button>
    </div>
  );
}
