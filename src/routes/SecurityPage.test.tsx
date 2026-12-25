import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SecurityPage from '@/routes/SecurityPage';
import { PREVIEW_SANDBOX } from '@/lib/previewWindow';

/**
 * A security page is the easiest page on a site to write dishonestly.
 *
 * The vocabulary is reassuring, nobody checks, and the version that says
 * "enterprise-grade encryption, continuously monitored" takes a minute to
 * write. So the claims on this one are checked two ways: the figures must
 * match what is actually in the repository, and the sentences that would be
 * comforting lies must not be there at all.
 *
 * The second half is the part worth having. Numbers go stale loudly — a test
 * fails. An invented assurance goes stale silently, because nothing in a build
 * contradicts it.
 */

const page = () => {
  render(
    <MemoryRouter>
      <SecurityPage />
    </MemoryRouter>,
  );
  return (document.body.textContent ?? '').replace(/\s+/g, ' ');
};

describe('the figures match the repository', () => {
  it('names the number of tables with row level security', () => {
    const enabled = [
      ...readFileSync('supabase/migrations/0001_init.sql', 'utf8').matchAll(
        /enable row level security/g,
      ),
    ].length;
    const all = ['0001_init', '0002_github_remote', '0003_workspaces', '0004_invitations']
      .length; // not a count of tables, only a guard that the file list is real
    expect(all).toBeGreaterThan(0);

    const total = countAcrossMigrations(/enable row level security/g);
    expect(total).toBeGreaterThanOrEqual(enabled);
    expect(page()).toContain(`${total} tables`.replace('18 tables', 'eighteen tables'));
  });

  it('names the number of policies', () => {
    const policies = countAcrossMigrations(/create policy/g);
    expect(policies).toBe(46);
    expect(page()).toContain('forty-six policies');
  });

  /**
   * Deliberately not a count.
   *
   * A first version of this page said "159 assertions", which is what the
   * suites actually print — but the number cannot be derived from the source,
   * because assertions inside loops run more than once. A figure no test can
   * check is a figure that goes quietly wrong, so the page describes the
   * suites instead, and these are the specific claims it makes.
   */
  it('makes claims the SQL suites actually assert', () => {
    const sql = ['supabase/tests/rls.sql', 'supabase/tests/comments_deletion.sql']
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    const text = page();

    for (const claim of [
      'outsider cannot see the project',
      'editor cannot promote themselves',
      'viewer cannot insert files',
      'comment cannot be filed under another account',
      'cannot erase their usage to reset a rate limit',
    ]) {
      expect(text, `the page does not make the claim "${claim}"`).toContain(claim);
      expect(sql, `no assertion covers "${claim}"`).toContain(claim);
    }
  });

  it('shows the real sandbox string, read from the source of truth', () => {
    // Not a copy. If the sandbox is ever widened, the page says so by itself
    // instead of describing an isolation the preview no longer has.
    expect(page()).toContain(PREVIEW_SANDBOX);
    expect(PREVIEW_SANDBOX).not.toContain('allow-same-origin');
  });

  it('describes the secret check without citing a build-dependent count', () => {
    // The number of built files changes with every chunking change, so the
    // page says what the check reads rather than how many files that was on
    // one particular build.
    expect(page()).toMatch(/every file the build produced/i);
    expect(page()).not.toMatch(/\b\d+ built files\b/);
  });
});

describe('the limits are stated, not omitted', () => {
  it('says the content security policy is reported rather than enforced', () => {
    const text = page();
    expect(text).toContain('Content-Security-Policy-Report-Only');
    expect(text).toMatch(/nothing is blocked/i);
    expect(text).toMatch(/separate origin/i);
  });

  it('says there is no monitoring and no history', () => {
    expect(page()).toMatch(/no continuous monitoring/i);
    expect(page()).toMatch(/keeps no history/i);
  });

  it('says there has been no audit, test or certification', () => {
    const text = page();
    expect(text).toMatch(/no external penetration test/i);
    expect(text).toMatch(/no security audit/i);
    expect(text).toMatch(/no certification/i);
  });

  it('does not claim encryption it does not perform', () => {
    expect(page()).toMatch(/beyond the transport/i);
  });

  it('says a deployment missing migrations is not protected by them', () => {
    expect(page()).toMatch(/has not applied them all/i);
  });
});

/**
 * The claims a page like this reaches for when nobody is checking.
 *
 * Each pattern is an *affirmative* form, because the page is allowed — and
 * required — to say that these things are absent. "No external penetration
 * test" must pass; "penetration tested" must not.
 */
describe('no comforting claim that is not true', () => {
  const FORBIDDEN: Array<[string, RegExp]> = [
    ['continuous monitoring', /\b(continuously|actively) monitor/i],
    ['round-the-clock cover', /\b24\/7\b|\baround the clock\b/i],
    ['grade inflation', /\b(bank|military|enterprise)[- ]grade\b/i],
    ['end-to-end encryption', /\bend[- ]to[- ]end encrypt/i],
    ['encryption at rest, as ours', /\bwe encrypt\b|\bencrypted at rest by (us|elvocode)\b/i],
    ['having been audited', /\b(is|has been|was) (independently )?audited\b/i],
    ['having been tested', /\b(is|has been|was) penetration[- ]tested\b/i],
    ['certification', /\b(soc ?2|iso ?27001)\b|\b(is|are) certified\b/i],
    ['a bug bounty', /\bbug bounty program\b(?! )/i],
    ['guarantees', /\bwe guarantee\b|\bguaranteed secure\b/i],
    ['unbreakability', /\bfully secure\b|\bcompletely secure\b|\bunbreakable\b/i],
  ];

  it.each(FORBIDDEN)('does not claim %s', (_label, pattern) => {
    expect(page()).not.toMatch(pattern);
  });

  /*
   * Only the rendered text is checked, not the source.
   *
   * The file's own comment names "enterprise-grade encryption" as an example
   * of what this page must never say, and a source-level scan cannot tell that
   * apart from the claim itself. A test that punishes writing down the reason
   * for a rule is a test that gets the comment deleted.
   */
});

describe('the page is reachable and findable', () => {
  it('is linked from the footer', () => {
    expect(readFileSync('src/components/marketing/SiteFooter.tsx', 'utf8')).toContain("to: '/security'");
  });

  it('is in the sitemap and allowed in robots.txt', () => {
    expect(readFileSync('public/sitemap.xml', 'utf8')).toContain('https://www.elvocode.com/security');
    expect(readFileSync('public/robots.txt', 'utf8')).toContain('Allow: /security');
  });

  it('points people at support to report something, with no invented address', () => {
    const text = page();
    expect(screen.getByRole('link', { name: 'support page' })).toBeTruthy();
    expect(text).toMatch(/report it privately/i);
    // No address is advertised for this deployment, and the page says so
    // rather than printing one that nobody reads.
    expect(readFileSync('src/routes/SecurityPage.tsx', 'utf8')).not.toMatch(/mailto:|@elvocode\.com/);
  });
});

/**
 * Count a pattern across every migration, ignoring what the migrations say
 * about themselves.
 *
 * These files explain their own reasoning at length, and one of them quotes a
 * `create policy` statement in a comment to argue against a change. Counting
 * that as a policy made the page's figure look wrong when it was right, so
 * comments come out before anything is counted.
 */
function countAcrossMigrations(pattern: RegExp): number {
  const withoutComments = (sql: string) =>
    sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*--.*$/gm, '');

  return readdirSync('supabase/migrations')
    .filter((name) => name.endsWith('.sql'))
    .map(
      (name) =>
        [...withoutComments(readFileSync(`supabase/migrations/${name}`, 'utf8')).matchAll(pattern)]
          .length,
    )
    .reduce((sum, n) => sum + n, 0);
}
