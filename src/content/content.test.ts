import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALL_SECTIONS, DOC_GROUPS, searchDocs } from '@/content/docs';
import { FAQ } from '@/content/faq';

describe('the documentation', () => {
  it('has a unique id for every section, so an anchor goes to one place', () => {
    const ids = ALL_SECTIONS.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('has no empty section', () => {
    for (const section of ALL_SECTIONS) {
      expect(section.title.length, section.id).toBeGreaterThan(0);
      expect(section.summary.length, section.id).toBeGreaterThan(0);
      expect(section.blocks.length, section.id).toBeGreaterThan(0);
    }
  });

  it('has no empty block, because a heading over nothing reads as a bug', () => {
    for (const section of ALL_SECTIONS) {
      for (const block of section.blocks) {
        if (block.kind === 'ul') {
          expect(block.items.length, section.id).toBeGreaterThan(0);
          for (const item of block.items) expect(item.trim().length).toBeGreaterThan(0);
        } else {
          expect(block.text.trim().length, section.id).toBeGreaterThan(0);
        }
      }
    }
  });

  it('every group is reachable and carries at least one section', () => {
    expect(DOC_GROUPS.length).toBeGreaterThan(0);
    for (const group of DOC_GROUPS) expect(group.sections.length, group.id).toBeGreaterThan(0);
  });

  it('keeps the section the footer links to', () => {
    // The footer points at /docs/getting-started. If that id is ever renamed,
    // this fails here rather than as a link that scrolls nowhere.
    expect(ALL_SECTIONS.map((s) => s.id)).toContain('getting-started');
  });
});

describe('searching the documentation', () => {
  it('finds a section by a word in its body, not only in its title', () => {
    const hits = searchDocs('esbuild');
    expect(hits.length).toBeGreaterThan(0);
  });

  it('ignores case and surrounding space', () => {
    expect(searchDocs('  MONACO ').length).toBe(searchDocs('monaco').length);
  });

  it('returns nothing for an empty query rather than everything', () => {
    expect(searchDocs('')).toEqual([]);
    expect(searchDocs('   ')).toEqual([]);
  });

  it('returns nothing for a word that is not there', () => {
    expect(searchDocs('zzzznotaword')).toEqual([]);
  });
});

describe('the FAQ', () => {
  it('has a unique id per entry', () => {
    const ids = FAQ.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('answers every question it asks', () => {
    for (const entry of FAQ) {
      expect(entry.question.trim().endsWith('?'), entry.id).toBe(true);
      expect(entry.answer.length, entry.id).toBeGreaterThan(0);
      for (const paragraph of entry.answer) expect(paragraph.trim().length).toBeGreaterThan(0);
    }
  });

  it('has enough entries for the landing page preview to slice four', () => {
    expect(FAQ.length).toBeGreaterThanOrEqual(4);
  });
});

/**
 * The failure this guards against is the one the site already had: a tidy
 * column of links pointing at addresses that answer with something else.
 * Rather than trust a reviewer to notice, the footer's own hrefs are read and
 * checked against the router and against what the deployment will rewrite.
 */
describe('every internal link in the footer resolves', () => {
  const footer = readFileSync('src/components/marketing/SiteFooter.tsx', 'utf8');
  const app = readFileSync('src/App.tsx', 'utf8');
  const vercel = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
    rewrites: Array<{ source: string }>;
  };

  const paths = [...footer.matchAll(/to: '(\/[^']*)'/g)]
    .map((match) => match[1])
    // An in-page anchor is a position on the home page, not a route.
    .map((path) => path.split('#')[0])
    .filter((path) => path.length > 1);

  it('finds the links to check', () => {
    expect(paths.length).toBeGreaterThan(0);
  });

  /** Does a route pattern — possibly with `:params` — cover this address? */
  const covers = (pattern: string, path: string) => {
    const expression = new RegExp(
      `^${pattern.replace(/:[^/]+/g, '[^/]+').replace(/\//g, '\\/')}$`,
    );
    return expression.test(path);
  };

  const routePatterns = [...app.matchAll(/path="(\/[^"]*)"/g)].map((match) => match[1]);

  it.each([...new Set(paths)])('%s is a route in App.tsx', (path) => {
    expect(routePatterns.some((pattern) => covers(pattern, path))).toBe(true);
  });

  it.each([...new Set(paths)])('%s is rewritten to index.html by Vercel', (path) => {
    // Without this the address returns the 404 page in production even though
    // the router knows it — the rewrite list is no longer a catch-all.
    const sources = vercel.rewrites.map((rule) => rule.source);
    expect(sources.some((source) => covers(source, path))).toBe(true);
  });
});

/**
 * A text link needs a hit area a finger can land on.
 *
 * `.tap-target` grows one to 32px on a coarse pointer with a pseudo-element,
 * which is why measuring the element itself in a browser under-reports it —
 * and why this is checked in the source instead. Twelve links added with the
 * public pages were missing it, measuring 16 to 20 pixels tall on a 360px
 * phone, under the 24px pointer-target minimum the IDE panes are already held
 * to.
 */
describe('every text link on the public pages can be tapped', () => {
  const FILES = [
    'src/routes/LandingPage.tsx',
    'src/routes/AboutPage.tsx',
    'src/routes/DocsPage.tsx',
    'src/routes/FaqPage.tsx',
    'src/routes/SupportPage.tsx',
    'src/routes/ChangelogPage.tsx',
    'src/routes/IntegrationsPage.tsx',
    'src/routes/DemosPage.tsx',
    'src/routes/NotFound.tsx',
    'src/components/marketing/SiteFooter.tsx',
    'src/components/marketing/SiteHeader.tsx',
  ];

  it.each(FILES)('%s', (file) => {
    const source = readFileSync(file, 'utf8');
    const offenders: string[] = [];
    // Only text links. A Link wrapping a <Button> takes its size from the
    // button, which has its own floor.
    for (const match of source.matchAll(/<(?:a|Link)\b[^>]*className="([^"]*)"[^>]*>/gs)) {
      const classes = match[1];
      const isTextLink = /\btext-|underline/.test(classes);
      if (isTextLink && !classes.includes('tap-target')) offenders.push(classes.slice(0, 60));
    }
    expect(offenders).toEqual([]);
  });
});
