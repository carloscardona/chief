import { memo, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Ban,
  Bot,
  Brain,
  CalendarClock,
  CalendarDays,
  Mail,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  Hand,
  FilePen,
  FileText,
  FolderPlus,
  Globe,
  ListChecks,
  MessageSquare,
  Search,
  Split,
  Terminal,
  Wrench,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import type { AgentStatus, Provider, TaskStatus } from '../shared/types';
import { previewKind, splitPaths } from '../shared/preview';

/** A file on the Mac, to open (or save) through Chief: only files in a project folder or Chief's
 *  workspaces, and never keys or passwords; the server checks. */
export const fileUrl = (path: string, download = false) => `/api/files?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`;
/** An absolute (or ~/) path to a file, as agents and Chief write them in `code`. */
export const FILE_PATH = /^(\/|~\/)[^\n`]*[^/\s]\.[A-Za-z0-9]{1,8}$/;

/** Show a file in Chief's preview (FilePreview.tsx listens). */
export const openPreview = (path: string) => window.dispatchEvent(new CustomEvent('chief:preview', { detail: path }));

/** A link to a file: Markdown and text open formatted in Chief; other files (and Cmd-click) open in
 *  the browser as before. */
export function FileLink({ path, className, title, children }: { path: string; className?: string; title?: string; children: ReactNode }) {
  const kind = previewKind(path);
  return (
    <a
      className={className}
      href={fileUrl(path)}
      target="_blank"
      rel="noreferrer"
      title={title}
      onClick={(e) => {
        if (!kind || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        openPreview(path);
      }}
    >
      {children}
    </a>
  );
}

/** Plain text whose full file paths (Markdown, text) open in the preview. */
export function PathText({ text }: { text: string }) {
  return (
    <>
      {splitPaths(text).map((p, i) =>
        'path' in p ? (
          <FileLink key={i} path={p.path} className="md-file-link" title="Open this file">
            {p.path}
          </FileLink>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

const mdComponents = {
  // A Markdown link to a file on the Mac ([the plan](/…/plan.md)) opens it, not a broken page.
  a: ({ node: _n, href, ...p }: any) => {
    const file = typeof href === 'string' ? decodeURI(href.replace(/^file:\/\//, '')) : '';
    if (FILE_PATH.test(file)) return <FileLink path={file} className="md-file-link" title="Open this file" {...p} />;
    return <a {...p} href={href} target="_blank" rel="noreferrer" />;
  },
  // A file path in `code` opens the file.
  code: ({ node: _n, className, children, ...rest }: any) => {
    const t = String(children ?? '');
    if (!className && FILE_PATH.test(t.trim()))
      return (
        <FileLink className="md-file" path={t.trim()} title="Open this file">
          <code {...rest}>{children}</code>
        </FileLink>
      );
    return (
      <code className={className} {...rest}>
        {children}
      </code>
    );
  },
};

export const MD = memo(function MD({ text }: { text: string }) {
  return (
    <div className="md">
      <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>
        {text}
      </Markdown>
    </div>
  );
});

export const providerName: Record<Provider, string> = { claude: 'Claude', codex: 'Codex', local: 'Local', openrouter: 'OpenRouter', stav: 'Stav', opencode: 'OpenCode', mock: 'Demo' };

export function ProviderMark({ provider, withName = false }: { provider: Provider; withName?: boolean }) {
  return (
    <span className={`provider provider-${provider}`} title={providerName[provider]}>
      <i />
      {withName && providerName[provider]}
    </span>
  );
}

const statusLabel: Record<AgentStatus, string> = {
  queued: 'Queued',
  running: 'Working',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

export function StatusPill({ status }: { status: AgentStatus }) {
  return (
    <span className={`pill pill-${status}`}>
      <i />
      {statusLabel[status]}
    </span>
  );
}

export function TaskIcon({ status, needsYou }: { status: TaskStatus; needsYou?: boolean }) {
  if (status === 'done') return <CheckCircle2 size={16} className="t-done" />;
  if (status === 'in_progress') return <CircleDot size={16} className="t-progress" />;
  // Blocked on something only you can do: a hand, not the red "stopped" sign.
  if (status === 'blocked' && needsYou) return <Hand size={16} className="t-you" />;
  if (status === 'blocked') return <Ban size={16} className="t-blocked" />;
  return <CircleDashed size={16} className="t-todo" />;
}

export function toolIcon(name: string): LucideIcon {
  if (name.startsWith('mcp__chief__')) {
    const t = name.slice(12);
    if (t === 'spawn_agent') return Bot;
    if (t === 'message_agent') return MessageSquare;
    if (t === 'stop_agent') return XCircle;
    if (t === 'create_project' || t === 'update_project') return FolderPlus;
    if (t === 'remember') return Brain;
    if (t.includes('schedule')) return CalendarClock;
    return ListChecks;
  }
  if (name === 'mcp__web__fetch_url' || name === 'mcp__web__search_web') return Globe;
  if (name.startsWith('mcp__claude_ai_Gmail__')) return Mail;
  if (name.startsWith('mcp__claude_ai_Google_Calendar__')) return CalendarDays;
  switch (name) {
    case 'Bash':
    case 'shell':
      return Terminal;
    case 'Read':
      return FileText;
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'file_change':
      return FilePen;
    case 'Glob':
    case 'Grep':
      return Search;
    case 'WebSearch':
    case 'WebFetch':
    case 'web_search':
      return Globe;
    case 'Agent':
    case 'Task':
      return Split;
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return ListChecks;
    default:
      return Wrench;
  }
}

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <path d="M16 7l2.2 6.8L25 16l-6.8 2.2L16 25l-2.2-6.8L7 16l6.8-2.2z" fill="var(--accent-ink)" />
    </svg>
  );
}

/** The sidebar's "Errands" view: agents with no project. Stands in for a project id. */
export const ERRANDS = 'errands';
/** Whether something with this project id belongs to the selected view (null = Everything). */
export const inView = (pid: string | undefined, view: string | null) => (!view ? true : view === ERRANDS ? !pid : pid === view);
/** Errand agents that have finished one way or another, so they can be cleared. */
export const finishedErrand = (a: { role: string; projectId?: string; status: string }) => a.role === 'worker' && !a.projectId && ['done', 'failed', 'stopped'].includes(a.status);

/** A labelled setting. */
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function Seg({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="seg">
      {options.map(([v, label]) => (
        <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}
