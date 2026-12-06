import { Page, PageHeading } from '@/components/marketing/Page';
import { AVAILABILITY_LABEL, INTEGRATIONS, type Availability } from '@/content/integrations';

const TONE: Record<Availability, string> = {
  available: 'text-positive',
  'needs-configuration': 'text-ink-faint',
  'bring-your-own-key': 'text-accent',
};

export default function IntegrationsPage() {
  return (
    <Page
      title="Integrations"
      description="What ElvoCode connects to, which of those are configured on this deployment, and what each one cannot do."
      path="/integrations"
      heading={
        <PageHeading
          eyebrow="Integrations"
          title="What connects, and what is connected here"
          lede="Availability is read from this deployment's own configuration when the page loads — not written down, which is how a list like this goes stale."
        />
      }
    >
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <ul className="flex flex-col gap-10">
          {INTEGRATIONS.map((integration) => {
            const availability = integration.availability();
            return (
              <li
                key={integration.id}
                id={integration.id}
                className="scroll-mt-20 rounded border border-line bg-surface p-6"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <h2 className="text-lg text-ink">{integration.name}</h2>
                  <span className={`text-sm ${TONE[availability]}`}>
                    {AVAILABILITY_LABEL[availability]}
                  </span>
                </div>

                <p className="mt-3 text-base leading-relaxed text-ink-muted">{integration.what}</p>

                <div className="mt-5">
                  <h3 className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
                    How to connect it
                  </h3>
                  <p className="mt-1.5 text-base text-ink-muted">{integration.how}</p>
                </div>

                <div className="mt-5">
                  <h3 className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
                    Limitations
                  </h3>
                  <ul className="mt-1.5 flex list-disc flex-col gap-1.5 pl-5 text-base text-ink-muted marker:text-ink-faint">
                    {integration.limitations.map((limitation) => (
                      <li key={limitation}>{limitation}</li>
                    ))}
                  </ul>
                </div>

                {integration.requires && availability === 'needs-configuration' && (
                  // Names only, never values — and shown only where something
                  // is actually missing, so it reads as a remedy rather than
                  // as a list of this deployment's secrets.
                  <div className="mt-5 rounded border border-line bg-surface-sunken px-4 py-3">
                    <h3 className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
                      An operator has to provide
                    </h3>
                    <ul className="mt-1.5 flex flex-col gap-1 font-mono text-sm text-ink-muted">
                      {integration.requires.map((name) => (
                        <li key={name}>{name}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        <p className="mt-10 text-base text-ink-muted">
          Nothing is listed here as planned or coming soon. Everything above is implemented; the
          only question each row answers is whether this particular deployment has configured it.
        </p>
      </div>
    </Page>
  );
}
