import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain module, shared with the end-to-end suites, which
// cannot import TypeScript.
import {
  RETIRED_NAMES,
  findRetiredName,
  readBootTheme,
  readProductName,
} from './product-identity.mjs';

/**
 * The identity two end-to-end suites now read instead of hard-coding.
 *
 * The failure being guarded against is specific: `index.html` quietly loses
 * the declaration the suites depend on, and the suites then either crash with
 * something unhelpful or — worse — fall back to a default and pass while the
 * document no longer names the product at all. These tests pin the reader to
 * throwing in that case, and pin the real document to still declaring both
 * things.
 */

const INDEX_HTML = readFileSync('index.html', 'utf8');

describe('the product name', () => {
  it('is declared in the document the application ships', () => {
    expect(readProductName(INDEX_HTML)).toMatch(/\S/);
  });

  it('is not one of the names the product retired', () => {
    // The whole reason the old assertions failed. If this ever passes a
    // retired name, the rename regressed in the one place the tests trust.
    expect(findRetiredName(readProductName(INDEX_HTML))).toBeNull();
  });

  it('matches the name in the tab title, so the two cannot drift apart', () => {
    const title = (INDEX_HTML.match(/<title>([^<]*)<\/title>/) ?? [])[1] ?? '';
    expect(title).toContain(readProductName(INDEX_HTML));
  });

  it('reads the content attribute whichever quote style is used', () => {
    expect(readProductName(`<meta property='og:site_name' content='Example'>`)).toBe('Example');
    expect(readProductName(`<meta property="og:site_name" content="Example">`)).toBe('Example');
  });

  it('throws when the document declares no name, rather than guessing one', () => {
    expect(() => readProductName('<html><head></head></html>')).toThrow(/og:site_name/);
    expect(() => readProductName('<meta property="og:site_name" content="  ">')).toThrow();
  });
});

describe('the boot theme', () => {
  it('is declared on the root element', () => {
    expect(readBootTheme(INDEX_HTML)).toMatch(/\S/);
  });

  it('is the theme the stylesheet has a block for', () => {
    const css = readFileSync('src/index.css', 'utf8');
    expect(css).toContain(`[data-theme='${readBootTheme(INDEX_HTML)}']`);
  });

  it('is taken from <html>, not from some other element that carries the attribute', () => {
    const html = `<html lang="en" data-theme="real"><body><div data-theme="decoy"></div></body></html>`;
    expect(readBootTheme(html)).toBe('real');
  });

  it('throws when no theme is set', () => {
    expect(() => readBootTheme('<html lang="en"></html>')).toThrow(/data-theme/);
  });
});

describe('retired names', () => {
  it('finds a retired name in rendered text', () => {
    expect(findRetiredName('Welcome to TA CODE')).toBe('TA CODE');
    expect(findRetiredName('built on Forge')).toBe('Forge');
  });

  it('matches the old name however it was spaced or cased', () => {
    // The space was never part of the name, only of how it was typeset, so
    // all of these are the same leftover and all of them should be caught.
    expect(findRetiredName('TACODE shell')).toBe('TACODE');
    expect(findRetiredName('tacode')).toBe('tacode');
    expect(findRetiredName('ta code')).toBe('ta code');
    expect(findRetiredName('Ta  Code')).toBe('Ta  Code');
  });

  it('needs a word boundary, so it does not fire inside a longer word', () => {
    expect(findRetiredName('metacoded')).toBeNull();
  });

  it('does not fire on an unrelated word that merely contains one', () => {
    // "forged" is a word people write about commits and signatures.
    expect(findRetiredName('a forged commit')).toBeNull();
    expect(findRetiredName('reforge')).toBeNull();
  });

  it('returns null for text with nothing retired in it', () => {
    expect(findRetiredName('ElvoCode shell — ready')).toBeNull();
    expect(RETIRED_NAMES.length).toBeGreaterThan(0);
  });
});
