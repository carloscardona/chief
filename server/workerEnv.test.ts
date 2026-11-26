// Run with: npx tsx server/workerEnv.test.ts
// What an agent's process sees of Chief's environment (workerEnv.ts): an allowlist, not a copy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-workerenv-test-'));
process.env.CHIEF_HOME = home;
process.env.CHIEF_MOCK = '1';

let fails = 0;
const t = (label: string, good: boolean, got?: unknown) => {
  if (!good) fails++;
  console.log(good ? 'ok  ' : 'FAIL', label, got === undefined ? '' : `→ ${JSON.stringify(got)}`);
};

// What a typical Mac's environment might hold when Chief starts.
const parent: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/alex',
  LANG: 'en_US.UTF-8',
  LC_ALL: 'en_US.UTF-8',
  TMPDIR: '/tmp/',
  SSH_AUTH_SOCK: '/tmp/ssh.sock',
  HTTPS_PROXY: 'http://proxy.example.com:8080',
  GH_TOKEN: 'tok',
  GITHUB_TOKEN: 'tok',
  AWS_ACCESS_KEY_ID: 'tok',
  AWS_SECRET_ACCESS_KEY: 'tok',
  NPM_TOKEN: 'tok',
  ANTHROPIC_API_KEY: 'tok',
  ANTHROPIC_AUTH_TOKEN: 'tok',
  ANTHROPIC_BASE_URL: 'https://gateway.example.com',
  CLAUDE_CODE_ENTRYPOINT: 'cli',
  CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work',
  OPENAI_API_KEY: 'tok',
  CODEX_HOME: '/Users/alex/.codex',
};

const { workerEnv, granted } = await import('./workerEnv.ts');
const SECRETS = ['GH_TOKEN', 'GITHUB_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'NPM_TOKEN'];

const claude = workerEnv(['claude'], parent);
t(
  'an agent keeps the basics (PATH, HOME, language, temp folder, proxy, SSH agent)',
  ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'HTTPS_PROXY', 'SSH_AUTH_SOCK'].every((k) => claude[k] === parent[k]),
);
t(
  'GitHub, AWS and npm tokens don’t reach any agent',
  SECRETS.every((k) => !(k in claude) && !(k in workerEnv(['codex'], parent)) && !(k in workerEnv([], parent))),
);
t('a Claude agent keeps its own sign-in and settings folder', claude.ANTHROPIC_API_KEY === 'tok' && claude.ANTHROPIC_AUTH_TOKEN === 'tok' && claude.CLAUDE_CONFIG_DIR === parent.CLAUDE_CONFIG_DIR);
t('…but not OpenAI’s key', !('OPENAI_API_KEY' in claude));
t('…nor a Claude Code session’s own settings (they’d override the user’s login)', !('CLAUDE_CODE_ENTRYPOINT' in claude) && !('ANTHROPIC_BASE_URL' in claude));
const codex = workerEnv(['codex'], parent);
t(
  'a Codex agent keeps its own, and not Anthropic’s',
  codex.OPENAI_API_KEY === 'tok' && codex.CODEX_HOME === parent.CODEX_HOME && !('ANTHROPIC_API_KEY' in codex) && !('ANTHROPIC_AUTH_TOKEN' in codex),
);
t('a variable can be granted to every agent by name', workerEnv(['claude'], { ...parent, CHIEF_WORKER_ENV: 'GH_TOKEN, NPM_TOKEN' }).GH_TOKEN === 'tok');
t('…only by a plain name', granted({ CHIEF_WORKER_ENV: 'GH_TOKEN,$(x),A B,,NPM_TOKEN' }).join() === 'GH_TOKEN,NPM_TOKEN');

// The environments runTurn hands each kind of agent.
Object.assign(process.env, { GH_TOKEN: 'tok', ANTHROPIC_AUTH_TOKEN: 'tok', ANTHROPIC_API_KEY: 'tok', OPENAI_API_KEY: 'tok' });
const { hostedEnv, localEnv } = await import('./providers.ts');
const hosted = hostedEnv({ model: 'm', hosted: { baseUrl: 'https://openrouter.example.com/api', keyCommand: 'echo tok' } });
t('an OpenRouter agent gets neither Anthropic token nor GH_TOKEN', !('ANTHROPIC_AUTH_TOKEN' in hosted) && !('ANTHROPIC_API_KEY' in hosted) && !('GH_TOKEN' in hosted) && !('OPENAI_API_KEY' in hosted));
const local = localEnv({ model: 'qwen', localBaseUrl: 'http://192.168.1.20:1234' });
t(
  'a local-model agent gets no Anthropic token to send to the model’s address',
  !('ANTHROPIC_AUTH_TOKEN' in local) && local.ANTHROPIC_API_KEY === 'lm-studio' && !('GH_TOKEN' in local),
  local.ANTHROPIC_API_KEY,
);

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
