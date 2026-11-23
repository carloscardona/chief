// The main chat's one line about work that came back in a project's conversation: the gist of
// Chief's reply there (its first sentence or two), linked to the conversation. One line per Chief
// reply, however many agents reported in it, so the main chat isn't a list of "finished" notices.

/** Chief's reply cut to a line: its first paragraph, without markdown, at most `max` characters. */
export function gist(reply: string, max = 220): string {
  const first =
    reply
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .find((p) => p && !/^#{1,6}\s/.test(p) && !/^[-*_]{3,}$/.test(p)) ?? '';
  const plain = first
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end >= 40 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).trimEnd()}…`;
}

/** The line for the main chat after Chief's turn in a project's conversation: the gist of its
 *  reply, or, if it had none, what came back (e.g. "Researcher finished"). */
export function mainLine(project: string, reply: string, labels: string[]): string {
  const g = gist(reply);
  if (g) return `${project}: ${g}`;
  const uniq = [...new Set(labels.filter(Boolean))];
  return `${project}: ${uniq.length ? uniq.join(', ') : 'update'}`;
}
