import { Page, PageHeading } from '@/components/marketing/Page';
import { CHANGELOG, REPOSITORY, type ChangelogChange } from '@/content/changelog';

const KIND_LABEL: Record<ChangelogChange['kind'], string> = {
  added: 'Added',
  improved: 'Improved',
  fixed: 'Fixed',
};

const KIND_TONE: Record<ChangelogChange['kind'], string> = {
  added: 'text-accent',
  improved: 'text-ink-muted',
  fixed: 'text-caution',
};

function formatDate(iso: string) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export default function ChangelogPage() {
  return (
    <Page
      title="Changelog"
      description="What changed in ElvoCode and when, with the commits behind each entry."
      path="/changelog"
      heading={
        <PageHeading
          eyebrow="Changelog"
          title="What changed, and when"
          lede="Every entry carries the commits it summarises, so any line here can be checked against the public history rather than believed."
        />
      }
    >
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <p className="rounded border border-line bg-surface-sunken px-4 py-3.5 text-base text-ink-muted">
          There are no version numbers because the repository has no release tags. Inventing one
          would be the only thing on this page that was not true, so the entries are dated
          instead.
        </p>

        <ol className="mt-12 flex flex-col gap-14">
          {CHANGELOG.map((entry) => (
            <li key={entry.date}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <time
                  dateTime={entry.date}
                  className="font-mono text-sm tabular-nums text-ink-faint"
                >
                  {formatDate(entry.date)}
                </time>
              </div>
              <h2 className="mt-2 text-xl text-ink">{entry.title}</h2>
              <p className="mt-2 text-base leading-relaxed text-ink-muted">{entry.summary}</p>

              <ul className="mt-5 flex flex-col gap-4 border-l border-line pl-5">
                {entry.changes.map((change, index) => (
                  <li key={index}>
                    <span
                      className={`text-2xs font-medium uppercase tracking-wider ${KIND_TONE[change.kind]}`}
                    >
                      {KIND_LABEL[change.kind]}
                    </span>
                    <p className="mt-1 text-base leading-relaxed text-ink-muted">{change.text}</p>
                    <p className="mt-1.5 flex flex-wrap gap-2">
                      {change.commits.map((sha) => (
                        <a
                          key={sha}
                          href={`${REPOSITORY}/commit/${sha}`}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="tap-target font-mono text-sm text-ink-faint underline-offset-2 hover:text-accent hover:underline"
                        >
                          {sha}
                        </a>
                      ))}
                    </p>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>

        <p className="mt-14 text-base text-ink-muted">
          This is a summary of the notable changes, not every commit.{' '}
          <a
            href={`${REPOSITORY}/commits/claude/forge-ide-build-ik8j7k`}
            target="_blank"
            rel="noreferrer noopener"
            className="tap-target text-accent underline-offset-2 hover:underline"
          >
            The full history is public
          </a>
          .
        </p>
      </div>
    </Page>
  );
}
