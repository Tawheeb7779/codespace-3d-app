import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Wordmark } from '@/components/ui/Wordmark';
import { useAuthStore } from '@/stores/authStore';

/**
 * The navigation every public page shares.
 *
 * One component rather than a copy per page: the fastest way for a site to
 * look unfinished is for its header to differ between two pages a visitor
 * opens in the same minute.
 *
 * `sections` is for the landing page, whose nav points at anchors on itself.
 * Every other page gets the site links alone, because an anchor to `#features`
 * from `/privacy` scrolls nowhere.
 */
export interface HeaderSection {
  href: string;
  label: string;
}

const SITE_LINKS = [
  { to: '/docs', label: 'Docs' },
  { to: '/about', label: 'About' },
  { to: '/faq', label: 'FAQ' },
] as const;

export function SiteHeader({ sections = [] }: { sections?: readonly HeaderSection[] }) {
  const status = useAuthStore((s) => s.status);
  const signedIn = status === 'authenticated';
  const [open, setOpen] = useState(false);
  const location = useLocation();

  // A menu left open across a navigation covers the page the visitor asked
  // for. Closing on the route change is what a phone expects.
  useEffect(() => setOpen(false), [location.pathname]);

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/85 backdrop-blur">
      <nav className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link to="/" className="tap-target flex items-center gap-2 text-ink" aria-label="ElvoCode home">
          <Wordmark />
        </Link>

        <div className="hidden items-center gap-6 text-base text-ink-muted md:flex">
          {sections.map((section) => (
            <a key={section.href} href={section.href} className="tap-target transition-colors hover:text-ink">
              {section.label}
            </a>
          ))}
          {SITE_LINKS.map((link) => (
            <Link key={link.to} to={link.to} className="tap-target transition-colors hover:text-ink">
              {link.label}
            </Link>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {signedIn ? (
            <Link to="/dashboard">
              <Button variant="primary" size="sm">
                Open dashboard
              </Button>
            </Link>
          ) : (
            <>
              <Link to="/signin" className="hidden sm:block">
                <Button variant="ghost" size="sm">
                  Sign in
                </Button>
              </Link>
              <Link to="/signup">
                <Button variant="primary" size="sm">
                  Start building
                </Button>
              </Link>
            </>
          )}

          <button
            type="button"
            className="tap-target -mr-1 inline-flex items-center justify-center rounded p-2 text-ink-muted transition-colors hover:text-ink md:hidden"
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </nav>

      {open && (
        <div id="site-menu" className="border-t border-line px-4 pb-4 pt-2 md:hidden">
          <ul className="flex flex-col">
            {sections.map((section) => (
              <li key={section.href}>
                <a
                  href={section.href}
                  className="tap-target block py-2.5 text-base text-ink-muted transition-colors hover:text-ink"
                  onClick={() => setOpen(false)}
                >
                  {section.label}
                </a>
              </li>
            ))}
            {SITE_LINKS.map((link) => (
              <li key={link.to}>
                <Link
                  to={link.to}
                  className="tap-target block py-2.5 text-base text-ink-muted transition-colors hover:text-ink"
                >
                  {link.label}
                </Link>
              </li>
            ))}
            {!signedIn && (
              <li className="mt-1 border-t border-line pt-2 sm:hidden">
                <Link to="/signin" className="tap-target block py-2.5 text-base text-ink">
                  Sign in
                </Link>
              </li>
            )}
          </ul>
        </div>
      )}
    </header>
  );
}
