// Cline (cline.bot): its command-line agent, run over the Agent Client Protocol (`cline --acp`)
// like OpenCode. This file is the part both the server and the screens need: the version Chief
// installs, which of Cline's models are free, how its tools read in Chief's terms, and the sign-in
// code it prints. The program itself: server/cline.ts. What every ACP agent shares: shared/acp.ts.
import { modelOptions, type AcpToolCall, type ChiefCall, type ChiefStep } from './acp.ts';

/** The version Chief installs and runs. A newer one is tried here first, then this is raised. */
export const CLINE_VERSION = '3.0.76';

/** Cline's free models: its own (cline-free/…) and the ones marked :free. Everything else bills
 *  the Cline account, so Chief never offers or runs it. */
export const isFreeClineModel = (id: string) => /^[A-Za-z0-9~][\w.:/~-]{0,150}$/.test(id) && (/^cline-free\//.test(id) || /:free$/.test(id));

/** The free models Cline offers, from the model choice in a new session. */
export function clineModels(configOptions: unknown): { id: string; label: string; note: string }[] {
  return modelOptions(configOptions)
    .filter((o) => isFreeClineModel(o.value))
    .map((o) => ({ id: o.value, label: o.name, note: 'Free · Cline doesn’t say what this model’s provider keeps' }));
}

/** The sign-in code and page Cline prints while it waits for a sign-in. Only a page on Cline's own
 *  sign-in site is shown. */
export function clineSignInLink(stderr: string): { code: string; url: string } | null {
  const code = [...stderr.matchAll(/Enter this code in your browser:\s*([A-Z0-9]{3,10}(?:-[A-Z0-9]{3,10})?)/g)].pop()?.[1];
  const url = [...stderr.matchAll(/(https:\/\/authkit\.cline\.bot\/device[^\s"'<>]*)/g)].pop()?.[1];
  return code && url ? { code, url } : null;
}

// ---- Tools. Cline's inputs are loose (one call can read several files or run several commands),
// so each thing a call does is a part, and every part goes through Chief's rules.
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** Every file path in a read_files input, whatever shape it came in. */
function filePaths(x: unknown): string[] {
  if (typeof x === 'string') return [x];
  if (Array.isArray(x)) return x.flatMap(filePaths);
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    for (const k of ['path', 'file_path', 'filePath']) if (typeof o[k] === 'string') return [o[k] as string];
    for (const k of ['files', 'file_paths', 'paths']) if (k in o) return filePaths(o[k]);
  }
  return [];
}

/** Every command in a run_commands input, each as one line of shell. */
function commands(x: unknown): string[] {
  if (typeof x === 'string') return [x];
  if (Array.isArray(x)) return x.flatMap(commands);
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    if (typeof o.command === 'string' && Array.isArray(o.args)) return [[o.command, ...o.args.map((a) => `'${String(a).replace(/'/g, `'\\''`)}'`)].join(' ')];
    for (const k of ['commands', 'command', 'cmd']) if (k in o) return commands(o[k]);
  }
  return [];
}

/** The files a patch adds, changes, moves or deletes. */
function patchSteps(patch: string): ChiefStep[] {
  const steps: ChiefStep[] = [];
  for (const m of patch.matchAll(/^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/gm)) {
    const file = m[2].trim();
    if (m[1] === 'Delete File') steps.push({ tool: 'Bash', input: { command: `rm -- '${file.replace(/'/g, `'\\''`)}'` } });
    // The whole patch as the new text, so the rules see everything it writes.
    else steps.push({ tool: 'Edit', input: { file_path: file, old_string: '', new_string: patch } });
  }
  return steps;
}

const many = (steps: ChiefStep[], unknown: string): ChiefCall => (steps.length === 0 ? { tool: unknown, input: {} } : steps.length === 1 ? steps[0] : { ...steps[0], parts: steps });

/** A Cline tool call in Claude Code's terms. Its name is at the start of the title ("run_commands:
 *  ls -la"): Cline doesn't send it separately. A tool Chief doesn't know keeps its name, and the
 *  rules ask the user about it. */
export function clineTool(t: AcpToolCall): ChiefCall {
  const name = t.name ?? String(t.title ?? '').match(/^([a-z_]+)(?::|$)/)?.[1] ?? '';
  const raw = t.rawInput;
  const i = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, any>) : {};
  switch (name) {
    case 'read_files': {
      const steps = filePaths(raw).map((p) => ({ tool: 'Read', input: { file_path: p } }));
      return many(steps, 'Read');
    }
    case 'search_codebase': {
      const q = Array.isArray(i.queries) ? i.queries.map(String) : [str(i.queries) || (typeof raw === 'string' ? raw : '')];
      return { tool: 'Grep', input: { pattern: q.filter(Boolean).join(' | ') } };
    }
    case 'run_commands': {
      const cmds = commands(raw).filter(Boolean);
      const steps = cmds.map((c) => ({ tool: 'Bash', input: { command: c } }));
      if (steps.length > 1) return { tool: 'Bash', input: { command: cmds.join('\n') }, parts: steps };
      return many(steps, 'Cline run_commands');
    }
    case 'editor': {
      const file = str(i.path ?? i.file_path);
      if (i.old_text != null || i.insert_line != null) return { tool: 'Edit', input: { file_path: file, old_string: str(i.old_text), new_string: str(i.new_text) } };
      return { tool: 'Write', input: { file_path: file, content: str(i.new_text) } };
    }
    case 'apply_patch':
      return many(patchSteps(typeof raw === 'string' ? raw : str(i.input ?? i.patch)), 'Cline apply_patch');
    case 'fetch_web_content': {
      const reqs: unknown[] = Array.isArray(i.requests) ? i.requests : [i];
      return many(
        reqs.map((r: any) => ({ tool: 'WebFetch', input: { url: str(r?.url) } })).filter((s) => s.input.url),
        'Cline fetch_web_content',
      );
    }
    case 'web_search':
      return { tool: 'WebSearch', input: { query: str(i.query) } };
    case 'submit_and_exit':
      // Finishing the turn: nothing happens on the Mac.
      return { tool: 'Cline submit_and_exit', input: i, fixed: 'allow' };
    case 'ask_question':
      // There's no one in the turn to answer: questions go in the agent's report instead.
      return { tool: 'Cline ask_question', input: i, fixed: 'refuse' };
    default:
      // Sub-agents and teams: their steps wouldn't come back to Chief. Skills: Chief gives its own.
      if (/agent|team|skill/.test(name)) return { tool: `Cline ${name}`, input: i, fixed: 'refuse' };
      return { tool: `Cline ${name || String(t.kind ?? 'tool')}`, input: i };
  }
}
