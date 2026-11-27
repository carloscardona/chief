// Editing a step before approving it: which steps can be edited, which fields, and how an edit is
// merged back into the step's input. Shared by the approval card and the server, so both agree.

export type EditKind = 'email' | 'bash' | 'write' | 'edit' | 'n8n' | 'json';

export interface EditField {
  key: string;
  label: string;
  /** A list of addresses, edited as comma-separated text. */
  list?: boolean;
  multiline?: boolean;
  /** Edited as JSON text (n8n inputs). */
  json?: boolean;
}

/** Steps whose input only says which thing to act on: editing would point it at something else. */
const TARGET_ONLY =
  /^(mcp__claude_ai_Google_Calendar__(delete_event|respond_to_event)|mcp__claude_ai_Airtable__delete_records_for_table|connector:[a-z0-9_]+:(delete|remove|archive|trash|destroy)_\w*|n8n-build:(publish_workflow|unpublish_workflow|archive_workflow|restore_workflow_version))$/;

/** How this step can be edited, or null if it can't. */
export function editKind(tool: string, input: unknown): EditKind | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const i = input as Record<string, unknown>;
  if (TARGET_ONLY.test(tool)) return null;
  // A Codex patch is applied as Codex wrote it or not at all: there's no way to apply a changed one.
  if (tool === 'apply_patch') return null;
  if (/^mcp__claude_ai_Gmail__(send_message|reply|forward)$/.test(tool)) return i.draftId ? null : 'email';
  if (tool === 'Bash') return typeof i.command === 'string' ? 'bash' : null;
  if (tool === 'Write') return typeof i.content === 'string' ? 'write' : null;
  if (tool === 'Edit') return typeof i.new_string === 'string' ? 'edit' : null;
  // Chief's own n8n runs have named inputs; an agent's run (n8n's raw arguments) is edited as JSON.
  if (tool.startsWith('n8n:')) return 'n8n';
  // Reading tools never reach the inbox for edits; anything else that did is raw JSON.
  return 'json';
}

/** The form fields for a kind (json is one raw-JSON box). */
export function editFields(kind: EditKind, tool: string, input: Record<string, unknown>): EditField[] {
  switch (kind) {
    case 'email': {
      const f: EditField[] = [];
      if (tool.endsWith('__send_message') || tool.endsWith('__forward') || input.to) f.push({ key: 'to', label: 'To', list: true });
      f.push({ key: 'cc', label: 'Cc', list: true });
      if (tool.endsWith('__send_message')) f.push({ key: 'subject', label: 'Subject' });
      f.push({ key: 'body', label: tool.endsWith('__forward') ? 'Note' : 'Body', multiline: true });
      return f;
    }
    case 'bash':
      return [{ key: 'command', label: 'Command', multiline: true }];
    case 'write':
      return [{ key: 'content', label: `Content of ${String(input.file_path ?? 'the file')}`, multiline: true }];
    case 'edit':
      return [{ key: 'new_string', label: `New text in ${String(input.file_path ?? 'the file')}`, multiline: true }];
    case 'n8n':
      return (['chat_input', 'body', 'query', 'form_data'] as const)
        .filter((k) => k === 'body' || input[k] !== undefined)
        .map((k) =>
          k === 'chat_input'
            ? { key: k, label: 'Chat message', multiline: true }
            : { key: k, label: k === 'form_data' ? 'Form data (JSON)' : `${k[0].toUpperCase()}${k.slice(1)} (JSON)`, multiline: true, json: true },
        );
    case 'json':
      return [];
  }
}

const KEEP: Partial<Record<EditKind, string[]>> = {
  email: ['to', 'cc', 'subject', 'body'],
  bash: ['command'],
  write: ['content'],
  edit: ['new_string'],
  n8n: ['chat_input', 'body', 'query', 'form_data'],
};

/** The step's input with the edit applied: only the editable fields change (a file path, a message
 *  id or a workflow can't be swapped this way). Throws on a bad edit. */
export function applyEdit(tool: string, original: unknown, edited: unknown): Record<string, unknown> {
  const kind = editKind(tool, original);
  if (!kind) throw new Error('This step can’t be edited, only approved or declined.');
  if (!edited || typeof edited !== 'object' || Array.isArray(edited)) throw new Error('The edited step must be an object.');
  const o = original as Record<string, unknown>;
  const e = edited as Record<string, unknown>;
  if (kind === 'json') {
    // Raw JSON, but the ids that say what it acts on stay put.
    for (const k of ['workflow_id', 'workflowId', 'messageId', 'eventId', 'file_path', 'notebook_path', 'baseId', 'tableId', 'recordId'])
      if (k in o && JSON.stringify(e[k]) !== JSON.stringify(o[k])) throw new Error(`“${k}” can’t be changed here; decline the step instead.`);
    return { ...e };
  }
  const out: Record<string, unknown> = { ...o };
  for (const k of KEEP[kind]!) {
    if (!(k in e)) continue;
    const v = e[k];
    if (kind === 'email' && (k === 'to' || k === 'cc')) {
      const list = (Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map((x) => String(x).trim()).filter(Boolean);
      for (const addr of list) if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) throw new Error(`“${addr}” isn’t an email address.`);
      if (k === 'to' && !list.length && (tool.endsWith('__send_message') || tool.endsWith('__forward'))) throw new Error('An email needs at least one recipient.');
      if (list.length || k in o) out[k] = list;
    } else if (typeof v === 'string' || (kind === 'n8n' && v !== undefined)) {
      out[k] = v;
    } else if (v !== undefined) throw new Error(`“${k}” should be text.`);
  }
  if (kind === 'bash' && !String(out.command ?? '').trim()) throw new Error('The command can’t be empty.');
  return out;
}

/** "to: a@x.com → b@x.com; subject: …", for the history and the note to the agent. */
export function describeEdit(original: unknown, edited: unknown, max = 600): string {
  const o = (original ?? {}) as Record<string, unknown>;
  const e = (edited ?? {}) as Record<string, unknown>;
  const show = (v: unknown) => {
    if (v == null || (Array.isArray(v) && !v.length)) return '(none)';
    const s = (typeof v === 'string' ? v : Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.join(', ') : JSON.stringify(v)).replace(/\s+/g, ' ').trim();
    return s.length > 160 ? s.slice(0, 159) + '…' : s || '(empty)';
  };
  const parts = [...new Set([...Object.keys(o), ...Object.keys(e)])].filter((k) => JSON.stringify(o[k]) !== JSON.stringify(e[k])).map((k) => `${k}: ${show(o[k])} → ${show(e[k])}`);
  const s = parts.join('; ');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
