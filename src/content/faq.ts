/**
 * The questions a first-time visitor actually asks, answered from what the
 * application does.
 *
 * Data rather than markup so the landing page can show a few of them and the
 * FAQ page can show all of them from one source. `faq.test.ts` holds the ids
 * unique and the answers non-empty.
 */

export interface FaqEntry {
  id: string;
  question: string;
  /** Paragraphs. Several where an honest answer needs a caveat. */
  answer: string[];
}

export const FAQ: FaqEntry[] = [
  {
    id: 'what-is-elvocode',
    question: 'What is ElvoCode?',
    answer: [
      'A development environment that runs in a browser tab: the Monaco editor, a real bundler compiled to WebAssembly, a shell, git-style version control and a sandboxed live preview. Nothing is installed and your code is compiled on your own machine rather than on a server.',
    ],
  },
  {
    id: 'first-project',
    question: 'How do I create my first project?',
    answer: [
      'Sign up, then create a project from the dashboard and pick a starting point: Vanilla HTML/CSS/JS, React, React + TypeScript, Vite + TypeScript, Node.js, a Next.js starter, or an empty project. Each is a real file tree you can open and run immediately.',
      'You can also import an existing project as a ZIP, or connect a GitHub repository.',
    ],
  },
  {
    id: 'how-builder-works',
    question: 'How does the AI website builder work?',
    answer: [
      'You describe what you want. The assistant reads the project and writes a numbered plan without changing anything, so you can disagree with the approach before any file moves. When you approve it, the same agent carries the plan out using tools that create and edit real files in your project.',
      'The summary afterwards lists the files it actually changed and the checks it actually ran — not the steps the plan contained.',
    ],
  },
  {
    id: 'edit-generated',
    question: 'Can I edit the websites it generates?',
    answer: [
      'Yes. There is no separate "generated" state: the assistant writes into the same project tree you edit by hand, so everything it produces opens in the editor like any other file. You can keep editing, ask for further changes, or take over entirely.',
    ],
  },
  {
    id: 'preview',
    question: 'How do I preview my project?',
    answer: [
      'Run bundles the project and renders the result in the preview panel. Build errors are reported with their file and position rather than leaving a blank frame.',
      'The preview runs in a sandboxed frame without same-origin access, so your project cannot read the ElvoCode page around it, your session, or your other projects.',
    ],
  },
  {
    id: 'saved',
    question: 'Are my projects saved?',
    answer: [
      'Yes, as you work. On a deployment configured with Supabase they are stored in Postgres under your account and protected by row level security, so a project is readable only by you and the people you share it with.',
      'Without those credentials the app runs in Local Development Mode and projects live in that browser’s IndexedDB. They survive a reload, but clearing site data removes them and they do not follow you to another browser. The interface says which mode it is in.',
    ],
  },
  {
    id: 'github',
    question: 'Can I connect GitHub?',
    answer: [
      'Yes, where the deployment is configured for it. Connecting runs an OAuth flow and your GitHub token is held server-side — never returned to the browser, logged, or put in a URL. You can then link a project to a repository and branch and fetch, pull and push.',
      'In Local Development Mode there is no server to hold a token, so GitHub is reached directly from the browser with a personal access token you paste into Settings, held only for that tab.',
    ],
  },
  {
    id: 'generation-fails',
    question: 'What happens if a generation fails?',
    answer: [
      'You are told what failed and why, as specifically as the provider allows — a rejected key, a rate limit, a timeout and an outage are reported as different things, because only some of them are worth retrying immediately.',
      'Files written before the failure stay written; nothing is rolled back behind your back. The assistant reports what it changed and that nothing was verified, rather than claiming a success it did not have.',
    ],
  },
  {
    id: 'limitations',
    question: 'What are the current limitations?',
    answer: [
      'The shell is implemented in the browser and operates on the project’s file system; it is not a Linux shell and does not run arbitrary binaries. Running your project’s real test suite needs a separate container gateway service, which a deployment may not have configured.',
      'Version control is ElvoCode’s own implementation of git’s model rather than git itself — git clone is not available. Use the GitHub connection or a ZIP export to move work elsewhere.',
      'A browser has limits a laptop does not, so very large codebases are better served by a local toolchain.',
    ],
  },
  {
    id: 'support',
    question: 'How do I get help?',
    answer: [
      'The documentation covers how each part of the workspace behaves, including a troubleshooting section for the failures that have specific causes. For anything else, the project’s source is public and issues can be raised against the repository.',
    ],
  },
];
