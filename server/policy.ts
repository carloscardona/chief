// What needs Carlos's yes. Claude Code's own judgement (Balanced/auto mode) still decides
// everything else; these rules are the "always ask me" list on top, because auto mode runs
// whatever a brief tells it to, including pushes, uploads and deletes outside the project.
import os from 'node:os';
import path from 'node:path';

export interface Verdict {
  ask: boolean;
  /** Plain reason shown to the user, e.g. "Pushes code to a remote". */
  reason: string;
  /** One line describing the action: "Run: git push origin main". */
  summary: string;
}

const HOME = os.homedir();
const SENSITIVE = ['.ssh', '.aws', '.gnupg', '.config', '.kube', '.docker', '.netrc', '.npmrc', '.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.gitconfig', 'Library'].map((p) => path.join(HOME, p));

/** Risky shell commands. Each pattern is matched against the whole command line. */
const BASH_RULES: [RegExp, string][] = [
  [/\bsudo\b|\bdoas\b/, 'Runs a command as administrator'],
  [/\bgit\s+push\b/, 'Pushes code to a remote repository'],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s+\.|restore\s+\.|branch\s+-D|push\s+.*--force|stash\s+(drop|clear))\b/, 'Throws away git history or uncommitted work'],
  [/\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+push\b/, 'Publishes a package or image'],
  [/\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(create|delete|edit)|issue\s+(create|close|comment)|api\b.*-X\s*(POST|PUT|PATCH|DELETE))/i, 'Changes something on GitHub'],
  [/\b(brew|port)\s+(install|uninstall|upgrade|tap)\b|\bnpm\s+(i|install)\s+(-g|--global)\b|\bpipx?\s+install\b|\bgem\s+install\b|\bcargo\s+install\b|\bsoftwareupdate\b|\binstaller\s+-pkg\b/, 'Installs or removes software on the Mac'],
  [/\b(curl|wget)\b[^|]*\|\s*(ba|z)?sh\b|\bbash\s+<\(\s*curl/, 'Downloads and runs a script'],
  [/\bcurl\b.*(\s-X\s*(POST|PUT|PATCH|DELETE)|\s(-d|--data[\w-]*|-F|--form|-T|--upload-file|--json)\b)|\bwget\b.*--post-(data|file)/i, 'Sends data to a website'],
  [/\b(ssh|scp|sftp|rsync)\b.*[\w.-]+@?[\w.-]+:/, 'Connects to another computer'],
  [/\bssh\s+\S/, 'Connects to another computer'],
  [/\b(mail|sendmail|mutt|msmtp)\b/, 'Sends email'],
  [/\bosascript\b/, 'Controls other Mac apps'],
  [/\b(launchctl|crontab|defaults\s+write|scutil|networksetup|pmset|systemsetup|csrutil|spctl|tccutil|dscl)\b/, 'Changes Mac system settings or background jobs'],
  [/\bsecurity\s+(find|dump|delete|add|import|export|unlock)/, 'Reads or changes the keychain'],
  [/\b(kill|pkill|killall)\b/, 'Stops other programs'],
  [/\bdiskutil\b|\bdd\s+if=|\bmkfs\b/, 'Changes disks'],
  [/\bchmod\s+-R\b|\bchown\b/, 'Changes file permissions'],
  [/\bopen\s+(-a\s+\S+|https?:)/, 'Opens an app or web page'],
];

/** Commands that only look at things, for Careful mode, where every command would otherwise need a yes. */
const READ_ONLY = /^(ls|pwd|cat|head|tail|wc|grep|rg|ag|find|which|file|stat|du|df|echo|printf|date|whoami|env|tree|sort|uniq|cut|diff|jq|basename|dirname|realpath|git\s+(status|diff|log|show|branch|remote\s+-v|rev-parse|ls-files)|node\s+--version|python3?\s+--version|npm\s+(ls|view|--version))\b/;

const within = (p: string, dir: string) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

function expand(p: string, cwd: string) {
  const s = String(p ?? '').replace(/^~(?=$|\/)/, HOME);
  return path.resolve(cwd, s);
}

/** Paths a delete touches that are outside the project, or anything broad (/, ~, *). */
function riskyDelete(cmd: string, cwd: string): boolean {
  for (const m of cmd.matchAll(/\b(rm|rmdir|unlink|trash|shred)\b([^;&|]*)/g)) {
    const args = m[2].trim().split(/\s+/).filter((a) => a && !a.startsWith('-'));
    if (!args.length) continue;
    for (const a of args) {
      if (/^(\/|~|\$HOME|\.\.|\*)$/.test(a) || a.includes('$') || a.includes('`')) return true;
      if (!within(expand(a, cwd), cwd)) return true;
    }
  }
  return /\bfind\b.*\s-delete\b|\bfind\b.*-exec\s+rm\b/.test(cmd) && !/^find\s+\.\s/.test(cmd.trim());
}

/** Redirects and copies that write outside the project. */
function writesOutside(cmd: string, cwd: string): string | null {
  const targets = [...cmd.matchAll(/(?:>{1,2}|\btee\s+(?:-a\s+)?)\s*([^\s;&|]+)/g)].map((m) => m[1]);
  for (const m of cmd.matchAll(/\b(cp|mv|ln|install)\b([^;&|]*)/g)) {
    const args = m[2].trim().split(/\s+/).filter((a) => a && !a.startsWith('-'));
    if (args.length >= 2) targets.push(args[args.length - 1]);
  }
  for (const t of targets) {
    if (/^\/dev\/(null|stdout|stderr)$|^&\d$/.test(t)) continue;
    const abs = expand(t, cwd);
    if (!within(abs, cwd)) return abs;
  }
  return null;
}

const oneLine = (s: string, n = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** For a long command, the part around what made it risky, so the summary shows it. */
function focus(cmd: string, at: number): string {
  const one = cmd.replace(/\s+/g, ' ').trim();
  if (one.length <= 160) return `Run: ${one}`;
  // Start at the beginning of the chained command that contains the match.
  const flat = cmd.replace(/\s+/g, ' ');
  let start = Math.max(flat.lastIndexOf('&&', at), flat.lastIndexOf(';', at), flat.lastIndexOf('||', at), flat.lastIndexOf('|', at));
  start = start < 0 ? 0 : start + (flat.startsWith('&&', start) || flat.startsWith('||', start) ? 2 : 1);
  const part = flat.slice(start).trim();
  return `Run: ${start > 0 ? '… ' : ''}${part.length > 150 ? part.slice(0, 149) + '…' : part}`;
}

const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : String(v ?? ''));

/** Email and calendar actions that need a yes, described the way you'd say them. */
function connectorAction(tool: string, i: any): { summary: string; reason: string } | null {
  const m = /^mcp__claude_ai_(Gmail|Google_Calendar)__(\w+)$/.exec(tool);
  if (!m) return null;
  const t = m[2];
  const when = (s: unknown) => String(s ?? '').replace('T', ' ').slice(0, 16);
  switch (t) {
    case 'send_message':
      return i?.draftId
        ? { summary: `Send the Gmail draft ${i.draftId}`, reason: 'Sends an email from your Gmail' }
        : { summary: `Send email to ${list(i?.to)}${i?.cc?.length ? ` (cc ${list(i.cc)})` : ''}: “${i?.subject ?? ''}”`, reason: 'Sends an email from your Gmail' };
    case 'reply':
      return { summary: `Reply${i?.replyAll ? ' all' : ''}${i?.to?.length ? ` to ${list(i.to)}` : ''} to message ${i?.messageId ?? ''}`, reason: 'Sends an email from your Gmail' };
    case 'forward':
      return { summary: `Forward message ${i?.messageId ?? ''} to ${list(i?.to)}`, reason: 'Sends an email from your Gmail' };
    case 'create_event':
      return {
        summary: `Add “${i?.summary ?? ''}” on ${when(i?.startTime)}${i?.attendees?.length ? `, inviting ${i.attendees.map((a: any) => a.email).join(', ')}` : ''}`,
        reason: i?.attendees?.length ? 'Adds an event to your calendar and emails the guests' : 'Adds an event to your Google Calendar',
      };
    case 'update_event':
      return { summary: `Change event ${i?.eventId ?? ''}${i?.startTime ? ` to ${when(i.startTime)}` : ''}${i?.summary ? ` (“${i.summary}”)` : ''}`, reason: 'Changes an event in your Google Calendar' };
    case 'delete_event':
      return { summary: `Delete event ${i?.eventId ?? ''}`, reason: 'Deletes an event from your Google Calendar' };
    case 'respond_to_event':
      return { summary: `Answer “${i?.responseStatus ?? ''}” to event ${i?.eventId ?? ''}`, reason: 'Replies to an invitation for you' };
    default:
      return null;
  }
}

export function describeAction(tool: string, input: any): string {
  const c = connectorAction(tool, input);
  if (c) return c.summary;
  if (tool === 'Bash') return `Run: ${oneLine(String(input?.command ?? ''))}`;
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return `${tool === 'Write' ? 'Write' : 'Edit'} ${input?.file_path ?? input?.notebook_path ?? ''}`;
  if (tool.startsWith('mcp__')) return `${tool.split('__').slice(1).join(': ').replace(/_/g, ' ')}`;
  return tool;
}

/** Normalized key for "always allow this in this project". */
export function ruleKey(tool: string, input: any): string {
  if (tool === 'Bash') return `Bash:${oneLine(String(input?.command ?? ''), 2000)}`;
  if (input?.file_path || input?.notebook_path) return `${tool}:${path.resolve(String(input.file_path ?? input.notebook_path))}`;
  return tool;
}

/** Chief's own API on this Mac. Agents run as Carlos, so they pass the server's checks like the app
 *  does: a command or script that talks to Chief itself (to approve its own steps, change settings,
 *  read memory) has to wait for his yes. This is a tripwire, not a wall: code that builds the address
 *  in pieces can slip past it. */
const CHIEF_PORT = String(process.env.PORT || 4477);
const LOOPBACK = /(localhost|127\.0\.0\.1|0\.0\.0\.0|::1\b|\[::1\]|::ffff:127\.0\.0\.1)/i;
export function touchesChief(text: string): boolean {
  if (!text) return false;
  if (/\/api\/(approvals|settings|chat|pm|memory|botkey|botwebhook|devices|n8n|notebook|search|models|limits|local)\b/.test(text) && (LOOPBACK.test(text) || new RegExp(`\\b${CHIEF_PORT}\\b`).test(text))) return true;
  return LOOPBACK.test(text) && new RegExp(`(^|[^\\d])${CHIEF_PORT}([^\\d]|$)`).test(text);
}
const writtenText = (input: any): string =>
  [input?.content, input?.new_string, input?.new_source, ...(Array.isArray(input?.edits) ? input.edits.map((e: any) => e?.new_string) : [])].filter((x) => typeof x === 'string').join('\n');

/** Should this action wait for Carlos? `careful` is Careful mode, where only read-only commands run unasked. */
export function check(tool: string, input: any, cwd: string, careful = false): Verdict {
  const summary = describeAction(tool, input);
  const no = { ask: false, reason: '', summary };
  if (['Read', 'Glob', 'Grep', 'LS', 'WebSearch', 'WebFetch', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'Task', 'Agent'].includes(tool)) return no;
  if (tool === 'mcp__web__fetch_url' || tool === 'mcp__web__search_web') return no;
  const c = connectorAction(tool, input);
  if (c) return { ask: true, reason: c.reason, summary: c.summary };
  // Reading email and calendar was granted for the task.
  if (/^mcp__claude_ai_(Gmail|Google_Calendar)__/.test(tool)) return no;

  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const file = expand(input?.file_path ?? input?.notebook_path ?? '', cwd);
    if (SENSITIVE.some((s) => within(file, s))) return { ask: true, reason: 'Changes a private settings or key file', summary };
    if (!within(file, cwd)) return { ask: true, reason: 'Changes a file outside the project folder', summary };
    if (touchesChief(writtenText(input))) return { ask: true, reason: 'Writes code that talks to Chief itself (its approvals, settings or memory)', summary };
    return no;
  }

  if (tool === 'Bash') {
    const cmd = String(input?.command ?? '');
    if (touchesChief(cmd)) return { ask: true, reason: 'Talks to Chief itself (its approvals, settings or memory)', summary };
    for (const [re, reason] of BASH_RULES) {
      const m = re.exec(cmd);
      if (m) return { ask: true, reason, summary: focus(cmd, m.index) };
    }
    if (riskyDelete(cmd, cwd)) return { ask: true, reason: 'Deletes files outside the project folder', summary };
    if (SENSITIVE.some((s) => cmd.includes(s) || cmd.includes(s.replace(HOME, '~')))) return { ask: true, reason: 'Touches a private settings or key file', summary };
    const out = writesOutside(cmd, cwd);
    if (out) return { ask: true, reason: 'Writes a file outside the project folder', summary };
    if (careful && !cmd.split(/&&|\|\||;|\|/).every((part) => READ_ONLY.test(part.trim()))) return { ask: true, reason: 'Careful mode: commands that change things need a yes', summary };
    return no;
  }

  // Anything else that reached the approval step (an unfamiliar tool): ask.
  return { ask: true, reason: 'An action Chief doesn’t recognise', summary };
}
