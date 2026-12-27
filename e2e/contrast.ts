import type { Page } from '@playwright/test';

export interface Reading {
  text: string;
  className: string;
  ratio: number;
}

/**
 * The contrast of every text inside the elements that the selector finds, from the colours, backgrounds and opacities that
 * the browser uses. axe leaves text undecided when a picture or another layer is behind or over it, as on the canvas, and
 * which text that is depends on the fonts of the computer. This gives the same answer everywhere, also for text that is
 * outside the view.
 */
export function contrastOf(page: Page, selector: string): Promise<Reading[]> {
  return page.evaluate((wanted) => {
    type Colour = [number, number, number, number];
    const parse = (css: string): Colour => {
      const parts = /^rgba?\(([^)]+)\)$/.exec(css)?.[1]?.split(/[\s,/]+/).map(Number);
      if (!parts || parts.some(Number.isNaN)) throw new Error(`Cannot read the colour ${css}`);
      return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
    };
    const over = (top: Colour, below: Colour, alpha = top[3]): Colour => [0, 1, 2].map((i) => top[i]! * alpha + below[i]! * (1 - alpha)).concat(1) as Colour;
    const luminance = (c: Colour) => {
      const [r, g, b] = c.slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    /** The colours of the text and of what is behind it, painted from the page towards the element. */
    const paint = (chain: Element[], behind: Colour, text: Colour): [Colour, Colour] => {
      const [first, ...rest] = chain;
      if (!first) return [over(text, behind), behind];
      const style = getComputedStyle(first);
      const [front, back] = paint(rest, over(parse(style.backgroundColor), behind), text);
      const opacity = Number(style.opacity);
      return [over(front, behind, opacity), over(back, behind, opacity)];
    };
    return [...document.querySelectorAll(wanted)].flatMap((root) =>
      [root, ...root.querySelectorAll('*')]
        .filter((e) => [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim()))
        .map((e) => {
          const chain: Element[] = [];
          for (let at: Element | null = e; at; at = at.parentElement) chain.unshift(at);
          const [front, back] = paint(chain, [255, 255, 255, 1], parse(getComputedStyle(e).color));
          const [a, b] = [luminance(front), luminance(back)];
          return { text: e.textContent!.trim(), className: `${root.getAttribute('class')} > ${e.getAttribute('class')}`, ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 };
        }),
    );
  }, selector);
}
