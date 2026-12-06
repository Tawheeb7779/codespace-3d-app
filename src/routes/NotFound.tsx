import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Wordmark } from '@/components/ui/Wordmark';

/**
 * The in-app 404.
 *
 * Unknown paths used to redirect silently to `/`, which told a person nothing
 * and told a crawler that every mistyped URL was a real page returning 200.
 * A request that reaches the server for an unknown path is answered by
 * `public/404.html` with a real 404 status; this component is the same answer
 * for a navigation that happens after the app has already loaded, where there
 * is no server round trip to carry a status.
 */
export default function NotFound() {
  const location = useLocation();

  // A client-side 404 cannot set a status code, so the one signal a crawler
  // can still read is this tag. Removed on unmount: it must not outlive the
  // page it describes and suppress a real one.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  return (
    <div className="ta-ground flex h-full w-full flex-col items-center justify-center gap-6 px-6 text-center">
      <Wordmark />
      <div className="max-w-md">
        <p className="font-mono text-[0.6875rem] uppercase tracking-[0.18em] text-accent">
          Error 404
        </p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-ink">
          This page does not exist
        </h1>
        <p className="mt-3 text-ink-muted">
          Nothing is served at{' '}
          {/* The path only: a query string can carry a token. */}
          <code className="rounded bg-surface-sunken px-1.5 py-0.5 text-sm">
            {location.pathname}
          </code>
          . Your projects and your account are unaffected.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link to="/">
          <Button variant="primary">Go to the home page</Button>
        </Link>
        <Link to="/dashboard">
          <Button variant="outline">Open your dashboard</Button>
        </Link>
      </div>
    </div>
  );
}
