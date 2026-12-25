import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { Wordmark } from '@/components/ui/Wordmark';
import { cloudKind } from '@/lib/cloud';

const SESSIONS = {
  neon: 'Sign-in runs on this site. Your session is kept in a cookie that scripts cannot read.',
  supabase: 'Sessions are managed by Supabase Auth with PKCE.',
} as const;

/** The frame around every sign-in page: a brand rail and one narrow column. */
export function AuthLayout({ title, lede, children }: { title: string; lede: string; children: ReactNode }) {
  const kind = cloudKind();
  return (
    <div className="grid h-full grid-cols-1 overflow-y-auto bg-canvas lg:grid-cols-2">
      <aside className="relative hidden flex-col justify-between border-r border-line p-10 lg:flex">
        <div aria-hidden className="pointer-events-none absolute inset-0 ta-ground-wide" />
        <Link to="/" className="relative flex items-center gap-2">
          <Wordmark />
        </Link>
        <div className="relative max-w-sm">
          <h2 className="text-2xl font-semibold text-ink">Your workspace, one tab away</h2>
          <p className="mt-3 text-md text-ink-muted">
            Editor, terminal, bundler, version control and preview — all running client side, all
            doing real work.
          </p>
        </div>
        <p className="relative text-sm text-ink-faint">
          {kind ? SESSIONS[kind] : 'No shared backend is configured. Local Development Mode is available below.'}
        </p>
      </aside>

      <main className="flex items-center justify-center px-4 py-12 sm:px-8">
        <div className="w-full max-w-sm">
          <Link to="/" className="mb-8 flex items-center gap-2 lg:hidden">
            <Wordmark />
          </Link>
          <h1 className="text-xl font-semibold text-ink">{title}</h1>
          <p className="mt-1.5 text-base text-ink-muted">{lede}</p>
          {children}
        </div>
      </main>
    </div>
  );
}

export function FormMessage({ tone, children }: { tone: 'error' | 'done'; children: ReactNode }) {
  const failed = tone === 'error';
  const Icon = failed ? AlertCircle : CheckCircle2;
  return (
    <div
      role={failed ? 'alert' : 'status'}
      className={`flex gap-2 rounded border p-2.5 ${failed ? 'border-danger/40 bg-danger/5' : 'border-positive/40 bg-positive/5'}`}
    >
      <Icon aria-hidden className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${failed ? 'text-danger' : 'text-positive'}`} />
      <div className="min-w-0 text-sm text-ink">{children}</div>
    </div>
  );
}
