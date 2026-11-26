// Run with: npx tsx server/handoff.test.ts
// A worker that moves provider gets a structured <handoff>; message_agent's "fresh" mode starts a
// new conversation. Uses fake `claude` and `codex` commands (written below) that record what they
// were sent, so no real model runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-handoff-test-'));
const bin = path.join(home, 'bin');
const log = path.join(home, 'calls');
fs.mkdirSync(bin);
fs.mkdirSync(log);
process.env.CHIEF_HOME = home;
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.HANDOFF_LOG = log;
// Agents only see allowlisted variables (workerEnv.ts): grant the fake CLIs theirs.
process.env.CHIEF_WORKER_ENV = 'HANDOFF_LOG';

// Claude: does some work (a file, a plan, a command), then runs out of usage.
fs.writeFileSync(
  path.join(bin, 'claude'),
  `#!/bin/sh
for last; do :; done
printf '%s' "$last" > "$HANDOFF_LOG/claude-$(date +%s%N)"
echo "first draft" > notes.md
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"TodoWrite","input":{"todos":[{"content":"Write the notes","status":"completed"},{"content":"Check the numbers","status":"in_progress"},{"content":"Summarize","status":"pending"}]}}]}}'
echo '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t2","name":"Bash","input":{"command":"wc -l notes.md"}}]}}'
echo '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t2","content":"1 notes.md"}]}}'
echo '{"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"You'"'"'ve hit your limit · resets 4pm"}]}}'
echo '{"type":"result","is_error":true,"result":"You'"'"'ve hit your limit · resets 4pm"}'
exit 1
`,
  { mode: 0o755 },
);
// Codex: records its arguments (the prompt is the last one) and finishes.
fs.writeFileSync(
  path.join(bin, 'codex'),
  `#!/bin/sh
f="$HANDOFF_LOG/codex-$(date +%s%N)"
for a; do printf '%s\\n\\x1e' "$a"; done > "$f"
echo '{"type":"thread.started","thread_id":"th_1"}'
echo '{"type":"item.completed","item":{"type":"agent_message","text":"Checked the numbers and summarized."}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
`,
  { mode: 0o755 },
);

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${typeof got === 'string' ? got : JSON.stringify(got)}`);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (f()) return true;
    await sleep(50);
  }
  return false;
};
const codexCalls = () =>
  fs
    .readdirSync(log)
    .filter((f) => f.startsWith('codex-'))
    .sort()
    .map((f) => fs.readFileSync(path.join(log, f), 'utf8').split('\n\x1e').filter(Boolean));

const { state } = await import('./store.ts');
const ready = { installed: true, loggedIn: true, version: '', detail: '' };
state.health = { claude: { ...ready }, codex: { ...ready }, local: { ...ready, installed: false } } as any;
state.settings.approvals = 'off';
state.settings.fallback = 'cloud' as any;
const agents = await import('./agents.ts');
const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-handoff-proj-'));
state.projects.push({ id: 'pr_h', name: 'H', description: '', status: 'active', path: projectPath, notes: '', createdAt: Date.now(), updatedAt: Date.now() } as any);

// ---- a direct Codex worker: no handoff
const plain = agents.createWorker({ projectId: 'pr_h', name: 'Direct', prompt: 'Just do a small thing.', provider: 'codex' });
await until(() => plain.status === 'done' || plain.status === 'failed');
const first = codexCalls()[0] ?? [];
t('a worker that never moved gets no <handoff>', plain.status === 'done' && first.at(-1)!.includes('Just do a small thing.') && !first.at(-1)!.includes('<handoff>'), plain.status);

// ---- Claude runs out partway; Codex takes over
const brief = 'Write notes.md about Q3 sales, check the numbers, then summarize.';
const a = agents.createWorker({ projectId: 'pr_h', name: 'Analyst', prompt: brief, provider: 'claude' });
await until(() => a.provider === 'codex' && (a.status === 'done' || a.status === 'failed'));
const prompt = codexCalls().at(-1)?.at(-1) ?? '';
const block = /<handoff>[\s\S]*<\/handoff>/.exec(prompt)?.[0] ?? '';
t('the agent moved to Codex and finished', a.provider === 'codex' && a.status === 'done', { provider: a.provider, status: a.status, error: a.error });
t('the new provider gets a <handoff> block', !!block, prompt.slice(0, 200));
t('… with the original brief (once)', block.includes(`<brief>\n${brief}\n</brief>`) && prompt.split(brief).length === 2);
t('… the steps and where they stand', /\[done\] Write the notes/.test(block) && /\[in progress\] Check the numbers/.test(block) && /\[pending\] Summarize/.test(block));
t('… the folder changes since it started', /<changes_since_start>[\s\S]*notes\.md[\s\S]*first draft/.test(block), /<changes_since_start>[\s\S]*?<\/changes_since_start>/.exec(block)?.[0]);
t(
  '… the last tool calls with one-line results (plan updates left out)',
  /<last_tool_calls>[\s\S]*wc -l notes\.md → 1 notes\.md/.test(block) && !/Updated plan/.test(block),
  /<last_tool_calls>[\s\S]*?<\/last_tool_calls>/.exec(block)?.[0],
);
t('… and says to verify before building on it', /Verify each done step against the files/.test(block));
t('… under its size cap', block.length <= agents.HANDOFF_MAX, block.length);

// ---- the cap holds with a huge change
fs.writeFileSync(path.join(projectPath, 'big.txt'), 'line of data\n'.repeat(20_000));
const big = await agents.handoffBlock(a, 'claude', true);
t('a huge diff is cut to fit', big.length <= agents.HANDOFF_MAX && /diff cut/.test(big), big.length);

// ---- a fresh follow-up
const before = codexCalls().length;
const r = agents.messageAgent(a.id, 'Now add a chart.', 'manager', 'fresh');
await until(() => codexCalls().length > before && a.status === 'done');
const freshArgs = codexCalls().at(-1) ?? [];
const fp = freshArgs.at(-1) ?? '';
t('fresh: delivered', /delivered/.test(r), r);
t(
  'fresh: a new conversation (no resume)',
  !freshArgs.includes('resume'),
  freshArgs.filter((x) => x.length < 40),
);
t(
  'fresh: the brief, the earlier report and the follow-up',
  fp.includes(brief) && /<your_earlier_report>\nChecked the numbers and summarized\.\n<\/your_earlier_report>/.test(fp) && fp.includes('Follow-up: Now add a chart.'),
);
t('fresh: no <handoff> (it did not move)', !fp.includes('<handoff>'));

// ---- continue (the default) resumes the same conversation
const before2 = codexCalls().length;
agents.messageAgent(a.id, 'And a title.', 'manager');
await until(() => codexCalls().length > before2 && a.status === 'done');
const contArgs = codexCalls().at(-1) ?? [];
t(
  'continue: resumes its conversation',
  contArgs.includes('resume') && contArgs.at(-1) === 'And a title.',
  contArgs.filter((x) => x.length < 40),
);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
