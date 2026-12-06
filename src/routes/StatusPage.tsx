import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Page, PageHeading } from '@/components/marketing/Page';
import { Button } from '@/components/ui/Button';
import { Spinner } from '@/components/ui/Primitives';
import { CHECKS, overall, type CheckResult, type Health } from '@/lib/status';

const TONE: Record<Health, { dot: string; label: string; text: string }> = {
  operational: { dot: 'bg-positive', label: 'Operational', text: 'text-positive' },
  degraded: { dot: 'bg-caution', label: 'Degraded', text: 'text-caution' },
  unavailable: { dot: 'bg-danger', label: 'Unavailable', text: 'text-danger' },
  'not-configured': { dot: 'bg-ink-faint', label: 'Not configured', text: 'text-ink-faint' },
};

const HEADLINE: Record<Health, string> = {
  operational: 'Everything this check can see is answering',
  degraded: 'Something answered, but not correctly',
  unavailable: 'Something did not answer at all',
  'not-configured': 'Nothing to report',
};

export default function StatusPage() {
  const [results, setResults] = useState<CheckResult[]>([]);
  const [running, setRunning] = useState(true);
  const [ranAt, setRanAt] = useState<Date | null>(null);

  const run = useCallback(async () => {
    setRunning(true);
    // Settled rather than all: one check that throws must not take the page
    // down with it — a status page that cannot render is its own outage.
    const settled = await Promise.allSettled(CHECKS.map((check) => check()));
    setResults(
      settled.flatMap((entry) => (entry.status === 'fulfilled' ? [entry.value] : [])),
    );
    setRanAt(new Date());
    setRunning(false);
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  const worst = results.length ? overall(results) : 'operational';

  return (
    <Page
      title="System status"
      description="Live checks of ElvoCode's services, made from your own browser when you open this page."
      path="/status"
      heading={
        <PageHeading
          eyebrow="Status"
          title="Checked from your browser, just now"
          lede="There is no monitoring service behind this page and no history. Every row below is a request this page made when you opened it."
        />
      }
    >
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <div className="flex flex-wrap items-center justify-between gap-4 rounded border border-line bg-surface px-5 py-4">
          <div className="flex items-center gap-3">
            {running ? (
              <Spinner className="h-4 w-4" />
            ) : (
              <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${TONE[worst].dot}`} aria-hidden />
            )}
            <div>
              <p className="text-md text-ink">
                {running ? 'Checking…' : HEADLINE[worst]}
              </p>
              {ranAt && (
                <p className="text-sm text-ink-faint">
                  Last checked at {ranAt.toLocaleTimeString()}
                </p>
              )}
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => void run()}
            disabled={running}
            leading={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Check again
          </Button>
        </div>

        <ul className="mt-8 flex flex-col divide-y divide-line border-y border-line">
          {results.map((result) => (
            <li key={result.id} className="flex flex-col gap-1.5 py-5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${TONE[result.health].dot}`}
                  aria-hidden
                />
                <span className="text-md text-ink">{result.name}</span>
                {/* The word, not just the dot: a colour alone is not a status
                    anyone can read, and on this palette green is also the
                    brand. */}
                <span className={`text-sm ${TONE[result.health].text}`}>
                  {TONE[result.health].label}
                </span>
                {result.ms !== undefined && (
                  <span className="text-sm tabular-nums text-ink-faint">{result.ms} ms</span>
                )}
              </div>
              <p className="pl-5 text-base text-ink-muted">{result.detail}</p>
              <p className="pl-5 text-sm text-ink-faint">Checks: {result.probe}</p>
            </li>
          ))}
        </ul>

        <div className="mt-8 rounded border border-line bg-surface-sunken px-4 py-3.5 text-base text-ink-muted">
          <p>
            These results describe what your browser could reach from where you are. They are not
            a claim about every user, and no uptime percentage is shown anywhere on this site
            because none has been measured over time.
          </p>
        </div>
      </div>
    </Page>
  );
}
