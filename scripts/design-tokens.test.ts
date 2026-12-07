import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain module, shared with the end-to-end suite, which
// cannot import TypeScript.
import {
  compareTokens,
  describeFaults,
  normalizeTokenValue,
  parseThemeTokens,
} from './design-tokens.mjs';

/**
 * The check that replaced three hard-coded RGB triples in `e2e/product.mjs`.
 *
 * The old assertion stated the palette's values inside the test, so it failed
 * the moment the brand changed — while the application was correct. These
 * tests hold the replacement to the property that actually matters: it must
 * pass when the browser agrees with the stylesheet, and it must **fail** when
 * a token is changed on one side only. A comparison that cannot fail is not a
 * check, and that is the specific way the previous version was useless after
 * being "fixed" to match the current colours.
 *
 * No colour value is asserted here either. Every expectation is derived from
 * `src/index.css` as it stands, so this file does not need editing when the
 * palette changes — which is the point.
 */

const CSS = readFileSync('src/index.css', 'utf8');
const DARK = parseThemeTokens(CSS, ':root');

/** What a browser in agreement with the stylesheet would report. */
const renderedFrom = (tokens: Map<string, string>) => Object.fromEntries(tokens);

describe('reading the tokens a theme declares', () => {
  it('finds the dark theme inside its @layer wrapper', () => {
    // The tokens live in `@layer base { :root, [data-theme='forge-dark'] { … } }`.
    // A reader that stopped at the layer's own brace would find nothing.
    expect(DARK.size).toBeGreaterThan(10);
  });

  it('finds the same block through either of its selectors', () => {
    expect(parseThemeTokens(CSS, "[data-theme='forge-dark']")).toEqual(DARK);
  });

  it('reads the light theme separately, and it is a different palette', () => {
    const light = parseThemeTokens(CSS, "[data-theme='forge-light']");
    expect(light.size).toBe(DARK.size);
    expect(light.get('--c-canvas')).not.toBe(DARK.get('--c-canvas'));
  });

  it('declares every token in both themes, so neither falls back to the other', () => {
    const light = parseThemeTokens(CSS, "[data-theme='forge-light']");
    expect([...DARK.keys()].filter((name) => !light.has(name))).toEqual([]);
  });

  it('returns nothing for a selector that is not in the stylesheet', () => {
    expect(parseThemeTokens(CSS, "[data-theme='no-such-theme']").size).toBe(0);
  });

  it('ignores a value written inside a comment', () => {
    const tokens = parseThemeTokens(
      ':root { --c-canvas: 1 2 3; /* --c-canvas: 9 9 9; */ }',
      ':root',
    );
    expect(tokens.get('--c-canvas')).toBe('1 2 3');
    expect(tokens.size).toBe(1);
  });

  it('takes the last declaration when a block sets one token twice', () => {
    const tokens = parseThemeTokens(':root { --c-ink: 1 1 1; --c-ink: 2 2 2; }', ':root');
    expect(tokens.get('--c-ink')).toBe('2 2 2');
  });

  it('does not take a token from a different theme block', () => {
    const css = ":root { --c-ink: 1 1 1; } [data-theme='x'] { --c-ink: 9 9 9; }";
    expect(parseThemeTokens(css, ':root').get('--c-ink')).toBe('1 1 1');
    expect(parseThemeTokens(css, "[data-theme='x']").get('--c-ink')).toBe('9 9 9');
  });
});

describe('comparing the browser against the stylesheet', () => {
  it('passes when the browser reports what the stylesheet declares', () => {
    expect(compareTokens(DARK, renderedFrom(DARK))).toEqual([]);
  });

  it('tolerates the whitespace a browser may hand back', () => {
    const spaced = Object.fromEntries(
      [...DARK].map(([name, value]) => [name, `  ${value.replace(/ /g, '  ')}  `]),
    );
    expect(compareTokens(DARK, spaced)).toEqual([]);
    expect(normalizeTokenValue('  8   11 9 ')).toBe('8 11 9');
  });

  /**
   * The regression this file exists for.
   *
   * If the comparison cannot notice a changed token, it is decoration. One
   * token is moved on the browser's side and the fault must name that token
   * and no other.
   */
  it('detects a changed token, and names it', () => {
    const rendered = renderedFrom(DARK);
    const token = '--c-accent';
    const declared = DARK.get(token);
    rendered[token] = '255 0 255';

    const faults = compareTokens(DARK, rendered);
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ token, kind: 'mismatch', actual: '255 0 255' });
    expect(faults[0].expected).toBe(declared);
    expect(describeFaults(faults)).toContain(token);
  });

  it('detects a changed token whichever one it is', () => {
    // Not just the accent: every token the stylesheet declares is covered, so
    // a palette edit cannot slip through on a colour the test forgot.
    for (const token of DARK.keys()) {
      const rendered = renderedFrom(DARK);
      rendered[token] = '1 2 3';
      const faults = compareTokens(DARK, rendered);
      expect(faults.map((fault: { token: string }) => fault.token), token).toEqual([token]);
    }
  });

  it('reports a token the browser never set as missing, not as a mismatch', () => {
    const rendered = renderedFrom(DARK);
    delete rendered['--c-canvas'];
    const faults = compareTokens(DARK, rendered);
    expect(faults).toHaveLength(1);
    expect(faults[0]).toMatchObject({ token: '--c-canvas', kind: 'missing' });
    expect(describeFaults(faults)).toContain('not set in the browser');
  });

  it('reports every fault, not only the first', () => {
    const rendered = renderedFrom(DARK);
    rendered['--c-canvas'] = '0 0 0';
    rendered['--c-ink'] = '0 0 0';
    expect(compareTokens(DARK, rendered)).toHaveLength(2);
  });

  it('ignores a token the browser sets that the stylesheet does not declare', () => {
    // A third-party stylesheet adding its own custom property is not this
    // check's business; only the declared palette is.
    expect(compareTokens(DARK, { ...renderedFrom(DARK), '--c-not-ours': '1 2 3' })).toEqual([]);
  });
});
