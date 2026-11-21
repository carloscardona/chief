// Chief's tokens and keys (n8n tokens, the events secret, the bot webhook key, the phone-alert key,
// the Brave key) live in the macOS Keychain. The config files in ~/.chief hold only
// "keychain:<name>" in their place, so a backup, a sync tool or an agent reading those files finds
// nothing it can use, and Codex's sandbox can't reach the Keychain at all.
//
// Everything goes through /usr/bin/security, which created the items, so macOS never asks.
// The Keychain is used only for the real ~/.chief: tests and test copies (CHIEF_HOME set) keep
// secrets in their own files. CHIEF_SECRETS=file|keychain overrides that.
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const SECURITY = '/usr/bin/security';
const SERVICE = process.env.CHIEF_KEYCHAIN_SERVICE || 'Chief';
export const MARK = 'keychain:';

// The account's real home folder (not $HOME, which a test copy may point elsewhere): the Keychain
// belongs to it, and a stand-in home has none (macOS would offer to "reset" the user's keychain).
const accountHome = os.userInfo().homedir;
const realHome = os.homedir() === accountHome && (!process.env.CHIEF_HOME || path.resolve(process.env.CHIEF_HOME) === path.join(accountHome, '.chief'));
const mode = process.env.CHIEF_SECRETS || (process.platform === 'darwin' && realHome ? 'keychain' : 'file');
export const usingKeychain = () => mode === 'keychain';

/** Values read or saved this run. */
const cache = new Map<string, string>();

function read(name: string): string | undefined {
  try {
    const out = execFileSync(SECURITY, ['find-generic-password', '-s', SERVICE, '-a', name, '-w'], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.replace(/\n$/, '');
  } catch {
    return undefined;
  }
}

/** Save one secret, then read it back to be sure. Throws if the Keychain didn't take it. */
function put(name: string, value: string) {
  if (!/^[\w.-]+$/.test(name)) throw new Error(`Bad secret name: ${name}`);
  if (/["\\\r\n]/.test(value)) {
    // Can't be quoted for security's own command line; pass it as an argument instead.
    execFileSync(SECURITY, ['add-generic-password', '-U', '-s', SERVICE, '-a', name, '-w', value], { timeout: 10_000, stdio: 'ignore' });
  } else {
    // On stdin, so the value never shows in the process list.
    execFileSync(SECURITY, ['-i'], { input: `add-generic-password -U -s "${SERVICE}" -a "${name}" -w "${value}"\n`, timeout: 10_000, stdio: ['pipe', 'ignore', 'ignore'] });
  }
  if (read(name) !== value) throw new Error(`The Keychain didn't keep ${name}`);
  cache.set(name, value);
}

/** What to write in a config file for this secret: "keychain:<name>", or the value itself when the
 *  Keychain isn't in use or refused it (nothing is ever lost). */
export function hide(name: string, value: string | undefined): string | undefined {
  if (!value || !usingKeychain() || value.startsWith(MARK)) return value;
  if (cache.get(name) === value) return MARK + name;
  try {
    put(name, value);
    return MARK + name;
  } catch (e: any) {
    console.error(`[chief] couldn't save ${name} in the Keychain, keeping it in the file: ${e.message}`);
    return value;
  }
}

/** The real value of something read from a config file. If the Keychain can't give it (locked,
 *  or the item was deleted), the "keychain:" mark stays, so saving the file again never erases it. */
export function reveal(name: string, v: string | undefined): string | undefined {
  if (!v || !v.startsWith(MARK)) return v;
  const key = v.slice(MARK.length) || name;
  const got = cache.get(key) ?? read(key);
  if (got === undefined) {
    console.error(`[chief] couldn't read ${key} from the Keychain (is it locked?). Paste it again in Settings if this keeps happening.`);
    return v;
  }
  cache.set(key, got);
  return got;
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** A shell command that prints a secret, for a program that fetches its key itself (Claude Code's
 *  apiKeyHelper), so the key is never in an agent's environment. From the Keychain, or, when the
 *  Keychain isn't used, from the "key" field of the JSON file that holds it. */
export function printCommand(name: string, file: string): string {
  if (!/^[\w.-]+$/.test(name)) throw new Error(`Bad secret name: ${name}`);
  // Both print a newline after the value; keys never contain one.
  const print = usingKeychain() ? `${SECURITY} find-generic-password -s ${shq(SERVICE)} -a ${shq(name)} -w` : `/usr/bin/plutil -extract key raw -o - ${shq(file)}`;
  return `${print} | /usr/bin/tr -d '\\n'`;
}

/** A value in a file that should be in the Keychain but isn't yet. */
export const isPlain = (v: string | undefined) => !!v && usingKeychain() && !v.startsWith(MARK);

/** A value that couldn't be read back from the Keychain. */
export const isMissing = (v: string | undefined) => !!v && v.startsWith(MARK);

/** Remove a secret that's no longer used (only ones this run has seen). */
export function forget(name: string) {
  if (!usingKeychain() || !cache.has(name)) return;
  cache.delete(name);
  try {
    execFileSync(SECURITY, ['delete-generic-password', '-s', SERVICE, '-a', name], { timeout: 10_000, stdio: 'ignore' });
  } catch {
    /* already gone */
  }
}
