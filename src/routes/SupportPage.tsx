import { useState, type FormEvent } from 'react';
import { CheckCircle2, ExternalLink } from 'lucide-react';
import { Page, PageHeading } from '@/components/marketing/Page';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/Field';
import { REPOSITORY } from '@/content/changelog';
import {
  MAX_MESSAGE,
  SUPPORT_SETTING,
  supportEndpoint,
  validate,
  type Enquiry,
  type EnquiryErrors,
} from '@/lib/support';

const EMPTY: Enquiry = { name: '', email: '', subject: '', message: '' };

type Phase = 'editing' | 'sending' | 'sent' | 'failed';

export default function SupportPage() {
  const endpoint = supportEndpoint();
  const [enquiry, setEnquiry] = useState<Enquiry>(EMPTY);
  const [errors, setErrors] = useState<EnquiryErrors>({});
  const [phase, setPhase] = useState<Phase>('editing');
  const [failure, setFailure] = useState('');

  const set = (field: keyof Enquiry) => (value: string) => {
    setEnquiry((current) => ({ ...current, [field]: value }));
    // Clearing on edit rather than on the next submit: an error that stays
    // under a field you have just fixed reads as though it is still wrong.
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!endpoint) return;

    const found = validate(enquiry);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      const first = (Object.keys(found) as Array<keyof Enquiry>).find((key) => found[key]);
      if (first) document.getElementById(`support-${first}`)?.focus();
      return;
    }

    setPhase('sending');
    setFailure('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: enquiry.name.trim(),
          email: enquiry.email.trim(),
          subject: enquiry.subject.trim(),
          message: enquiry.message.trim().slice(0, MAX_MESSAGE),
        }),
      });
      if (!response.ok) {
        setPhase('failed');
        setFailure(`The support endpoint answered ${response.status}. Nothing was sent.`);
        return;
      }
      setPhase('sent');
      setEnquiry(EMPTY);
    } catch {
      setPhase('failed');
      setFailure('The request did not reach the support endpoint. Nothing was sent.');
    }
  }

  return (
    <Page
      title="Support"
      description="How to get help with ElvoCode, report a bug, or raise a security issue."
      path="/support"
      heading={
        <PageHeading
          eyebrow="Support"
          title="Getting help"
          lede="The documentation answers most of it. For everything else, here is where it goes."
        />
      }
    >
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        <section className="flex flex-col gap-3">
          <h2 className="text-xl text-ink">Before you write</h2>
          <p className="text-base leading-relaxed text-ink-muted">
            The{' '}
            <a href="/docs#troubleshooting" className="tap-target text-accent underline-offset-2 hover:underline">
              troubleshooting section
            </a>{' '}
            covers the failures with specific causes — an assistant that cannot reach its provider,
            a sign-in that fails for a new account, a blank preview, a command the browser shell
            does not have. Those have answers that do not need a reply.
          </p>
        </section>

        <section className="mt-12 flex flex-col gap-3">
          <h2 className="text-xl text-ink">Reporting a bug</h2>
          <p className="text-base leading-relaxed text-ink-muted">
            ElvoCode&rsquo;s source is public, and issues raised against the repository are the
            channel that demonstrably works — they are read where the code is, and you can see
            what happens to them.
          </p>
          <p>
            <a
              href={`${REPOSITORY}/issues/new`}
              target="_blank"
              rel="noreferrer noopener"
              className="tap-target inline-flex items-center gap-1.5 text-accent underline-offset-2 hover:underline"
            >
              Open an issue on GitHub
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            </a>
          </p>
          <p className="text-base leading-relaxed text-ink-muted">
            For a security issue, please raise it privately through GitHub&rsquo;s security
            advisories on the same repository rather than in a public issue.
          </p>
        </section>

        <section className="mt-12">
          <h2 className="text-xl text-ink">Send a message</h2>

          {!endpoint && (
            // Said before the form rather than discovered after filling it in.
            <div className="mt-4 rounded border border-caution/40 bg-surface-sunken px-4 py-3.5">
              <p className="text-base text-ink">
                This deployment has not configured somewhere for messages to go.
              </p>
              <p className="mt-1.5 text-base text-ink-muted">
                The form below is shown so an operator can see what it will do, and it is disabled
                because sending would go nowhere. To turn it on, set{' '}
                <code className="font-mono text-sm text-ink">{SUPPORT_SETTING}</code> to an https
                endpoint that accepts the enquiry as JSON, and rebuild. Until then, GitHub issues
                above are the working channel.
              </p>
            </div>
          )}

          {phase === 'sent' ? (
            <div
              role="status"
              className="mt-4 flex items-start gap-3 rounded border border-line bg-surface px-4 py-4"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-positive" aria-hidden />
              <div>
                <p className="text-md text-ink">Message sent.</p>
                <p className="mt-1 text-base text-ink-muted">
                  It reached the support endpoint. No reply time is promised here, because none has
                  been set.
                </p>
                <Button className="mt-4" size="sm" onClick={() => setPhase('editing')}>
                  Send another
                </Button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="mt-4 flex flex-col gap-4">
              <Input
                id="support-name"
                label="Your name"
                hint="Optional."
                value={enquiry.name}
                onChange={(event) => set('name')(event.target.value)}
                disabled={!endpoint || phase === 'sending'}
              />
              <Input
                id="support-email"
                label="Email"
                type="email"
                value={enquiry.email}
                error={errors.email}
                onChange={(event) => set('email')(event.target.value)}
                disabled={!endpoint || phase === 'sending'}
              />
              <Input
                id="support-subject"
                label="Subject"
                value={enquiry.subject}
                error={errors.subject}
                onChange={(event) => set('subject')(event.target.value)}
                disabled={!endpoint || phase === 'sending'}
              />
              <Textarea
                id="support-message"
                label="Message"
                rows={7}
                hint="What you did, what happened, and what you expected instead."
                value={enquiry.message}
                error={errors.message}
                maxLength={MAX_MESSAGE}
                onChange={(event) => set('message')(event.target.value)}
                disabled={!endpoint || phase === 'sending'}
              />

              {phase === 'failed' && (
                <p role="alert" className="text-base text-danger">
                  {failure}
                </p>
              )}

              <div className="flex items-center gap-3">
                <Button
                  type="submit"
                  variant="primary"
                  disabled={!endpoint || phase === 'sending'}
                  loading={phase === 'sending'}
                >
                  {phase === 'sending' ? 'Sending…' : 'Send message'}
                </Button>
                {!endpoint && (
                  <span className="text-base text-ink-faint">Disabled — no endpoint configured.</span>
                )}
              </div>
            </form>
          )}
        </section>
      </div>
    </Page>
  );
}
