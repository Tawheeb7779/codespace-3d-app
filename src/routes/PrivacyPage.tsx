import { Page, PageHeading, Prose, Topic } from '@/components/marketing/Page';

/**
 * Written from the code, not from a template.
 *
 * Every claim here is one that can be checked against this repository: the
 * tables that exist, the storage keys the browser writes, the absence of any
 * analytics script. Where the honest answer is "that depends on who deployed
 * this", it says so instead of picking the flattering version.
 */
export default function PrivacyPage() {
  return (
    <Page
      title="Privacy"
      description="What ElvoCode stores, where it stores it, and what it deliberately does not collect."
      path="/privacy"
      heading={
        <PageHeading
          eyebrow="Privacy"
          title="What is stored, and what is not"
          lede="Written from the application's own code. Where the answer depends on who deployed this copy, that is said rather than assumed."
        />
      }
    >
      <Prose>
        <Topic id="scope" title="Who this covers">
          <p>
            ElvoCode is open source and can be deployed by anyone. This page describes what the
            software itself does. The operator of the deployment you are using controls the
            database and the hosting, and is the party to ask about retention and deletion. No
            legal entity is named here because none has been stated for this deployment — that is a
            gap, not a claim.
          </p>
        </Topic>

        <Topic id="account" title="Account data">
          <p>
            Signing up with an email address stores that address and a password hash with Supabase
            Auth; signing in with Google or GitHub stores the identifier and the display name and
            avatar those providers return. A profile row holds your display name and avatar URL.
            Sessions use PKCE, and the access token lives in your browser.
          </p>
          <p>
            Passwords are never handled by ElvoCode&rsquo;s own code — authentication is delegated
            to Supabase Auth.
          </p>
        </Topic>

        <Topic id="projects" title="Your projects">
          <p>
            On a deployment configured with Supabase, projects, files, settings and version history
            are rows in Postgres owned by your account. Row level security is applied to every
            table, so a project is readable only by its owner and the members invited to it; this
            is enforced by the database rather than by the interface.
          </p>
          <p>
            Without those credentials the app runs entirely in your browser and every project lives
            in IndexedDB on that device. In that mode nothing leaves your machine, and clearing
            site data deletes it permanently.
          </p>
          <p>
            Deleting a project from the dashboard deletes its rows. There is no undelete.
          </p>
        </Topic>

        <Topic id="browser" title="What your browser stores">
          <p>
            Preferences and workspace state are kept in your own browser rather than on your
            account: editor settings, layout, the assistant&rsquo;s configuration, open tabs and
            task state. These follow the browser, not the login.
          </p>
          <p>
            Two credentials are deliberately kept in <code>sessionStorage</code>, which the browser
            discards when the tab closes: an API key you bring for Anthropic or an
            OpenAI-compatible endpoint, and a GitHub personal access token used in Local
            Development Mode. Neither is written to disk, synced, or sent anywhere except the
            service it belongs to.
          </p>
        </Topic>

        <Topic id="assistant" title="The AI assistant">
          <p>
            When you use a provider, the content you send it — your prompt and the file contents
            the agent reads to answer — goes to that provider. Their handling of it is governed by
            their terms, not by this page.
          </p>
          <p>
            Where Gemini is provided by the deployment, requests pass through an Edge Function that
            checks your session and your rate limit. That function records a ledger row per
            request: your user id, the model, the size of the request and reply in bytes, and the
            status code. <strong>It does not record the prompt or the reply.</strong>
          </p>
          <p>
            When you bring your own key, the request goes from your browser straight to the
            provider and no ledger row is written.
          </p>
        </Topic>

        <Topic id="github" title="GitHub">
          <p>
            Connecting GitHub stores an access token server-side, in a schema the browser cannot
            read. It is attached to outbound requests by the server and is never returned to the
            browser, written to a log, or placed in a URL. Disconnecting removes it.
          </p>
        </Topic>

        <Topic id="not-collected" title="What is not collected">
          <p>
            There is no analytics script, no tag manager, no session recording, no advertising
            pixel and no third-party tracker anywhere in this application. No fonts or stylesheets
            are fetched from another origin — they are served from the same site — so loading a
            page does not announce you to anyone else.
          </p>
          <p>
            The observability panel inside the workspace reads only what your own browser already
            measured during this session. Nothing from it is reported anywhere, and it is gone on
            reload.
          </p>
          <p>
            Your hosting provider will keep ordinary server logs, as every host does. ElvoCode does
            not add anything to them.
          </p>
        </Topic>

        <Topic id="rights" title="Getting your data out, or removing it">
          <p>
            Any project can be exported as a ZIP from the workspace at any time — the whole file
            tree, with nothing of ElvoCode in it. Projects can be deleted from the dashboard.
          </p>
          <p>
            Account deletion is not yet available from inside the application. That is a missing
            feature, and until it exists the operator of this deployment has to be asked directly.
          </p>
        </Topic>

        <Topic id="changes" title="Changes to this page">
          <p>
            This page is part of the repository and changes through the same public history as the
            rest of it, so what it said on any date can be checked rather than taken on trust.
          </p>
        </Topic>
      </Prose>
    </Page>
  );
}
