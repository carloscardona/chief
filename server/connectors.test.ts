// Run with: npx tsx server/connectors.test.ts
// Which connector tools an agent gets: reading tools run, changing tools wait for an OK, and
// everything else is switched off. Uses a stand-in `claude` that reports what would load.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-connectors-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';
const bin = path.join(home, 'bin');
fs.mkdirSync(bin);
const AT = (t: string) => `mcp__claude_ai_Airtable__${t}`;
const tools = [
  ...['list_bases', 'search_bases', 'list_tables_for_base', 'get_table_schema', 'list_records_for_table', 'search_records', 'analyze_table', 'list_record_comments'].map(AT),
  ...['create_records_for_table', 'update_records_for_table', 'delete_records_for_table', 'create_record_comment', 'list_secrets', 'create_table', 'delete_table', 'create_automation', 'publish_form'].map(AT),
  'mcp__claude_ai_Gmail__search_threads',
  'mcp__claude_ai_Gmail__send_message',
  'mcp__claude_ai_Slack__slack_send_message',
];
const init = { type: 'system', subtype: 'init', mcp_servers: [{ name: 'claude.ai Airtable' }, { name: 'claude.ai Gmail' }, { name: 'claude.ai Slack' }], tools: ['Bash', ...tools] };
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncat > /dev/null\necho '${JSON.stringify(init)}'\nsleep 5\n`, { mode: 0o755 });

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const c = await import('./connectors.ts');
await c.probeClaude({ ...process.env, PATH: `${bin}:${process.env.PATH}` }, home);

// ---- which connectors are ready
t('Airtable is offered when it is on and connected', JSON.stringify(c.available({ email: true, calendar: true, airtable: true })) === '["email","airtable"]', c.available({ email: true, calendar: true, airtable: true }));
t('… and not when it is switched off in Settings', !c.available({ email: true, calendar: true, airtable: false }).includes('airtable'));
t('editing needs reading ready and approvals on', c.grantable('edit_airtable', ['airtable'], true) && !c.grantable('edit_airtable', ['airtable'], false) && !c.grantable('edit_airtable', ['email'], true));

// ---- reading only
const read = c.claudeConnectorArgs({}, ['airtable']);
const deny = (r: { args: string[] }) => r.args[r.args.indexOf('--disallowedTools') + 1].split(',');
t('read: record and table reading runs without asking', ['list_records_for_table', 'search_records', 'get_table_schema', 'analyze_table'].every((x) => read.allowed.includes(AT(x))));
t('read: changing records is switched off', ['create_records_for_table', 'update_records_for_table', 'delete_records_for_table', 'create_record_comment'].every((x) => deny(read).includes(AT(x))));
t('read: secrets, tables, automations and forms are switched off', ['list_secrets', 'create_table', 'delete_table', 'create_automation', 'publish_form'].every((x) => deny(read).includes(AT(x))));
t('read: other connectors (Gmail, Slack) are switched off entirely', deny(read).includes('mcp__claude_ai_Gmail') && deny(read).includes('mcp__claude_ai_Slack'));

// ---- editing
const ed = c.claudeConnectorArgs({}, ['edit_airtable']);
const changing = ['create_records_for_table', 'update_records_for_table', 'delete_records_for_table', 'create_record_comment'].map(AT);
t('edit: record changes are available but not pre-approved (each asks)', changing.every((x) => !deny(ed).includes(x) && !ed.allowed.includes(x)));
t('edit: still no secrets, tables, automations or forms', ['list_secrets', 'create_table', 'delete_table', 'create_automation', 'publish_form'].every((x) => deny(ed).includes(AT(x))));

// ---- Chief's rules: reading passes, every change asks, said plainly
const { check } = await import('./policy.ts');
const ids = { baseId: 'appAAAAAAAAAAAAAA', tableId: 'tblBBBBBBBBBBBBBB' };
t('policy: reading records passes', !check(AT('list_records_for_table'), ids, home).ask);
const add = check(AT('create_records_for_table'), { ...ids, records: [{ fields: { fldName: 'Alex', fldCity: 'Oakland' } }, { fields: { fldName: 'Sam' } }] }, home);
t('policy: adding records asks, and says how many and which fields', add.ask && add.summary === 'Add 2 records to Airtable table tblBBBBBBBBBBBBBB in base appAAAAAAAAAAAAAA (fields fldName, fldCity)', add.summary);
const up = check(AT('update_records_for_table'), { ...ids, records: [{ id: 'recCCCCCCCCCCCCCC', fields: { fldStatus: 'Done' } }] }, home);
t('policy: changing a record asks', up.ask && /^Change 1 record in Airtable/.test(up.summary) && up.reason === 'Changes records in your Airtable', up.summary);
const del = check(AT('delete_records_for_table'), { ...ids, recordIds: ['recCCCCCCCCCCCCCC'] }, home);
t('policy: deleting asks, naming the records', del.ask && /Delete 1 record .*recCCCCCCCCCCCCCC/.test(del.summary), del.summary);
t('policy: a comment asks', check(AT('create_record_comment'), { ...ids, recordId: 'recC', text: 'Looks good @[usr1]' }, home).ask);

// ---- edit before approve
const { editKind, applyEdit } = await import('../shared/approvalEdit.ts');
t('approval edit: record changes can be edited as JSON', editKind(AT('update_records_for_table'), { ...ids, records: [] }) === 'json');
t('approval edit: a delete can only be approved or declined', editKind(AT('delete_records_for_table'), { ...ids, recordIds: ['recC'] }) === null);
let msg = '';
try {
  applyEdit(AT('update_records_for_table'), { ...ids, records: [] }, { ...ids, tableId: 'tblOTHER00000000', records: [] });
} catch (e: any) {
  msg = e.message;
}
t('approval edit: the table it writes to can’t be swapped', /tableId.*can’t be changed/.test(msg), msg);

// ---- Chief granting it to an agent
const { state } = await import('./store.ts');
state.connectorsReady = ['airtable'];
state.settings.approvals = 'risky';
const { callTool } = await import('./tools.ts');
const spawned = JSON.parse(await callTool('spawn_agent', { name: 'Records', prompt: 'Update the status column', why_model: 'test', provider: 'claude', access: ['edit_airtable'] }));
const agent = state.agents.find((a) => a.name === 'Records');
t('Chief can give a Claude agent Airtable editing', !!agent && JSON.stringify(agent.access) === '["edit_airtable"]', spawned);
const { snapshot } = await import('./prompts.ts');
t('Chief’s status says Airtable is readable', /connectors: Airtable \(read\); sending\/changing via a worker with send_email \/ edit_calendar \/ edit_airtable: available/.test(snapshot(state)));

// ---- Chief itself on Codex: its connectors are off, and it's told so
let pm = state.agents.find((a) => a.role === 'pm') as any;
if (!pm) state.agents.push((pm = { id: 'pm', role: 'pm', name: 'Chief', provider: 'claude' } as any));
pm.provider = 'claude';
t('on Claude: no warning', !/YOUR CONNECTORS ARE OFF/.test(snapshot(state)));
pm.provider = 'codex';
const until = new Date(2026, 10, 21, 16, 0).getTime();
state.limits = { claude: { until, since: Date.now(), message: '', known: true } } as any;
const off = snapshot(state).split('\n').find((l) => l.startsWith('YOUR CONNECTORS ARE OFF')) ?? '';
t('on Codex: told its connectors are off and when Claude is back', /running on Codex, and Airtable only works on Claude/.test(off) && /out of usage until about 4:00/.test(off) && /offer to queue it/.test(off), off);
state.limits = {} as any;
state.settings.paused = { claude: true };
t('… or that Claude is paused', /paused by the user/.test(snapshot(state)));
state.settings.paused = {};
pm.provider = 'local';
t('on the local model: the same', /running on the local model/.test(snapshot(state)));
pm.provider = 'claude';

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
