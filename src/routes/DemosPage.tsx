import { Link } from 'react-router-dom';
import { ArrowRight, FileCode2, Play } from 'lucide-react';
import { Page, PageHeading } from '@/components/marketing/Page';
import { Button } from '@/components/ui/Button';
import { TEMPLATES } from '@/lib/templates';
import { useAuthStore } from '@/stores/authStore';

/**
 * The starters, shown as what they are.
 *
 * Deliberately not a gallery of "customer projects": none exist, and inventing
 * a few polished screenshots of work nobody did is exactly the kind of thing
 * this site is trying not to be. These are the seven templates in the
 * repository, with their real file counts and their real answer to whether the
 * preview can run them — all read from the template data, so the page cannot
 * drift from what you actually get.
 */
export default function DemosPage() {
  const signedIn = useAuthStore((s) => s.status) === 'authenticated';

  return (
    <Page
      title="Starters"
      description="The project templates ElvoCode ships with: what each one contains and which can run in the preview."
      path="/starters"
      heading={
        <PageHeading
          eyebrow="Starters"
          title="Somewhere to start"
          lede="Seven templates, each a real file tree you can open and change. These are the starting points the product ships with, not screenshots of work somebody else did."
        />
      }
    >
      <div className="mx-auto max-w-5xl px-4 py-12 sm:px-6 sm:py-16">
        <ul className="grid gap-5 sm:grid-cols-2">
          {TEMPLATES.map((template) => {
            const fileCount = Object.keys(template.files).length;
            return (
              <li
                key={template.id}
                className="flex flex-col rounded border border-line bg-surface p-5"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="text-lg text-ink">{template.name}</h2>
                  <span className="shrink-0 text-2xs font-medium uppercase tracking-wider text-ink-faint">
                    {template.tag}
                  </span>
                </div>

                <p className="mt-2.5 flex-1 text-base leading-relaxed text-ink-muted">
                  {template.description}
                </p>

                <dl className="mt-5 flex flex-wrap gap-x-6 gap-y-2 border-t border-line pt-4 text-sm">
                  <div className="flex items-center gap-1.5">
                    <FileCode2 className="h-3.5 w-3.5 text-ink-faint" aria-hidden />
                    <dt className="sr-only">Files</dt>
                    <dd className="tabular-nums text-ink-muted">
                      {fileCount} {fileCount === 1 ? 'file' : 'files'}
                    </dd>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Play className="h-3.5 w-3.5 text-ink-faint" aria-hidden />
                    <dt className="sr-only">Preview</dt>
                    <dd className={template.runnable ? 'text-positive' : 'text-ink-faint'}>
                      {template.runnable
                        ? 'Runs in the preview'
                        : 'No preview — needs a server runtime'}
                    </dd>
                  </div>
                </dl>
              </li>
            );
          })}
        </ul>

        <div className="mt-12 rounded border border-line bg-surface-sunken px-5 py-5">
          <h2 className="text-lg text-ink">Open one</h2>
          <p className="mt-2 max-w-2xl text-base leading-relaxed text-ink-muted">
            Templates are chosen when you create a project. Everything above is editable from the
            first second — there is no generated state to convert and nothing is locked.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link to={signedIn ? '/dashboard' : '/signup'}>
              <Button variant="primary" trailing={<ArrowRight className="h-3.5 w-3.5" />}>
                {signedIn ? 'Open your dashboard' : 'Create a project'}
              </Button>
            </Link>
            <Link to="/docs/create-project">
              <Button variant="outline">How projects work</Button>
            </Link>
          </div>
        </div>

        <p className="mt-8 text-base text-ink-muted">
          You can also import an existing project as a ZIP, or connect a GitHub repository — see{' '}
          <Link to="/integrations#github" className="tap-target text-accent underline-offset-2 hover:underline">
            integrations
          </Link>
          .
        </p>
      </div>
    </Page>
  );
}
