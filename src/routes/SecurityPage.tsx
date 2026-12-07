import { Link } from 'react-router-dom';
import { Page, PageHeading, Prose, Topic } from '@/components/marketing/Page';
import { PREVIEW_SANDBOX } from '@/lib/previewWindow';

/**
 * Written from the code, like the privacy page, and for the same reason.
 *
 * A security page is the easiest page on a site to write dishonestly: the
 * vocabulary is reassuring, nobody checks, and every competitor has one that
 * says "enterprise-grade encryption" and "continuous monitoring". So every
 * claim below is one that can be read out of this repository or measured
 * against the running application, and the section on what is *not* in place
 * is as long as the rest.
 *
 * The numbers are not decoration either. They are the sizes of things that
 * exist — eighteen tables with row level security, forty-six policies, a
 * hundred and fifty-nine assertions that run against a real PostgreSQL — and
 * if any of them changes this page is wrong and `security.test.ts` says so.
 */
export default function SecurityPage() {
  return (
    <Page
      title="Security"
      description="How ElvoCode isolates your code, where authorization is enforced, and which protections are not in place yet."
      path="/security"
      heading={
        <PageHeading
          eyebrow="Security"
          title="What protects your code, and what does not"
          lede="Written from the application's own source. The limits are here too, because a security page that lists only the good parts is the least trustworthy kind."
        />
      }
    >
      <Prose>
        <Topic id="scope" title="What this page covers">
          <p>
            ElvoCode is open source and can be deployed by anyone. This describes what the software
            does. Whoever runs the copy you are using controls the database, the hosting and the
            keys, and is the party to ask about their own operational practices. No audit, no
            certification and no third-party penetration test is claimed, because none has been
            carried out.
          </p>
        </Topic>

        <Topic id="preview" title="Your code runs in an opaque origin">
          <p>
            Running a project renders it in a sandboxed frame. The sandbox grants exactly four
            things — <code className="font-mono text-sm text-ink">{PREVIEW_SANDBOX}</code> — and
            deliberately not <code className="font-mono text-sm text-ink">allow-same-origin</code>.
            Without it the browser gives the frame an opaque origin, so your project cannot read
            the ElvoCode page around it, your session token, or anything belonging to your other
            projects, whatever the code in it tries.
          </p>
          <p>
            The preview talks back over <code className="font-mono text-sm text-ink">postMessage</code>,
            and the listener checks that each message came from that frame&rsquo;s own window
            before reading it. An origin check would be no use here: an opaque origin reports
            itself as <code className="font-mono text-sm text-ink">null</code>, so identity is the
            thing worth testing.
          </p>
        </Topic>

        <Topic id="authorization" title="Authorization is the database's, not the interface's">
          <p>
            Every one of the eighteen tables has row level security enabled, with forty-six
            policies deciding what each signed-in account may read and write — both figures counted
            from the migrations in this repository, and checked by a test rather than written here
            once and left. The interface decides
            what to <em>offer</em>; Postgres decides what happens. Disabling a button in the
            browser would change nothing about what the database accepts, which is the point.
          </p>
          <p>
            Those policies are tested rather than asserted. Two SQL suites run against a real
            PostgreSQL instance with the whole schema applied, each assertion acting as a specific
            account, and they are what the claims above rest on: an outsider cannot see the project
            by guessing its id, an editor cannot promote themselves, a viewer cannot insert files,
            a comment cannot be filed under another account, and a user cannot erase their usage to
            reset a rate limit.
          </p>
        </Topic>

        <Topic id="secrets" title="Server keys do not reach the browser">
          <p>
            The assistant&rsquo;s provider key lives in a Supabase Edge Function and is never sent
            to the browser; requests from the editor go to that function, which holds the key and
            calls the provider. The container gateway&rsquo;s service-role key stays in its own
            process. A check runs on every build, reading every file the build produced and
            failing it if a server-side key name is reachable from client code.
          </p>
          <p>
            Bring-your-own-key is the other supported shape: a key you enter yourself is kept in
            your browser and sent directly to the provider you chose. On a deployment configured
            that way, no key of yours is held on any server of ours.
          </p>
        </Topic>

        <Topic id="transport" title="Transport and browser headers">
          <p>
            Everything is served over HTTPS with HSTS. The application asks its host to send
            <code className="font-mono text-sm text-ink"> X-Content-Type-Options: nosniff</code>,
            <code className="font-mono text-sm text-ink"> X-Frame-Options: DENY</code> so no other
            site can frame the editor, a referrer policy of
            <code className="font-mono text-sm text-ink"> strict-origin-when-cross-origin</code>,
            and a permissions policy. Links that open elsewhere all carry
            <code className="font-mono text-sm text-ink"> rel=&quot;noreferrer noopener&quot;</code>.
          </p>
          <p>
            The hosted functions answer only a fixed list of origins rather than echoing whichever
            one asked. That list is in the function&rsquo;s own source, not in configuration that
            can drift.
          </p>
        </Topic>

        <Topic id="csp" title="The content security policy is reported, not enforced">
          <p>
            This is the clearest current limit, so it is stated plainly rather than left out. The
            policy is sent as <code className="font-mono text-sm text-ink">Content-Security-Policy-Report-Only</code>:
            violations are collected, and nothing is blocked.
          </p>
          <p>
            Enforcing it was measured, not guessed at. Against the application itself the policy is
            clean — fourteen pages, zero violations. It breaks the preview, because a{' '}
            <code className="font-mono text-sm text-ink">srcdoc</code> frame inherits the policy of
            the page that created it, so{' '}
            <code className="font-mono text-sm text-ink">script-src &apos;self&apos;</code> blocks
            the inline script in <em>your</em> HTML. The first thing that would stop working is
            running your own project.
          </p>
          <p>
            Adding <code className="font-mono text-sm text-ink">&apos;unsafe-inline&apos;</code> to
            get a green header would leave a policy that no longer stops the attack it exists for.
            The real fix is to serve previews from a separate origin so they carry a policy of
            their own, and that is an architectural change rather than a header. Until it is built,
            the policy is collected rather than imposed, and the reason is written down instead of
            the policy being quietly weakened.
          </p>
        </Topic>

        <Topic id="dependencies" title="Dependencies">
          <p>
            The application and the gateway both report no known vulnerabilities in their runtime
            dependencies as of this release. That is the output of an advisory database at a point
            in time, not a guarantee: a disclosure published tomorrow applies to this build too.
          </p>
        </Topic>

        <Topic id="not-in-place" title="What is not in place">
          <p>
            There is no continuous monitoring and no alerting. The{' '}
            <Link to="/status" className="tap-target text-accent underline">
              status page
            </Link>{' '}
            runs its checks in your browser when you open it and keeps no history, which it says
            on the page; nothing watches the service while nobody is looking.
          </p>
          <p>
            There has been no external penetration test, no security audit and no certification of
            any kind, and there is no bug bounty. Nothing here is encrypted by ElvoCode itself
            beyond the transport: what the database does with data at rest is Supabase&rsquo;s
            doing and a question for whoever runs this deployment, not a protection this software
            implements.
          </p>
          <p>
            The policies in <code className="font-mono text-sm text-ink">supabase/migrations</code>{' '}
            are only as good as the database they have been applied to. A deployment that has not
            applied them all is not protected by the ones it is missing, and the application cannot
            tell you from the browser which of them are present.
          </p>
        </Topic>

        <Topic id="reporting" title="Reporting something">
          <p>
            If you have found a vulnerability, please report it privately through the{' '}
            <Link to="/support" className="tap-target text-accent underline">
              support page
            </Link>{' '}
            rather than opening a public issue, and give us time to fix it before describing it
            anywhere else. There is no advertised security address here because none has been set
            up for this deployment — that is a gap, not a claim.
          </p>
        </Topic>
      </Prose>
    </Page>
  );
}
