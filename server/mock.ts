// A stand-in provider (CHIEF_MOCK=1) that replays plausible agent activity without calling any
// model. It exists so the harness and UI can be exercised with no subscription usage.
import type { Norm, TurnHandle, TurnOpts } from './providers.ts';

const rand = (a: number, b: number) => a + Math.random() * (b - a);

export function runMockTurn(o: TurnOpts): TurnHandle {
  let stopped = false;
  let wake: (() => void) | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((r) => {
      const t = setTimeout(r, ms);
      wake = () => {
        clearTimeout(t);
        r();
      };
    });
  const emit = (n: Norm) => {
    if (!stopped) o.onEvent(n);
  };

  const run = o.role === 'pm' ? mockPM(o, emit, sleep) : mockWorker(o, emit, sleep, () => stopped);
  const done = run.then(
    () => ({ code: stopped ? 143 : 0, stderr: '' }),
    (e) => ({ code: 1, stderr: String(e?.message ?? e) }),
  );
  return {
    stop: () => {
      stopped = true;
      wake?.();
    },
    done,
  };
}

async function say(text: string, emit: (n: Norm) => void, sleep: (ms: number) => Promise<void>) {
  for (const word of text.split(/(?<=\s)/)) {
    emit({ kind: 'delta', text: word });
    await sleep(22);
  }
  emit({ kind: 'text', text });
}

async function mockPM(o: TurnOpts, emit: (n: Norm) => void, sleep: (ms: number) => Promise<void>) {
  let n = 0;
  const call = async (name: string, args: any) => {
    const toolId = `mock_${Date.now()}_${n++}`;
    emit({ kind: 'tool', toolId, name: `mcp__chief__${name}`, input: args });
    await sleep(350);
    const out = await o.callTool!(name, args);
    emit({ kind: 'tool_result', toolId, output: out, isError: false });
    return JSON.parse(out);
  };

  const user = /<user_message>\n([\s\S]*?)\n<\/user_message>/.exec(o.prompt)?.[1]?.trim();
  await sleep(500);

  // Goals, so the demo can show them: a message about a goal sets one (recorded by hand) and drafts
  // a plan; an approved plan starts a job for it.
  if (user && /\bgoal\b/i.test(user)) {
    const goal = await call('create_goal', {
      title: user.replace(/^(my |a |new )?goal:?\s*/i, '').slice(0, 60) || 'Inbox under 20',
      measure: 'unread client emails',
      target_op: 'at_most',
      target: 20,
      kind: 'keep',
      start: 35,
    });
    await call('propose_goal_plan', { goal_id: goal.id, steps: ['Archive newsletters and receipts', 'Draft replies to the 5 oldest client emails', 'Set up filters for the 3 noisiest senders'] });
    await say(`I've set the goal **${goal.title}** (35 now, target at most 20) and drafted this week's plan. Approve it in **Goals** and I'll start the work.`, emit, sleep);
    emit({ kind: 'result', text: '', isError: false, costUsd: 0, tokensIn: 1800, tokensOut: 240 });
    return;
  }
  const approved = /approved this week’s plan for goal (gl_\w+)/.exec(o.prompt)?.[1];
  if (approved) {
    await call('spawn_agent', {
      goal_id: approved,
      name: 'Inbox sorter',
      prompt: 'Archive newsletters and receipts, then list the oldest client emails.',
      why_model: 'Routine sorting',
      kind: 'other',
    });
    await say('Plan approved, so I started the first job for it. I’ll report when it’s done.', emit, sleep);
    emit({ kind: 'result', text: '', isError: false, costUsd: 0, tokensIn: 1800, tokensOut: 240 });
    return;
  }

  if (user) {
    const name = user
      .split(/[.!?\n]/)[0]
      .split(/\s+/)
      .slice(0, 5)
      .join(' ')
      .replace(/^(i want to|i need to|help me|please)\s+/i, '');
    const title = name.charAt(0).toUpperCase() + name.slice(1);
    const project = await call('create_project', { name: title, description: user });
    const plan = await call('create_tasks', {
      project_id: project.id,
      tasks: [
        { title: 'Research the landscape and constraints', description: 'Survey what exists and what matters.' },
        { title: 'Draft the first version', description: 'Produce a working first cut.' },
        { title: 'Review and tighten', description: 'Check the draft against the goal.' },
      ],
    });
    await call('spawn_agent', {
      project_id: project.id,
      task_id: plan.tasks[0].id,
      name: 'Researcher',
      prompt: `Research for: ${user}`,
      why_model: 'Everyday research, so a balanced model',
      kind: 'research',
    });
    await call('spawn_agent', {
      project_id: project.id,
      task_id: plan.tasks[1].id,
      name: 'Builder',
      prompt: `Build a first version of: ${user}`,
      why_model: 'Coding with a few trade-offs, so the stronger model',
      kind: 'coding',
    });
    await say(
      `I've set up **${title}** with three tasks and started two agents in parallel — a researcher mapping the landscape and a builder on the first draft. The review task starts once the draft lands. I'll report back as they finish.`,
      emit,
      sleep,
    );
  } else {
    const st = await call('list_projects', {});
    const finished: string[] = [];
    for (const p of st.projects ?? [])
      for (const a of p.agents ?? [])
        if (a.status === 'done' && a.task_id) {
          const t = (p.tasks ?? []).find((t: any) => t.id === a.task_id);
          if (t && t.status !== 'done') {
            await call('update_task', { task_id: t.id, status: 'done', notes: 'Completed by ' + a.name });
            finished.push(`**${a.name}** finished “${t.title}”`);
          }
        }
    await say(finished.length ? `${finished.join('; ')}. Output is in the project workspace.` : 'Noted — nothing else needs to change right now.', emit, sleep);
  }
  emit({ kind: 'result', text: '', isError: false, costUsd: 0, tokensIn: 1800, tokensOut: 240 });
}

async function mockWorker(o: TurnOpts, emit: (n: Norm) => void, sleep: (ms: number) => Promise<void>, stopped: () => boolean) {
  const plan = ['Understand the brief', 'Gather sources', 'Produce the deliverable', 'Verify and write report'];
  const todos = (done: number) =>
    emit({
      kind: 'todos',
      todos: plan.map((text, i) => ({ text, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })),
    });
  let n = 0;
  const tool = async (name: string, input: any, output: string, ms = rand(900, 2600)) => {
    if (stopped()) return;
    const toolId = `mock_${Date.now()}_${n++}`;
    emit({ kind: 'tool', toolId, name, input });
    await sleep(ms);
    emit({ kind: 'tool_result', toolId, output, isError: false });
  };

  await sleep(600);
  emit({ kind: 'thinking', text: 'The brief is clear enough to start. I will plan the work, gather what I need, then produce the deliverable.' });
  todos(0);
  await tool('Glob', { pattern: '**/*' }, 'No files found');
  todos(1);
  await tool('WebSearch', { query: 'best practices and prior art' }, '8 results');
  await tool('WebFetch', { url: 'https://example.com/guide' }, 'Fetched 12kB');
  emit({ kind: 'text', text: 'Found enough to proceed. Three approaches look viable; going with the simplest that meets the goal.' });
  await tool('Agent', { description: 'Cross-check the two strongest sources' }, 'Sources agree on the key points.', rand(2500, 5000));
  todos(2);
  await tool('Write', { file_path: `${o.cwd}/notes.md` }, 'File created');
  await tool('Bash', { command: 'wc -w notes.md && ls -la' }, '  412 notes.md');
  todos(3);
  await tool('Read', { file_path: `${o.cwd}/notes.md` }, '412 words');
  todos(4);
  if (stopped()) return;
  const report = `## Report\n\nDone. I surveyed the options and wrote up the result in \`${o.cwd}/notes.md\`.\n\n- **Approach:** the simplest of three viable options\n- **Verified:** re-read the output and cross-checked the two main sources\n- **Open:** nothing blocking`;
  emit({ kind: 'text', text: report });
  emit({ kind: 'result', text: report, isError: false, costUsd: 0, tokensIn: Math.round(rand(20000, 60000)), tokensOut: Math.round(rand(1500, 4000)) });
}
