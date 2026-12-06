/**
 * The documentation, as data.
 *
 * Kept out of the page component so it can be searched, linked and checked.
 * `docs.test.ts` asserts the structure — unique ids, no empty sections, every
 * group reachable — because a documentation site that quietly loses a page is
 * worse than one that never had it.
 *
 * Everything here describes behaviour that exists in this repository. Where a
 * feature needs configuration the deployment may not have, the limit is
 * stated in the same breath as the feature rather than in a footnote. A
 * documented feature that turns out not to work is the fastest way to lose a
 * developer's trust.
 */

export type DocBlock =
  | { kind: 'p'; text: string }
  | { kind: 'ul'; items: string[] }
  /** A caveat, a prerequisite, or something that is deliberately not true yet. */
  | { kind: 'note'; text: string };

export interface DocSection {
  id: string;
  title: string;
  /** One sentence, used in search results and under the heading. */
  summary: string;
  blocks: DocBlock[];
}

export interface DocGroup {
  id: string;
  title: string;
  sections: DocSection[];
}

export const DOC_GROUPS: DocGroup[] = [
  {
    id: 'start',
    title: 'Getting started',
    sections: [
      {
        id: 'getting-started',
        title: 'What ElvoCode is',
        summary: 'An editor, a bundler, a shell and a preview, running in a browser tab.',
        blocks: [
          {
            kind: 'p',
            text: 'ElvoCode is a development environment that runs in the browser. The editor is Monaco — the same editor component as VS Code. Projects are bundled by esbuild compiled to WebAssembly, which runs in your tab rather than on a server, and the result is rendered in a sandboxed preview frame.',
          },
          {
            kind: 'p',
            text: 'Nothing is installed and there is no build server waiting on your code. The trade is the other way round from a hosted IDE: your machine does the work, so what you can build is bounded by what a browser can do rather than by a queue.',
          },
        ],
      },
      {
        id: 'accounts',
        title: 'Accounts and modes',
        summary: 'ElvoCode runs with an account, or entirely in your browser without one.',
        blocks: [
          {
            kind: 'p',
            text: 'With a deployment configured against Supabase, you sign up with an email address, Google or GitHub, and your projects are stored in Postgres under your account. Sessions use PKCE.',
          },
          {
            kind: 'p',
            text: 'Without those credentials the app starts in Local Development Mode: it issues a browser-local account and every project lives in IndexedDB in that browser. The interface says which mode it is in rather than implying the local one is the hosted one.',
          },
          {
            kind: 'note',
            text: 'Email sign-up requires confirming the address before you can sign in.',
          },
        ],
      },
      {
        id: 'create-project',
        title: 'Creating a project',
        summary: 'Seven starting points, from an empty folder to a Next.js skeleton.',
        blocks: [
          {
            kind: 'p',
            text: 'From the dashboard, create a project and pick a template. Each one is a real file tree you can open immediately, not a placeholder:',
          },
          {
            kind: 'ul',
            items: [
              'Vanilla HTML/CSS/JS',
              'React',
              'React + TypeScript',
              'Vite + TypeScript',
              'Node.js',
              'Next.js starter',
              'Empty project',
            ],
          },
          {
            kind: 'p',
            text: 'You can also import an existing project as a ZIP from the dashboard, or connect a GitHub repository.',
          },
        ],
      },
    ],
  },
  {
    id: 'workspace',
    title: 'The workspace',
    sections: [
      {
        id: 'dashboard',
        title: 'The dashboard',
        summary: 'Where your projects live, and where new ones start.',
        blocks: [
          {
            kind: 'p',
            text: 'The dashboard lists the projects on your account, newest first, and is where you create, import, rename and delete them. Opening one takes you to the workspace at /project/<id>; that address is stable, so it can be bookmarked and shared with collaborators who have access.',
          },
        ],
      },
      {
        id: 'editor',
        title: 'The code editor',
        summary: 'Monaco, with the settings you would expect to be able to change.',
        blocks: [
          {
            kind: 'p',
            text: 'Files open in tabs. Syntax highlighting, bracket matching, multi-cursor editing, find and replace, and go-to-definition within the project all come from Monaco.',
          },
          {
            kind: 'p',
            text: 'Settings → Editor controls font size, font family, indent size, word wrap, the minimap, line numbers, bracket pair colours, auto save and format on save. Settings → Appearance controls the colour theme, interface density and reduced motion.',
          },
        ],
      },
      {
        id: 'files',
        title: 'Files and folders',
        summary: 'A real tree over a virtual file system in your browser.',
        blocks: [
          {
            kind: 'p',
            text: 'The explorer creates, renames, moves and deletes files and folders. The tree is backed by a virtual file system that the editor, the bundler, the shell and the preview all read from, so a change in one is immediately visible to the others.',
          },
          {
            kind: 'p',
            text: 'A project can be exported as a ZIP at any time from the workspace top bar — the whole tree, as files, with nothing of ElvoCode in it.',
          },
        ],
      },
      {
        id: 'terminal',
        title: 'The shell',
        summary: 'Commands that operate on the project, not on a machine.',
        blocks: [
          {
            kind: 'p',
            text: 'The terminal is an xterm front end over a shell implemented in the browser. Its commands operate on the project’s virtual file system. It is not a Linux shell: it does not run arbitrary binaries, and it says so rather than printing plausible output for a command it does not have.',
          },
          {
            kind: 'note',
            text: 'Real Linux container workspaces — where project tests and arbitrary commands actually execute — require a separate gateway service and the VITE_CONTAINER_GATEWAY_URL setting. When no gateway is configured the interface reports that rather than pretending a command ran.',
          },
        ],
      },
      {
        id: 'preview',
        title: 'Previewing your project',
        summary: 'Your build, rendered in a frame that cannot reach the rest of the page.',
        blocks: [
          {
            kind: 'p',
            text: 'Run bundles the project with esbuild and renders the output in a preview frame. Build errors are shown with their file and position rather than as a blank frame.',
          },
          {
            kind: 'p',
            text: 'The frame is sandboxed with allow-scripts, allow-forms, allow-modals and allow-popups, and deliberately without allow-same-origin. Your code therefore runs in an opaque origin: it cannot read the ElvoCode page around it, your session, or your other projects.',
          },
        ],
      },
      {
        id: 'version-control',
        title: 'Version control',
        summary: 'Commits, branches and diffs, kept in the browser with the project.',
        blocks: [
          {
            kind: 'p',
            text: 'Each project has its own version history implemented in the browser, with git’s model: stage, commit, branch, switch and diff. It is independent of GitHub and works with no account and no network.',
          },
          {
            kind: 'note',
            text: 'It is not git itself. git clone is not available, and the history is ElvoCode’s own rather than a .git directory you can take elsewhere. Use the GitHub connection or a ZIP export to move work out.',
          },
        ],
      },
    ],
  },
  {
    id: 'assistant',
    title: 'The AI assistant',
    sections: [
      {
        id: 'assistant-basics',
        title: 'How the assistant works',
        summary: 'An agent with tools that read and change the real project.',
        blocks: [
          {
            kind: 'p',
            text: 'The assistant is not a chat window beside your code. It has tools that act on the project: reading files, searching, writing and editing files, deleting them, running the build, reading diagnostics and opening panels. What it tells you it did is taken from a record of what it actually did.',
          },
          {
            kind: 'p',
            text: 'Changes that destroy work ask for approval first, and a change ledger records which files were touched.',
          },
        ],
      },
      {
        id: 'assistant-providers',
        title: 'Providers and keys',
        summary: 'Gemini through the deployment, or your own key for other providers.',
        blocks: [
          {
            kind: 'p',
            text: 'Where a deployment is configured for it, Gemini is provided by ElvoCode: requests go to an Edge Function that checks your session and your rate limit before spending the deployment’s credential. There is no key for you to enter and no key in your browser.',
          },
          {
            kind: 'p',
            text: 'Anthropic and any OpenAI-compatible endpoint are bring-your-own-key. That key is held in sessionStorage for the tab only — never written to disk, never synced, and sent only to the provider you chose.',
          },
        ],
      },
      {
        id: 'builder',
        title: 'The AI website builder',
        summary: 'Describe it, read the plan, then let it build.',
        blocks: [
          {
            kind: 'p',
            text: 'The builder is two prepared turns over the same agent, not a second system with its own rules. The first asks it to read the project and write a numbered plan and to change nothing. You read the plan. The second asks it to carry out the plan you approved.',
          },
          {
            kind: 'p',
            text: 'That order is the point: a builder that starts writing files on your first message is one you cannot stop in time. The summary afterwards lists the files it really changed and the checks it really ran.',
          },
          {
            kind: 'note',
            text: 'Without a container workspace the agent can write files but cannot run your project’s test suite. It is told so, and reports that nothing was verified rather than claiming a pass.',
          },
        ],
      },
    ],
  },
  {
    id: 'integrations',
    title: 'Integrations and settings',
    sections: [
      {
        id: 'github',
        title: 'GitHub',
        summary: 'Connect a repository to fetch, pull and push.',
        blocks: [
          {
            kind: 'p',
            text: 'With a configured deployment, connecting GitHub runs an OAuth flow through two Edge Functions. Your GitHub token is stored server-side and attached to outbound requests there; it is never returned to the browser, logged, or placed in a URL. You can then connect a project to a repository and branch, and fetch, pull and push.',
          },
          {
            kind: 'p',
            text: 'In Local Development Mode there is no server to hold a token, so GitHub is reached directly from the browser with a personal access token you paste into Settings → Integrations. That token is held in sessionStorage for the tab only.',
          },
          {
            kind: 'note',
            text: 'The OAuth flow needs GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and FORGE_APP_ORIGIN configured on the deployment’s Edge Functions. Without them, connecting reports that the server is not configured.',
          },
        ],
      },
      {
        id: 'settings',
        title: 'Settings',
        summary: 'Ten sections, searchable, applying immediately.',
        blocks: [
          {
            kind: 'p',
            text: 'Settings is grouped into Editor, Appearance, Terminal, Runtime, Source control, Assistant, Workspace, Integrations, Keyboard and Account. The search box at the top filters across all of them.',
          },
          {
            kind: 'p',
            text: 'Preferences are stored in your browser, so they follow the browser rather than the account.',
          },
        ],
      },
    ],
  },
  {
    id: 'help',
    title: 'Troubleshooting',
    sections: [
      {
        id: 'troubleshooting',
        title: 'When something does not work',
        summary: 'The failures that have real, specific causes.',
        blocks: [
          {
            kind: 'ul',
            items: [
              'The assistant says it could not reach the provider: the request never arrived. On a deployment this usually means the Edge Function is not answering this site’s origin, which is a server configuration fault rather than your network.',
              'Sign-in fails for a new account: email sign-up requires confirming the address first.',
              'The preview is blank: open the problems panel. A build error is reported with its file and position rather than rendered.',
              'A command does nothing in the terminal: the browser shell implements a limited set. Commands it does not have say so.',
              'The assistant will not run your tests: that needs a container workspace, which the deployment may not have configured.',
            ],
          },
          {
            kind: 'p',
            text: 'Projects are saved as you work. In Local Development Mode they live in that browser’s IndexedDB — clearing site data removes them, and they do not follow you to another browser.',
          },
        ],
      },
    ],
  },
];

/** Every section, flattened — for search and for direct links. */
export const ALL_SECTIONS: Array<DocSection & { group: string }> = DOC_GROUPS.flatMap((group) =>
  group.sections.map((section) => ({ ...section, group: group.title })),
);

/** Case-insensitive search over titles, summaries and body text. */
export function searchDocs(query: string): Array<DocSection & { group: string }> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return ALL_SECTIONS.filter((section) => {
    const haystack = [
      section.title,
      section.summary,
      section.group,
      ...section.blocks.flatMap((block) =>
        block.kind === 'ul' ? block.items : [block.text],
      ),
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  });
}
