// Which files open in Chief's own preview instead of the browser: Markdown is shown formatted (an
// agent's plan or report reads like a page), plain text as it is. Anything else opens as before.

export type PreviewKind = 'markdown' | 'text';

const MARKDOWN = new Set(['md', 'markdown', 'mdown', 'mkd']);
const TEXT = new Set(['txt', 'text', 'log', 'csv', 'tsv', 'json', 'yaml', 'yml', 'toml']);

/** How a file is previewed in Chief, by its name; null when it isn't. */
export function previewKind(path: string): PreviewKind | null {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  return MARKDOWN.has(ext) ? 'markdown' : TEXT.has(ext) ? 'text' : null;
}

/** The most of a file the preview shows; past this it says so and offers the whole file. */
export const PREVIEW_MAX = 400_000;

/** What the preview shows of a file's text: all of it, or the start and a note that there's more. */
export function previewText(text: string, max = PREVIEW_MAX): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}
