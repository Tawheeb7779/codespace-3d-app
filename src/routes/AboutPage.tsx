import { Page, PageHeading, Prose, Topic } from '@/components/marketing/Page';

export default function AboutPage() {
  return (
    <Page
      title="About"
      description="What ElvoCode is, the problem it solves, and how a development environment runs inside a browser tab."
      path="/about"
      heading={
        <PageHeading
          eyebrow="About"
          title="A development environment with nothing to install"
          lede="ElvoCode puts an editor, a bundler, a shell, version control and a live preview in a browser tab, and runs them on your machine rather than someone else's."
        />
      }
    >
      <Prose>
        <Topic id="problem" title="The problem it solves">
          <p>
            Starting work on an unfamiliar project usually costs an afternoon before a single line
            is written: a runtime of the right version, a package manager, dependencies that
            disagree, an editor configured again. Reviewing somebody else&rsquo;s branch costs the
            same afternoon a second time. Doing any of it on a borrowed laptop, a tablet, or a
            machine you are not allowed to install software on costs more than an afternoon,
            because it is simply not possible.
          </p>
          <p>
            Hosted IDEs answer this by moving the whole environment to a server, which replaces the
            setup problem with a queue, a bill and a network round trip between your keystroke and
            your code. ElvoCode answers it the other way: the editor, the bundler and the preview
            run in the tab. Opening a project is opening a page.
          </p>
        </Topic>

        <Topic id="how" title="How it works in a browser">
          <p>
            The editor is Monaco, the component VS Code is built on, so the editing itself is not
            an approximation of a desktop editor. Projects are bundled by esbuild compiled to
            WebAssembly — a real bundler, running in your tab, producing the same output it would
            from a terminal. The result is rendered in a sandboxed frame.
          </p>
          <p>
            That frame is sandboxed with scripts allowed and <code>allow-same-origin</code>{' '}
            deliberately withheld, so the code you are writing runs in an opaque origin: it cannot
            read the page around it, your session, or your other projects. The isolation is a
            property of the browser rather than a promise in a policy.
          </p>
          <p>
            Files live in a virtual file system that the editor, the shell, version control and the
            preview all read from, so a change in one is immediately true in the others. Version
            history uses git&rsquo;s model — stage, commit, branch, diff — and works with no account
            and no network.
          </p>
        </Topic>

        <Topic id="assistant" title="Working with the assistant">
          <p>
            The assistant has tools that act on the project rather than a chat box beside it: it
            reads files, searches, writes and edits them, runs the build and reads the diagnostics.
            What it reports having done is taken from a record of what it did, so a step it planned
            and skipped does not appear as finished.
          </p>
          <p>
            Asking it to build something runs in two turns. The first reads the project and writes a
            numbered plan while changing nothing; you read that plan; the second carries out the
            version you approved. A builder that starts writing files on the first message is one
            nobody can stop in time.
          </p>
        </Topic>

        <Topic id="who" title="Who it is for">
          <p>
            People who want to start or review something without rebuilding an environment first;
            people teaching or learning, where the setup is the part that loses the room; people on
            a machine they cannot install software on; and anyone who wants a scratch space that
            opens as quickly as a browser tab and keeps its work.
          </p>
          <p>
            It is not a replacement for a local toolchain on a large production codebase. A browser
            has limits a laptop does not, and the honest version of this page says so.
          </p>
        </Topic>

        <Topic id="open" title="The project itself">
          <p>
            ElvoCode&rsquo;s source is public, which is the only claim on this page you do not have
            to take on trust —{' '}
            <a
              href="https://github.com/Tawheeb7779/codespace-3d-app"
              target="_blank"
              rel="noreferrer noopener"
              className="tap-target text-accent underline-offset-2 hover:underline"
            >
              read the repository
            </a>
            . There are no user counts, customer logos or uptime figures anywhere on this site,
            because none have been measured.
          </p>
        </Topic>
      </Prose>
    </Page>
  );
}
