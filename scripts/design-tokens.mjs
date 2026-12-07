/**
 * Read the design tokens a theme declares, so a browser can be held to them.
 *
 * The end-to-end suite used to assert the palette by writing three RGB triples
 * into the test. That assertion passed for exactly as long as nobody changed
 * the palette, and when the brand moved to green and black it failed while the
 * application was right — the test was the thing that was wrong, and the only
 * information it had really carried was "somebody edited the stylesheet".
 *
 * What the step was named for is worth keeping: that the colours the browser
 * actually paints are the colours the stylesheet declares. A `--c-*` token can
 * be shadowed by a later rule, lost to a typo in a selector, or dropped by a
 * build that mangles the custom-property syntax, and none of that shows up in
 * a unit test or a type check. So the expectation is read from
 * `src/index.css` at run time and compared against `getComputedStyle`, and no
 * colour value is written down here at all.
 *
 * Kept in `scripts/` with its test beside it, which is where this repository
 * puts the standalone checks that are not part of the application bundle.
 */

/** Remove `/* … *​/` comments so a value cannot pick one up. */
function withoutComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Collapse whitespace so `8  11 9` and `8 11 9` compare equal. */
export function normalizeTokenValue(value) {
  return String(value).trim().replace(/\s+/g, ' ');
}

/**
 * The `--c-*` tokens a theme's own rule block declares.
 *
 * `selector` is matched against the comma-separated list in front of the
 * block, so the dark theme is found whether it is written as `:root` or as
 * `[data-theme='forge-dark']`. Quote style is normalised, because a stylesheet
 * is free to use either and a test should not care.
 *
 * Returns a Map rather than an object so a caller cannot confuse a token name
 * with an inherited property name such as `constructor`.
 */
export function parseThemeTokens(css, selector) {
  const wanted = normalizeSelector(selector);
  const tokens = new Map();

  for (const block of blocks(withoutComments(css))) {
    if (!block.selectors.includes(wanted)) continue;
    for (const match of block.body.matchAll(/(--c-[a-z0-9-]+)\s*:\s*([^;}]+)/gi)) {
      // Later declarations win, exactly as the cascade would resolve them
      // within one block.
      tokens.set(match[1], normalizeTokenValue(match[2]));
    }
  }

  return tokens;
}

function normalizeSelector(selector) {
  return selector.trim().replace(/["']/g, "'").replace(/\s+/g, ' ');
}

/**
 * Split a stylesheet into `{ selectors, body }` pairs, one level deep.
 *
 * This is not a CSS parser and does not try to be. It handles the one shape
 * the token blocks are written in — a selector list, a brace, declarations —
 * and skips anything whose body contains a nested block, so an `@layer` or
 * `@media` wrapper cannot be mistaken for a rule that declares tokens.
 */
function blocks(css) {
  const out = [];
  let index = 0;

  while (index < css.length) {
    const open = css.indexOf('{', index);
    if (open === -1) break;
    const close = css.indexOf('}', open);
    if (close === -1) break;

    const next = css.indexOf('{', open + 1);
    // A nested block starts before this one ends: the text in front of `open`
    // is a wrapper (`@layer base`, `@media …`), not a rule. Step inside it.
    if (next !== -1 && next < close) {
      index = open + 1;
      continue;
    }

    const prelude = css.slice(lastBoundary(css, open), open);
    out.push({
      selectors: prelude
        .split(',')
        .map(normalizeSelector)
        .filter(Boolean),
      body: css.slice(open + 1, close),
    });
    index = close + 1;
  }

  return out;
}

/** Where the selector list in front of `open` begins. */
function lastBoundary(css, open) {
  let start = 0;
  for (const boundary of ['}', '{', ';']) {
    const at = css.lastIndexOf(boundary, open - 1);
    if (at + 1 > start) start = at + 1;
  }
  return start;
}

/**
 * Compare declared tokens against what a browser reports.
 *
 * `rendered` is a plain object of token name to computed value, as read with
 * `getComputedStyle(document.documentElement).getPropertyValue(name)`.
 *
 * Returns one entry per token that does not agree. An empty array is the pass.
 * A token the browser reports as empty is listed as `missing` rather than as a
 * mismatch: the two have different causes — a dropped declaration against a
 * changed value — and saying which it was is the whole use of the check.
 */
export function compareTokens(declared, rendered) {
  const faults = [];

  for (const [name, expected] of declared) {
    const actual = normalizeTokenValue(rendered[name] ?? '');
    if (!actual) {
      faults.push({ token: name, kind: 'missing', expected, actual: '' });
      continue;
    }
    if (actual !== expected) {
      faults.push({ token: name, kind: 'mismatch', expected, actual });
    }
  }

  return faults;
}

/** One line a human can read, for a failing assertion's message. */
export function describeFaults(faults) {
  return faults
    .map((fault) =>
      fault.kind === 'missing'
        ? `${fault.token} is not set in the browser (stylesheet says ${fault.expected})`
        : `${fault.token} is ${fault.actual}, stylesheet says ${fault.expected}`,
    )
    .join('; ');
}
