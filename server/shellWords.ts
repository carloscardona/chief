// How the shell will see a command's words, for Careful mode's "does this only look?" check
// (policy.ts). Splitting on spaces isn't enough: `find . '-delete'` and `find . -de\lete` both
// run `find . -delete`. Quotes and backslashes are undone here the way the shell does.

export interface Word {
  /** The word after quotes and backslashes are taken out. */
  text: string;
  /** The shell may turn it into something else: a `$` outside single quotes, or an unquoted
   *  wildcard (`*`, `?`, `[`) in a word that could match a file named like an option
   *  (`*`, `-de*`, but not `src/*.ts`). */
  dynamic: boolean;
}

/** One simple command's words, or null when it can't be read for sure (an unclosed quote, or a
 *  backslash at the very end). Separators (`;`, `|`, `&&`) are split off before this is called. */
export function shellWords(cmd: string): Word[] | null {
  const out: Word[] = [];
  let text = '';
  let dynamic = false;
  let inWord = false;
  const end = () => {
    if (inWord) out.push({ text, dynamic });
    text = '';
    dynamic = inWord = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (/\s/.test(ch)) {
      end();
      continue;
    }
    inWord = true;
    if (ch === '\\') {
      if (i + 1 >= cmd.length) return null;
      text += cmd[++i];
    } else if (ch === "'") {
      const close = cmd.indexOf("'", i + 1);
      if (close < 0) return null;
      text += cmd.slice(i + 1, close);
      i = close;
    } else if (ch === '"') {
      let j = i + 1;
      for (; j < cmd.length && cmd[j] !== '"'; j++) {
        if (cmd[j] === '\\' && /["\\$`]/.test(cmd[j + 1] ?? '')) text += cmd[++j];
        else {
          if (cmd[j] === '$') dynamic = true;
          text += cmd[j];
        }
      }
      if (j >= cmd.length) return null;
      i = j;
    } else {
      if (ch === '$') dynamic = true;
      if (/[*?[]/.test(ch) && (!text || text.startsWith('-'))) dynamic = true;
      text += ch;
    }
  }
  end();
  return out;
}
