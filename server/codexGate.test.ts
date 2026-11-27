// Run with: npx tsx server/codexGate.test.ts
// Approvals for Codex agents (codexGate.ts): a flagged step is blocked and put in the inbox, and
// Codex's retry gets the user's answer, once. Plus the hook Codex is given (providers.ts).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-codexgate-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};

const { state } = await import('./store.ts');
const { codexDecision, stepsOf, WAITING, STILL_WAITING } = await import('./codexGate.ts');
const { decide, tokenFor, cancelFor } = await import('./approvals.ts');
const { codexArgs, codexHookCommand } = await import('./providers.ts');
const { editKind } = await import('../shared/approvalEdit.ts');

const cwd = path.join(home, 'workspaces', 'proj');
fs.mkdirSync(cwd, { recursive: true });
state.projects.push({ id: 'pr_c', name: 'Codex test', cwd, status: 'active', createdAt: 0 } as any);
const agent: any = { id: 'ag_cx', role: 'worker', name: 'Codex worker', provider: 'codex', projectId: 'pr_c', cwd, status: 'running', activity: '', prompt: 'x' };
state.agents.push(agent);
state.settings.autonomy = 'edits';
state.settings.approvals = 'risky';

const sh = (command: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
const patch = (body: string) => ({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch` } });
const reason = (o: any) => o?.hookSpecificOutput?.permissionDecisionReason ?? '';
const denied = (o: any) => o?.hookSpecificOutput?.permissionDecision === 'deny';
const pending = () => state.approvals.filter((a) => a.agentId === agent.id && a.status === 'pending');
const settle = () => new Promise((r) => setTimeout(r, 10));
let turn = tokenFor(agent.id);

// ---- what's checked
t('a shell command is checked as it is', JSON.stringify(stepsOf('Bash', { command: 'ls' }, cwd)) === JSON.stringify([{ tool: 'Bash', input: { command: 'ls' } }]));
const files = stepsOf('apply_patch', { command: '*** Add File: a.txt\n+x\n*** Update File: src/b.ts\n*** Move to: src/c.ts\n*** Delete File: d.md' }, cwd).map((s) => s.input.file_path);
t('a file edit is checked file by file, moves included', files.join() === ['a.txt', 'src/b.ts', 'src/c.ts', 'd.md'].map((f) => path.join(cwd, f)).join(), files);
t('a patch whose files can’t be read is checked as a write outside the project', !String(stepsOf('apply_patch', { command: 'garbage' }, cwd)[0].input.file_path).startsWith(cwd));
t('Chief’s own tools (they ask through their proxy) aren’t checked twice', stepsOf('mcp__connectors__send', {}, cwd).length === 0);

// ---- the flow
t('a reading command goes through', JSON.stringify(codexDecision(agent, turn, sh('git status'))) === '{}');
t('…and so does waiting (sleep), which Codex is told to do', JSON.stringify(codexDecision(agent, turn, sh('sleep 60'))) === '{}');
const first = codexDecision(agent, turn, sh('rm -rf build'));
t('a risky command is blocked, saying Chief has asked the user', denied(first) && reason(first).startsWith(WAITING), reason(first));
t('…and is in the approval inbox', pending().length === 1 && pending()[0].tool === 'Bash');
const again = codexDecision(agent, turn, sh('rm -rf build'));
t('trying again before an answer: still waiting, and no second approval', denied(again) && reason(again) === STILL_WAITING && pending().length === 1);
decide(pending()[0].id, 'approve');
await settle();
t('after the user approves, the retry runs', JSON.stringify(codexDecision(agent, turn, sh('rm -rf build'))) === '{}');
const third = codexDecision(agent, turn, sh('rm -rf build'));
t('an approval is used once: doing it again asks again', denied(third) && reason(third).startsWith(WAITING) && pending().length === 1, reason(third));
decide(pending()[0].id, 'deny', false, 'not now');
await settle();
const no = codexDecision(agent, turn, sh('rm -rf build'));
t('after the user declines, the retry is refused with their note', denied(no) && /declined/.test(reason(no)) && /not now/.test(reason(no)), reason(no));

codexDecision(agent, turn, sh('git push origin main'));
decide(pending()[0].id, 'approve', false, '', { command: 'git push origin main --dry-run' });
await settle();
const edited: any = codexDecision(agent, turn, sh('git push origin main'));
t(
  'approved with changes: the changed command is what runs',
  edited?.hookSpecificOutput?.permissionDecision === 'allow' && edited.hookSpecificOutput.updatedInput?.command === 'git push origin main --dry-run',
  edited,
);

codexDecision(agent, turn, sh('rm -rf dist'));
decide(pending()[0].id, 'approve');
await settle();
cancelFor(agent.id); // the turn ended
const next = tokenFor(agent.id);
t('a new turn gets a new secret', next !== turn);
t('…and an answer never carries over to it', denied(codexDecision(agent, next, sh('rm -rf dist'))));
turn = next;
cancelFor(agent.id);
turn = tokenFor(agent.id);

// ---- file edits
t('editing a file in the project goes through on Careful', JSON.stringify(codexDecision(agent, turn, patch('*** Update File: notes.md\n-a\n+b'))) === '{}');
const outside = codexDecision(agent, turn, patch('*** Update File: ../../other/secret.txt\n+x'));
t('editing a file outside the project asks', denied(outside) && reason(outside).startsWith(WAITING), reason(outside));
const gitcfg = codexDecision(agent, turn, patch('*** Update File: .git/config\n+[core]'));
t('editing .git/config asks', denied(gitcfg) && reason(gitcfg).startsWith(WAITING));
cancelFor(agent.id);
turn = tokenFor(agent.id);

// ---- a patch touching several flagged files: one card that names every one of them
const two = patch('*** Update File: notes.md\n+ok\n*** Update File: ../../other/a.txt\n+x\n*** Add File: .git/hooks/pre-commit\n+y');
codexDecision(agent, turn, two);
const card: any = pending()[0];
const flaggedFiles = [path.resolve(cwd, '../../other/a.txt'), path.join(cwd, '.git/hooks/pre-commit')];
t(
  'a patch with several flagged files makes one card listing each of them (and not the file that needs no OK)',
  pending().length === 1 && card.tool === 'apply_patch' && JSON.stringify(card.input.files) === JSON.stringify(flaggedFiles) && /2 files/.test(card.summary),
  card?.input?.files,
);
t('…the card carries the whole patch', card.input.patch === two.tool_input.command);
t('…and says why each one asks', /outside the project/i.test(card.reason) && card.reason.includes(';'), card.reason);
t('a patch can’t be changed on its card (it would be applied unchanged)', editKind('apply_patch', card.input) === null);
decide(card.id, 'approve');
await settle();
t('approved: the same patch goes through once', JSON.stringify(codexDecision(agent, turn, two)) === '{}');
t('…a different patch (another flagged file added) asks again', denied(codexDecision(agent, turn, patch('*** Update File: ../../other/a.txt\n+x\n*** Update File: ../../other/b.txt\n+z'))));
cancelFor(agent.id);
turn = tokenFor(agent.id);

// An approval sent with changes (through the API, since the card doesn't offer it) is refused, not applied unchanged.
const one = patch('*** Update File: ../../other/c.txt\n+x');
codexDecision(agent, turn, one);
let refused = '';
try {
  decide(pending()[0].id, 'approve', false, '', { patch: 'something else' });
} catch (e: any) {
  refused = e.message;
}
t('changing a patch while approving it is refused', /can’t be edited/.test(refused) && pending().length === 1, refused);
// The gate doesn't rely on that alone: a card made as a plain file write (as before) could be changed.
Object.assign(
  state.approvals.find((a) => a.id === pending()[0].id)!,
  { tool: 'Write', input: { file_path: path.resolve(cwd, '../../other/c.txt'), content: 'x' } },
);
decide(pending()[0].id, 'approve', false, '', { content: 'something else' });
await settle();
const changed = codexDecision(agent, turn, one);
t('a file edit approved with changes is refused, not applied as Codex wrote it', denied(changed) && /changed/.test(reason(changed)), reason(changed));

// "Always allow here" on a patch card allows each of its files from then on.
codexDecision(agent, turn, two);
decide(pending()[0].id, 'approve', true);
await settle();
codexDecision(agent, turn, two);
const p2 = patch('*** Update File: ../../other/a.txt\n+again\n*** Update File: .git/hooks/pre-commit\n+again');
t('after “always allow here” on a patch, later edits to those files go through', JSON.stringify(codexDecision(agent, turn, p2)) === '{}' && pending().length === 0);
t('…but not to a file that wasn’t on the card', denied(codexDecision(agent, turn, patch('*** Update File: ../../other/b.txt\n+z'))));
cancelFor(agent.id);
turn = tokenFor(agent.id);

// ---- "always allow here"
codexDecision(agent, turn, sh('npm install'));
decide(pending()[0].id, 'approve', true);
await settle();
codexDecision(agent, turn, sh('npm install'));
t('after “always allow here”, the same command goes through in this project without asking', JSON.stringify(codexDecision(agent, turn, sh('npm install'))) === '{}' && pending().length === 0);

// ---- Balanced
state.settings.autonomy = 'auto';
t('on Balanced, ordinary commands go through', JSON.stringify(codexDecision(agent, turn, sh('npm test'))) === '{}');
t('…risky ones still ask', denied(codexDecision(agent, turn, sh('git push --force origin main'))));
cancelFor(agent.id);
state.settings.autonomy = 'edits';

// ---- the hook Codex is given
const dead = codexHookCommand('http://127.0.0.1:9/hook/codex/x');
const out = execFileSync('/bin/sh', ['-c', dead], { input: JSON.stringify(sh('rm -rf /')), encoding: 'utf8' });
t('if Chief can’t be reached, the hook refuses the step', /"permissionDecision":"deny"/.test(out), out.trim());
const base: any = { role: 'worker', prompt: 'x', systemPrompt: 'x', cwd, sessionId: 's', resume: false, onEvent: () => {} };
const gate = { gateUrl: 'http://127.0.0.1:1/mcp/gate/x', hookCommand: 'true', codexHookUrl: 'http://127.0.0.1:1/hook/codex/x' };
const flag = (args: string[], f: string) => (args.includes(f) ? args[args.indexOf(f) + 1] : '');
const gated = codexArgs({ ...base, provider: 'codex', autonomy: 'edits', gate });
t('a Careful Codex worker with approvals on can edit its workspace, through the hook', flag(gated, '--sandbox') === 'workspace-write' && gated.includes('--dangerously-bypass-hook-trust'));
const hookCfg = gated.find((a) => a.startsWith('hooks.PreToolUse=')) ?? '';
t(
  '…the hook is set for every tool, calls this turn’s address, and waits long enough not to time out',
  /matcher="\.\*"/.test(hookCfg) && hookCfg.includes(gate.codexHookUrl) && /timeout=120/.test(hookCfg),
  hookCfg,
);
t(
  'with approvals off, Careful Codex stays read-only and has no hook',
  flag(codexArgs({ ...base, provider: 'codex', autonomy: 'edits', gate: null }), '--sandbox') === 'read-only' &&
    !codexArgs({ ...base, provider: 'codex', autonomy: 'edits', gate: null }).some((a) => a.startsWith('hooks.')),
);
t('Unrestricted has no hook', !codexArgs({ ...base, provider: 'codex', autonomy: 'full', gate }).some((a) => a.startsWith('hooks.')));
t(
  'Chief itself on Codex has no hook and stays read-only',
  flag(codexArgs({ ...base, role: 'pm', provider: 'codex', autonomy: 'edits', gate, mcpUrl: 'http://127.0.0.1:1/mcp' }), '--sandbox') === 'read-only',
);

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
