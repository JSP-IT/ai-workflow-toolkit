/** A piece of HTML or XML: text between tags, or a tag. The name of a tag is in lower case. */
export type Piece = { text: string } | { name: string; closing: boolean; empty: boolean };

/** What these elements contain is not text for a reader. A browser reads scripts and styles to their end tag in the same way. */
const HIDDEN = new Set(['script', 'style', 'template', 'noscript']);

/**
 * Splits markup in one pass, so the time grows with the length and not faster, whatever the markup is. As in a browser, "<"
 * begins a tag only before a letter, "/", "!" or "?", ">" inside a quoted attribute does not end a tag, and a tag, comment
 * or hidden element without an end reaches to the end. The texts together never have a tag: a "<" that is left over is kept
 * only before a space, a digit or "=", as in "a < b".
 */
export function* pieces(source: string, hidden: ReadonlySet<string> = HIDDEN): Generator<Piece> {
  /** The place after the next match, or the end. */
  const after = (pattern: RegExp, from: number): number => {
    pattern.lastIndex = from;
    return pattern.exec(source) ? pattern.lastIndex : source.length;
  };
  const endOfTag = (from: number): number => {
    const next = />|=\s*(["'])/g;
    next.lastIndex = from;
    for (let found = next.exec(source); found; found = next.exec(source)) {
      if (!found[1]) return next.lastIndex;
      const quote = source.indexOf(found[1], next.lastIndex);
      if (quote < 0) break;
      next.lastIndex = quote + 1;
    }
    return source.length;
  };
  let at = 0;
  while (at < source.length) {
    const open = source.indexOf('<', at);
    if (open !== at) yield { text: source.slice(at, open < 0 ? undefined : open) };
    if (open < 0) return;
    const next = source[open + 1] ?? '';
    if (source.startsWith('<!--', open)) at = after(/--!?>/g, open + 2);
    else if (next === '!' || next === '?') at = after(/>/g, open);
    else if (/[a-z/]/i.test(next)) {
      const closing = next === '/';
      const nameAt = open + (closing ? 2 : 1);
      const name = /[^\s/>]*/y;
      name.lastIndex = nameAt;
      const tag = name.exec(source)![0].toLowerCase();
      at = endOfTag(nameAt + tag.length);
      yield { name: tag, closing, empty: source[at - 2] === '/' };
      if (!closing && hidden.has(tag)) {
        at = after(new RegExp(`</${tag}(?=[\\s/>])`, 'gi'), at);
        if (at < source.length) at = endOfTag(at);
      }
    } else {
      if (/[\s\d=]/.test(next)) yield { text: '<' };
      at = open + 1;
    }
  }
}
