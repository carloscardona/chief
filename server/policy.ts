// What needs the user's yes. Claude Code's own judgement (Balanced/auto mode) still decides
// everything else; these rules are the "always ask me" list on top, because auto mode runs
// whatever a brief tells it to, including pushes, uploads and deletes outside the project.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shellWords } from './shellWords.ts';

export interface Verdict {
  ask: boolean;
  /** Plain reason shown to the user, e.g. "Pushes code to a remote". */
  reason: string;
  /** One line describing the action: "Run: git push origin main". */
  summary: string;
}

const HOME = os.homedir();
const SENSITIVE = ['.ssh', '.aws', '.gnupg', '.config', '.kube', '.docker', '.netrc', '.npmrc', '.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.gitconfig', 'Library'].map((p) =>
  path.join(HOME, p),
);

/** Risky shell commands. Each pattern is matched against the whole command line. */
const BASH_RULES: [RegExp, string][] = [
  [/\bsudo\b|\bdoas\b/, 'Runs a command as administrator'],
  [/\bgit\s+push\b/, 'Pushes code to a remote repository'],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s+\.|restore\s+\.|branch\s+-D|push\s+.*--force|stash\s+(drop|clear))\b/, 'Throws away git history or uncommitted work'],
  [/\b(npm|pnpm|yarn)\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b|\bgem\s+push\b|\bdocker\s+push\b/, 'Publishes a package or image'],
  [/\bgh\s+(pr\s+(create|merge|close)|release|repo\s+(create|delete|edit)|issue\s+(create|close|comment)|api\b.*-X\s*(POST|PUT|PATCH|DELETE))/i, 'Changes something on GitHub'],
  [
    /\b(brew|port)\s+(install|uninstall|upgrade|tap)\b|\bnpm\s+(i|install)\s+(-g|--global)\b|\bpipx?\s+install\b|\bgem\s+install\b|\bcargo\s+install\b|\bsoftwareupdate\b|\binstaller\s+-pkg\b/,
    'Installs or removes software on the Mac',
  ],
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

// ── Careful mode: commands that only look at things ──────────────────────────
// Everything else needs a yes. Matching a command's name isn't enough (`find . -delete`,
// `sort -o file`, `env rm -rf …`), so each command is checked with its arguments, and anything
// that could write or run something else (a redirect, `$(…)`, backticks, `&`) asks.

/** Safe with any arguments: they only print (or, for sleep, wait). */
const PRINTS_ONLY = new Set([
  'sleep',
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'which',
  'stat',
  'du',
  'df',
  'echo',
  'printf',
  'date',
  'whoami',
  'cut',
  'diff',
  'jq',
  'basename',
  'dirname',
  'realpath',
]);
const GIT_BRANCH_LISTING = /^(-a|-r|-v|-vv|--all|--remotes|--list|--verbose|--show-current|--no-color|--color(=\S+)?)$/;

/** A diff program set in git's settings (this repo's or yours): `git diff`, `log -p` and `show`
 *  run it on every changed file, so they only look when it's switched off or there is none. */
const DIFF_PROGRAM = /^diff\.(external|[^\s]+\.(command|textconv))\s/m;
function diffProgramSet(cwd: string): boolean {
  const r = spawnSync('git', ['config', '--get-regexp', '^diff\\.'], { cwd: fs.existsSync(cwd) ? cwd : HOME, encoding: 'utf8', timeout: 5000 });
  if (r.status === 1) return false; // none set
  return r.status !== 0 || DIFF_PROGRAM.test(r.stdout); // unsure: ask
}

function looksOnly(part: string, cwd: string): boolean {
  // The words as the shell will run them: quotes and backslashes undone (`'-delete'` is -delete).
  const words = shellWords(part);
  if (!words) return false;
  if (!words.length) return true;
  const [first, ...rest] = words;
  const cmd = first.text;
  if (first.dynamic) return false;
  if (PRINTS_ONLY.has(cmd)) return true;
  // For the rest, the arguments matter, so one the shell could still change (`$X`, `-de*`) asks.
  if (rest.some((w) => w.dynamic)) return false;
  const a = rest.map((w) => w.text);
  const any = (re: RegExp) => a.some((x) => re.test(x));
  const operands = a.filter((x) => !x.startsWith('-'));
  switch (cmd) {
    case 'find':
      return !any(/^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/);
    case 'sort':
      return !any(/^-[^-]*o/) && !any(/^--(output|compress-program)/);
    case 'tree':
      return !any(/^-o/);
    case 'uniq': // `uniq in out` writes out
      return operands.length <= 1;
    case 'file':
      return !any(/^-[^-]*C/) && !any(/^--compile/);
    case 'rg':
      return !any(/^--pre(=|$)/); // runs a program on each file
    case 'ag':
      return !any(/^--pager/);
    case 'node':
    case 'python':
    case 'python3':
      return a.length === 1 && a[0] === '--version';
    case 'npm':
      return ['ls', 'view', '--version'].includes(a[0] ?? '');
    case 'git': {
      const [sub, ...rest] = a; // global options first (`git -c …`) ask
      if (sub === 'status' || sub === 'rev-parse' || sub === 'ls-files') return true;
      if (sub === 'diff' || sub === 'log' || sub === 'show') {
        if (rest.some((x) => /^--(output|ext-diff|textconv)/.test(x))) return false;
        return (rest.includes('--no-ext-diff') && rest.includes('--no-textconv')) || !diffProgramSet(cwd);
      }
      if (sub === 'branch') return rest.every((x) => GIT_BRANCH_LISTING.test(x));
      if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v');
      return false;
    }
    default:
      return false;
  }
}

/** Throwing output away (`2>/dev/null`, `2>&1`) is the one redirect that writes nothing. */
const DISCARD = /\s*(?:[12]?>|&>)\s*\/dev\/null|\s*2>&1/g;

/** Careful mode: whether a shell command only reads. Unsure means no (it asks). */
export function onlyReads(cmd: string, cwd: string): boolean {
  const c = cmd.replace(DISCARD, ' ');
  if (/[<>`\n]|\$\(|\$\{/.test(c) || /(^|[^&])&([^&]|$)/.test(c)) return false;
  return c.split(/&&|\|\||;|\|/).every((part) => looksOnly(part.trim(), cwd));
}

const within = (p: string, dir: string) => {
  const rel = path.relative(dir, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

function expand(p: string, cwd: string) {
  const s = String(p ?? '').replace(/^~(?=$|\/)/, HOME);
  return path.resolve(cwd, s);
}

// ---- Secrets: reading one needs a yes, since what an agent reads it can also send out (a web
// fetch, an email). Chief's own files hold its n8n token and bot keys; agents never need them.
const CHIEF_HOME = path.resolve(process.env.CHIEF_HOME || path.join(HOME, '.chief'));
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config/gh', '.codex', 'Library/Keychains'].map((p) => path.join(HOME, p));
const SECRET_FILES = ['.netrc', '.npmrc', '.pypirc', '.git-credentials', '.claude/.credentials.json'].map((p) => path.join(HOME, p));
const SECRET_NAME = /^(\.env(\.[\w.-]+)?|.*\.(pem|key|p12|pfx|jks|keystore)|id_(rsa|ed25519|ecdsa|dsa)|credentials(\.json)?|service[-_]account.*\.json)$/i;
const NOT_SECRET = /\.(example|sample|template|dist|pub)$/i;

/** Is this path a key, password or token file? Errand folders inside Chief's home are fine. */
export function isSecretPath(p: string, cwd: string): boolean {
  if (!p) return false;
  const abs = expand(p.replace(/^\$HOME(?=$|\/)|^\$\{HOME\}(?=$|\/)/, HOME), cwd);
  const name = path.basename(abs);
  if (SECRET_NAME.test(name) && !NOT_SECRET.test(name)) return true;
  if (SECRET_DIRS.some((d) => within(abs, d)) || SECRET_FILES.includes(abs)) return true;
  // Errand folders and the skills the user added (read by agents when a job fits) aren't private.
  return within(abs, CHIEF_HOME) && !within(abs, path.join(CHIEF_HOME, 'workspaces')) && !within(abs, path.join(CHIEF_HOME, 'skills')) && !within(abs, cwd);
}

/** A secret named anywhere in a shell command (`cat .env`, `cp ~/.chief/n8n.json x`). */
function secretInCommand(cmd: string, cwd: string): string | null {
  for (const w of cmd.split(/[\s'"`;|&<>()=,]+/)) {
    if (w && !w.startsWith('-') && (w.includes('.') || w.includes('/')) && isSecretPath(w, cwd)) return w;
  }
  return null;
}

/** For agents with no approval hook (local models, Chief itself, approvals off): Claude Code's own
 *  deny rules, so these files can't be read at all. They also cover Grep and Glob. */
export function secretDenyRules(): string[] {
  const abs = (p: string) => `Read(/${p})`; // "//abs/path" is an absolute path in Claude Code's rules
  return [
    'Read(**/.env)',
    'Read(**/.env.*)',
    'Read(**/*.pem)',
    'Read(**/*.p12)',
    'Read(**/id_rsa)',
    'Read(**/id_ed25519)',
    ...SECRET_DIRS.map((d) => abs(`${d}/**`)),
    ...SECRET_FILES.map(abs),
    abs(`${CHIEF_HOME}/*.json`),
  ];
}

/** Paths a delete touches that are outside the project, or anything broad (/, ~, *). */
function riskyDelete(cmd: string, cwd: string): boolean {
  for (const m of cmd.matchAll(/\b(rm|rmdir|unlink|trash|shred)\b([^;&|]*)/g)) {
    const args = m[2]
      .trim()
      .split(/\s+/)
      .filter((a) => a && !a.startsWith('-'));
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
    const args = m[2]
      .trim()
      .split(/\s+/)
      .filter((a) => a && !a.startsWith('-'));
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
  const at = /^mcp__claude_ai_Airtable__(\w+)$/.exec(tool)?.[1];
  if (at) return airtableAction(at, i);
  const m = /^mcp__claude_ai_(Gmail|Google_Calendar)__(\w+)$/.exec(tool);
  if (!m) return null;
  const t = m[2];
  const when = (s: unknown) =>
    String(s ?? '')
      .replace('T', ' ')
      .slice(0, 16);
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
      return {
        summary: `Change event ${i?.eventId ?? ''}${i?.startTime ? ` to ${when(i.startTime)}` : ''}${i?.summary ? ` (“${i.summary}”)` : ''}`,
        reason: 'Changes an event in your Google Calendar',
      };
    case 'delete_event':
      return { summary: `Delete event ${i?.eventId ?? ''}`, reason: 'Deletes an event from your Google Calendar' };
    case 'respond_to_event':
      return { summary: `Answer “${i?.responseStatus ?? ''}” to event ${i?.eventId ?? ''}`, reason: 'Replies to an invitation for you' };
    default:
      return null;
  }
}

/** Airtable record changes, said plainly: which table, how many records, which fields. */
function airtableAction(t: string, i: any): { summary: string; reason: string } | null {
  const where = `table ${i?.tableId ?? '?'} in base ${i?.baseId ?? '?'}`;
  const recs: any[] = Array.isArray(i?.records) ? i.records : [];
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const fields = () => {
    const f = [...new Set(recs.flatMap((r) => Object.keys(r?.fields ?? {})))];
    return f.length ? ` (fields ${f.slice(0, 6).join(', ')}${f.length > 6 ? ', …' : ''})` : '';
  };
  switch (t) {
    case 'create_records_for_table':
      return { summary: `Add ${n(recs.length, 'record')} to Airtable ${where}${fields()}`, reason: 'Adds records to your Airtable' };
    case 'update_records_for_table':
      return { summary: `Change ${n(recs.length, 'record')} in Airtable ${where}${fields()}${i?.performUpsert ? ', adding any that don’t match' : ''}`, reason: 'Changes records in your Airtable' };
    case 'delete_records_for_table': {
      const ids: string[] = Array.isArray(i?.recordIds) ? i.recordIds : [];
      return { summary: `Delete ${n(ids.length, 'record')} from Airtable ${where}: ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', …' : ''}`, reason: 'Deletes records from your Airtable' };
    }
    case 'create_record_comment':
      return { summary: `Comment on Airtable record ${i?.recordId ?? '?'}: “${oneLine(String(i?.text ?? ''), 100)}”`, reason: 'Adds a comment in your Airtable (people mentioned are notified)' };
    default:
      return null;
  }
}

/** Plain wording for a change through Chief's connector proxy, where Chief knows the tool:
 *  Airtable records, and Gmail or Calendar tools named like Claude's. Else null (generic wording). */
export function describeConnectorCall(id: string, tool: string, input: any): { summary: string; reason: string } | null {
  if (id === 'airtable') return airtableAction(tool, input);
  if (id === 'gmail') return connectorAction(`mcp__claude_ai_Gmail__${tool}`, input);
  if (id === 'google_calendar') return connectorAction(`mcp__claude_ai_Google_Calendar__${tool}`, input);
  return null;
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
  // Typing in the browser: allowed per website.
  if (tool.startsWith('browser:')) return `${tool}:${String(input?.site ?? '')}`;
  if (input?.file_path || input?.notebook_path) return `${tool}:${path.resolve(String(input.file_path ?? input.notebook_path))}`;
  return tool;
}

/** The rules "always allow here" adds: one per file for a Codex patch card, otherwise one. */
export function ruleKeys(tool: string, input: any): string[] {
  if (tool === 'apply_patch' && Array.isArray(input?.files)) return input.files.map((f: unknown) => ruleKey('Write', { file_path: String(f) }));
  return [ruleKey(tool, input)];
}

/** Chief's own API on this Mac. Agents run as the user, so they pass the server's checks like the app
 *  does: a command or script that talks to Chief itself (to approve its own steps, change settings,
 *  read memory) has to wait for their yes. This is a tripwire, not a wall: code that builds the address
 *  in pieces can slip past it. */
const CHIEF_PORT = String(process.env.PORT || 4477);
const LOOPBACK = /(localhost|127\.0\.0\.1|0\.0\.0\.0|::1\b|\[::1\]|::ffff:127\.0\.0\.1)/i;
export function touchesChief(text: string): boolean {
  if (!text) return false;
  if (
    /\/api\/(approvals|settings|chat|pm|memory|botkey|botwebhook|devices|n8n|notebook|search|models|limits|local)\b/.test(text) &&
    (LOOPBACK.test(text) || new RegExp(`\\b${CHIEF_PORT}\\b`).test(text))
  )
    return true;
  return LOOPBACK.test(text) && new RegExp(`(^|[^\\d])${CHIEF_PORT}([^\\d]|$)`).test(text);
}
const writtenText = (input: any): string =>
  [input?.content, input?.new_string, input?.new_source, ...(Array.isArray(input?.edits) ? input.edits.map((e: any) => e?.new_string) : [])].filter((x) => typeof x === 'string').join('\n');

/** Should this action wait for the user? `careful` is Careful mode, where only read-only commands run unasked. */
export function check(tool: string, input: any, cwd: string, careful = false): Verdict {
  const summary = describeAction(tool, input);
  const no = { ask: false, reason: '', summary };
  if (tool === 'Read' || tool === 'NotebookRead' || tool === 'Grep') {
    const p = String(input?.file_path ?? input?.notebook_path ?? input?.path ?? '');
    if (isSecretPath(p, cwd)) return { ask: true, reason: 'Reads a private key, password or token file', summary: `Read ${p}` };
    return no;
  }
  if (['Glob', 'LS', 'WebSearch', 'WebFetch', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'Task', 'Agent'].includes(tool)) return no;
  if (tool === 'mcp__web__fetch_url' || tool === 'mcp__web__search_web') return no;
  // The browser: Chief's proxy (browser.ts) applies browserCheck below to every call itself.
  if (tool.startsWith('mcp__browser__')) return no;
  const c = connectorAction(tool, input);
  if (c) return { ask: true, reason: c.reason, summary: c.summary };
  // Reading email, calendar and Airtable was granted for the task (the tools that change things
  // were caught above, and anything else on these connectors is switched off for the run).
  if (/^mcp__claude_ai_(Gmail|Google_Calendar|Airtable)__/.test(tool)) return no;

  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const file = expand(input?.file_path ?? input?.notebook_path ?? '', cwd);
    if (SENSITIVE.some((s) => within(file, s))) return { ask: true, reason: 'Changes a private settings or key file', summary };
    if (!within(file, cwd)) return { ask: true, reason: 'Changes a file outside the project folder', summary };
    // .git/config and hooks can make an ordinary `git status` run any program.
    if (file.split(path.sep).includes('.git')) return { ask: true, reason: 'Changes git’s settings or hooks, which can make git commands run other programs', summary };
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
    if (secretInCommand(cmd, cwd)) return { ask: true, reason: 'Reads a private key, password or token file', summary };
    if (SENSITIVE.some((s) => cmd.includes(s) || cmd.includes(s.replace(HOME, '~')))) return { ask: true, reason: 'Touches a private settings or key file', summary };
    const out = writesOutside(cmd, cwd);
    if (out) return { ask: true, reason: 'Writes a file outside the project folder', summary };
    if (careful && !onlyReads(cmd, cwd)) return { ask: true, reason: 'Careful mode: commands that change things need a yes', summary };
    return no;
  }

  // Anything else that reached the approval step (an unfamiliar tool): ask.
  return { ask: true, reason: 'An action Chief doesn’t recognise', summary };
}

// ── The browser (server/browser.ts) ──────────────────────────────────────────
// Every browser call an agent makes passes through Chief's proxy, which asks this what it needs.
// Anything not listed is never offered: running code in the page, network logs (headers, tokens),
// cookies and storage, PDFs and the mouse-by-coordinates tools.

/** free: runs. site: needs the user's OK once per site per job ("always" allowed). each: asks every
 *  time. block: never. */
export type BrowserNeed = 'free' | 'site' | 'each' | 'block';

const BROWSER_READ = [
  'browser_navigate',
  'browser_navigate_back',
  'browser_snapshot',
  'browser_find',
  'browser_take_screenshot',
  'browser_wait_for',
  'browser_tabs',
  'browser_close',
  'browser_resize',
  'browser_console_messages',
];
const BROWSER_ACT = ['browser_click', 'browser_hover', 'browser_select_option', 'browser_press_key', 'browser_drag', 'browser_handle_dialog'];
const BROWSER_TYPE = ['browser_type', 'browser_fill_form'];
const BROWSER_UPLOAD = ['browser_file_upload', 'browser_drop'];
/** The browser tools agents are offered. */
export const BROWSER_TOOLS = new Set([...BROWSER_READ, ...BROWSER_ACT, ...BROWSER_TYPE, ...BROWSER_UPLOAD]);

/** What a browser call needs. `careful` is Careful mode, where clicking also asks once per site. */
export function browserCheck(tool: string, args: any, careful = false): { need: BrowserNeed; reason: string } {
  if (!BROWSER_TOOLS.has(tool)) return { need: 'block', reason: `${tool} isn’t available to Chief’s agents` };
  if (tool === 'browser_tabs' && !['list', 'new', 'close', 'select'].includes(String(args?.action ?? ''))) return { need: 'block', reason: 'Unknown tab action' };
  if (tool === 'browser_tabs' && args?.isolatedContext) return { need: 'block', reason: 'Extra browser contexts aren’t available' };
  if (BROWSER_READ.includes(tool)) return { need: 'free', reason: '' };
  if (tool === 'browser_file_upload' || (tool === 'browser_drop' && Array.isArray(args?.paths) && args.paths.length)) return { need: 'each', reason: 'Sends a file from this Mac to the website' };
  if (tool === 'browser_drop' || BROWSER_TYPE.includes(tool)) return { need: 'site', reason: 'What the agent types can be sent to that website' };
  return careful ? { need: 'site', reason: 'Careful mode: clicking on a website needs a yes' } : { need: 'free', reason: '' };
}

/** Why the browser may not open this address, or null. Only checks what the text says: browser.ts
 *  also looks the name up, so a public-looking name pointing at this network is caught too. */
export function browserUrlProblem(raw: string, allowBlank = false): string | null {
  if (allowBlank && (raw === 'about:blank' || raw === '')) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `“${raw}” isn’t a web address`;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return `Only http and https pages can be opened (not ${u.protocol})`;
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0') return 'Pages on this Mac or the local network can’t be opened';
  return null;
}

/** A file the browser reads or writes must be inside the project folder. */
export function browserFileProblem(file: string, cwd: string): string | null {
  if (!file) return null;
  return within(path.resolve(cwd, file), cwd) ? null : `${file} is outside the project folder`;
}
