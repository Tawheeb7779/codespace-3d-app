/**
 * The product's identity, read from the document the application ships.
 *
 * Two end-to-end suites used to assert the brand by name: `product.mjs` on the
 * tab title and the header, `platform.mjs` on the terminal's banner. Both
 * carried the string "TA CODE", and both went on carrying it after the product
 * was renamed — so the assertions failed while the application was correct,
 * which is the least useful way for a test to fail.
 *
 * The fix is not to write the new name in the same two places. `index.html`
 * declares the identity once, in `og:site_name`, because a crawler needs it in
 * a machine-readable form; that makes it the one honest source for a test to
 * read. A rename then updates the expectation on its own, and the assertions
 * keep their real value: that every surface agrees with that one declaration.
 *
 * Kept in `scripts/`, with its test beside it, which is where this repository
 * puts checks that are not part of the application bundle.
 */

/**
 * The product name from `og:site_name`.
 *
 * Throws rather than returning a default: a document that no longer declares
 * its own name is itself the defect, and a test that quietly substituted a
 * guess would hide it.
 */
export function readProductName(html) {
  const found = html.match(/<meta\s+property=["']og:site_name["']\s+content=["']([^"']+)["']/i);
  const name = found?.[1]?.trim();
  if (!name) {
    throw new Error('index.html declares no og:site_name, so the product has no name to check');
  }
  return name;
}

/**
 * The theme the document boots in, from `data-theme` on the root element.
 *
 * This decides which block of `src/index.css` a palette check should expect,
 * so it is read rather than assumed — a change to the shipped default would
 * otherwise make the palette check compare against the wrong theme and pass.
 */
export function readBootTheme(html) {
  const found = html.match(/<html[^>]*\sdata-theme=["']([^"']+)["']/i);
  const theme = found?.[1]?.trim();
  if (!theme) throw new Error('index.html sets no data-theme on <html>');
  return theme;
}

/**
 * Names the product no longer uses.
 *
 * Checked against rendered text, so a leftover from either earlier identity
 * fails loudly instead of sitting in a corner of a page nobody reads. Storage
 * keys are deliberately not covered: those kept the old spelling on purpose so
 * existing projects and settings survived the rename, and they are not
 * something a person reads.
 */
export const RETIRED_NAMES = [/\bTA\s*CODE\b/i, /\bForge\b/];

/** The first retired name present in `text`, or null. */
export function findRetiredName(text) {
  for (const pattern of RETIRED_NAMES) {
    const hit = text.match(pattern);
    if (hit) return hit[0];
  }
  return null;
}
