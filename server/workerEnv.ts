// What an agent's process may see of Chief's environment. Built from an allowlist: the basics a
// shell and the usual developer tools need, plus the agent's own provider's sign-in. Everything
// else (GH_TOKEN, cloud keys, another provider's key) stays out. A variable an agent should have
// anyway can be granted by name in CHIEF_WORKER_ENV, e.g. CHIEF_WORKER_ENV=GH_TOKEN.
// Your SSH agent is one of those: it signs as you for whatever asks, so it's a grant
// (CHIEF_WORKER_ENV=SSH_AUTH_SOCK), not a basic. So is a proxy address with a password in it.

/** Names every agent keeps: where things are, language, terminal, network setup. None hold a secret. */
const BASICS = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'TERM',
  'COLORTERM',
  'TMPDIR',
  'TZ',
  '__CF_USER_TEXT_ENCODING',
  // Networks that need a proxy or their own certificates. A proxy address with a password in it is
  // left out unless granted (hasLogin).
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'REQUESTS_CA_BUNDLE',
  // Where developer tools are installed.
  'DEVELOPER_DIR',
  'SDKROOT',
  'JAVA_HOME',
  'GOPATH',
  'GOROOT',
  'CARGO_HOME',
  'RUSTUP_HOME',
  'PYENV_ROOT',
  'VIRTUAL_ENV',
  'NVM_DIR',
  'VOLTA_HOME',
  'BUN_INSTALL',
  'PNPM_HOME',
  'ANDROID_HOME',
  'HOMEBREW_PREFIX',
]);
const BASIC_PREFIX = /^(LC_|XDG_)/;

/** Each provider's own settings and sign-in, kept only for that provider's agents. */
const OWN = {
  claude: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  codex: ['CODEX_HOME', 'OPENAI_API_KEY'],
} as const;
export type CliProvider = keyof typeof OWN;

/** Variables the user granted every agent by name (CHIEF_WORKER_ENV=GH_TOKEN,NPM_TOKEN). */
export const granted = (from: NodeJS.ProcessEnv = process.env) =>
  String(from.CHIEF_WORKER_ENV ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s));

const PROXY = /^(https?|all)_proxy$/i;
/** A proxy address like http://alex:secret@proxy:8080, which carries a sign-in. */
const hasLogin = (v: string) => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(v.trim()) || /^[^/?#:]+:[^/?#]*@/.test(v.trim());

/** The environment for a process that runs as `providers` (none: a local or OpenRouter model, whose
 *  connection Chief sets itself). */
export function workerEnv(providers: CliProvider[], from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keep = new Set<string>([...providers.flatMap((p) => OWN[p]), ...granted(from)]);
  const basic = (k: string, v: string) => (BASICS.has(k) || BASIC_PREFIX.test(k)) && !(PROXY.test(k) && hasLogin(v));
  return Object.fromEntries(Object.entries(from).filter(([k, v]) => v !== undefined && (keep.has(k) || basic(k, v))));
}

/** Every way Claude Code signs in to Anthropic. A local model or OpenRouter must never get one, even
 *  one granted to every agent: it would be sent to that address. */
const ANTHROPIC_SIGN_IN = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS'];
export function withoutAnthropicSignIn(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  for (const k of ANTHROPIC_SIGN_IN) delete env[k];
  return env;
}
