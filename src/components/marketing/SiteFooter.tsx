import { Link } from 'react-router-dom';
import { Github } from 'lucide-react';
import { Wordmark } from '@/components/ui/Wordmark';

/**
 * The footer every public page shares.
 *
 * It lists only destinations that exist. A footer is the usual place a site
 * starts lying — a column of plausible headings pointing at pages nobody
 * built — and ElvoCode already had the matching bug in its routing, where
 * every invented address answered 200. Columns grow here when the page they
 * would point at is merged, not before.
 *
 * There are no social links because no official account has been confirmed,
 * and no company line because the entity behind the project has not been
 * stated. Both are easier to add later than to retract.
 */

const REPOSITORY = 'https://github.com/Tawheeb7779/codespace-3d-app';

const COLUMNS: Array<{ heading: string; links: Array<{ label: string; to: string; external?: boolean }> }> = [
  {
    heading: 'Product',
    links: [
      { label: 'Code editor', to: '/#editor' },
      { label: 'AI assistant', to: '/#assistant' },
      { label: 'Collaboration', to: '/#collaboration' },
      { label: 'Your dashboard', to: '/dashboard' },
    ],
  },
  {
    heading: 'Resources',
    links: [
      { label: 'Documentation', to: '/docs' },
      { label: 'Getting started', to: '/docs/getting-started' },
      { label: 'Starters', to: '/starters' },
      { label: 'FAQ', to: '/faq' },
    ],
  },
  {
    heading: 'Support',
    links: [
      { label: 'Get help', to: '/support' },
      { label: 'System status', to: '/status' },
      { label: 'Integrations', to: '/integrations' },
    ],
  },
  {
    heading: 'Project',
    links: [
      { label: 'About ElvoCode', to: '/about' },
      { label: 'Changelog', to: '/changelog' },
      { label: 'Source code', to: REPOSITORY, external: true },
    ],
  },
  {
    heading: 'Legal',
    links: [
      { label: 'Privacy', to: '/privacy' },
      { label: 'Security', to: '/security' },
      { label: 'Terms of service', to: '/terms' },
    ],
  },
];

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.3fr_repeat(5,1fr)]">
          <div>
            <Wordmark />
            <p className="mt-3 max-w-xs text-base text-ink-muted">
              An editor, a bundler, a shell and a preview that run in the browser tab you already
              have open.
            </p>
          </div>

          {COLUMNS.map((column) => (
            <nav key={column.heading} aria-label={column.heading}>
              <h2 className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
                {column.heading}
              </h2>
              <ul className="mt-3 flex flex-col gap-2.5">
                {column.links.map((link) => (
                  <li key={link.label}>
                    {link.external ? (
                      <a
                        href={link.to}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="tap-target inline-flex items-center gap-1.5 text-base text-ink-muted transition-colors hover:text-ink"
                      >
                        <Github className="h-3.5 w-3.5" aria-hidden />
                        {link.label}
                      </a>
                    ) : (
                      <Link
                        to={link.to}
                        className="tap-target text-base text-ink-muted transition-colors hover:text-ink"
                      >
                        {link.label}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-10 flex flex-col gap-2 border-t border-line pt-6 text-sm text-ink-faint sm:flex-row sm:items-center sm:justify-between">
          <p>© {new Date().getFullYear()} ElvoCode</p>
          <p>Your code is compiled and run in your own browser.</p>
        </div>
      </div>
    </footer>
  );
}
