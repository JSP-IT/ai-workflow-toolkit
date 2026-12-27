/**
 * The tags of a page that hold scripts or styles in the page itself, which the Content-Security-Policy refuses: script
 * without src, style, and any tag with a style attribute.
 */
export function inlineCode(html: string): string[] {
  return [...html.matchAll(/<([a-z][^\s/>]*)[^>]*>/gi)]
    .filter(([tag, name]) => /^style$/i.test(name!) || /\sstyle\s*=/i.test(tag) || (/^script$/i.test(name!) && !/\ssrc\s*=/i.test(tag)))
    .map(([tag]) => tag);
}
