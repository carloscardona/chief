import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AgentEvent, AppState } from '../shared/types';

interface Store {
  app: AppState | null;
  events: Record<string, AgentEvent[]>;
  /** Text the agent is typing right now, before the full message lands. */
  streaming: Record<string, string>;
  connected: boolean;
  /** The server won't answer this page without its key (server/uiKey.ts). pair: a device that can
   *  pair with a code from the Mac. */
  locked: { pair: boolean } | null;
}

let store: Store = { app: null, events: {}, streaming: {}, connected: false, locked: null };
const subs = new Set<() => void>();
const set = (patch: Partial<Store>) => {
  store = { ...store, ...patch };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

export function useStore<T>(select: (s: Store) => T): T {
  return useSyncExternalStore(subscribe, () => select(store));
}

const merge = (fetched: AgentEvent[], live: AgentEvent[]) => {
  const seen = new Set(fetched.map((e) => e.id));
  return [...fetched, ...live.filter((e) => !seen.has(e.id))];
};

export async function loadEvents(agentId: string) {
  if (!store.events[agentId]) set({ events: { ...store.events, [agentId]: [] } });
  const res = await fetch(`/api/agents/${agentId}/events`);
  const fetched: AgentEvent[] = await res.json();
  set({ events: { ...store.events, [agentId]: merge(fetched, store.events[agentId] ?? []) } });
}

let started = false;
export function connect() {
  if (started) return;
  started = true;
  const es = new EventSource('/api/stream');
  es.onopen = () => {
    set({ connected: true });
    // Anything we were showing may have moved on while disconnected.
    for (const id of new Set(['pm', ...Object.keys(store.events)])) loadEvents(id);
  };
  es.onerror = () => {
    set({ connected: false });
    void checkLocked();
  };
  void checkLocked();
  es.addEventListener('state', (m) => set({ app: JSON.parse((m as MessageEvent).data) }));
  es.addEventListener('event', (m) => {
    const ev: AgentEvent = JSON.parse((m as MessageEvent).data);
    const patch: Partial<Store> = {};
    const list = store.events[ev.agentId];
    if (list && !list.some((e) => e.id === ev.id)) patch.events = { ...store.events, [ev.agentId]: [...list, ev] };
    if (ev.kind !== 'tool_result' && store.streaming[ev.agentId]) patch.streaming = { ...store.streaming, [ev.agentId]: '' };
    set(patch);
  });
  es.addEventListener('delta', (m) => {
    const d = JSON.parse((m as MessageEvent).data);
    set({ streaming: { ...store.streaming, [d.agentId]: (store.streaming[d.agentId] ?? '') + d.text } });
  });
  es.addEventListener('reset', (m) => {
    const { agentId } = JSON.parse((m as MessageEvent).data);
    set({ events: { ...store.events, [agentId]: [] }, streaming: { ...store.streaming, [agentId]: '' } });
  });
}

/** Whether the server turned this page away for want of a key (after a restart, say). */
async function checkLocked() {
  try {
    const res = await fetch('/api/state', { method: 'HEAD' });
    if (res.status === 401) {
      const why = await fetch('/api/state')
        .then((r) => r.json())
        .catch(() => ({}));
      set({ locked: { pair: !!why.pair } });
    } else if (res.ok && store.locked) set({ locked: null });
  } catch {
    /* Chief is restarting */
  }
}

export async function api(method: 'POST' | 'DELETE', path: string, body?: unknown) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data;
}

/** Re-render on an interval while `active`, for live elapsed timers. */
export function useNow(active: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [active, every]);
  return now;
}

/** Upload one attached file to the conversation's uploads folder, with progress (0–1). Returns
 *  what the server saved; /api/chat then names it. */
export function upload(file: File, thread: string, onProgress: (p: number) => void): Promise<import('../shared/types').Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/uploads?thread=${encodeURIComponent(thread)}&name=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('X-Chief-Upload', '1');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let data: any = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && data.name) resolve(data);
      else if (xhr.status === 404 || xhr.status === 415) reject(new Error('Restart Chief to use file uploads.'));
      else reject(new Error(data.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('The upload didn’t come through. Try again.'));
    xhr.send(file);
  });
}
