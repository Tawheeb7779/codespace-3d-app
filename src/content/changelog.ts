/**
 * The changelog, from the repository's own history.
 *
 * Nothing here is invented. Every entry carries the short SHAs of the commits
 * it summarises and the date those commits were made, so any line can be
 * checked against the public history rather than believed.
 *
 * There are no version numbers because the repository has no tags. Inventing
 * "v1.2.0" to make the page look like a product would be the one thing on it
 * that was not true, so the entries are dated instead.
 */

export interface ChangelogChange {
  kind: 'added' | 'improved' | 'fixed';
  text: string;
  /** Short SHAs, linkable to the public history. */
  commits: string[];
}

export interface ChangelogEntry {
  /** ISO date of the most recent commit in the entry. */
  date: string;
  title: string;
  summary: string;
  changes: ChangelogChange[];
}

export const REPOSITORY = 'https://github.com/Tawheeb7779/codespace-3d-app';

export const CHANGELOG: ChangelogEntry[] = [
  {
    date: '2026-12-06',
    title: 'A green identity, and the pages a platform is expected to have',
    summary:
      'The visual identity moved to green and black, and the public side of the site stopped being a single page.',
    changes: [
      {
        kind: 'added',
        text: 'About, Documentation with search, FAQ, Privacy and Terms, each written from the application rather than from a template.',
        commits: ['e903431', '38363af'],
      },
      {
        kind: 'added',
        text: 'A real 404 page with a real 404 status, plus robots.txt, sitemap.xml and a canonical link. Every unknown address used to answer 200 with the home page.',
        commits: ['ce53741'],
      },
      {
        kind: 'added',
        text: 'A navigation a phone can use. Below 768px the section links were hidden and below 640px so was Sign in, with nothing in their place.',
        commits: ['d8bff9d'],
      },
      {
        kind: 'improved',
        text: 'The whole interface is green and black, driven by sixteen design tokens rather than colours scattered through components. Monaco, the terminal and the preview shells were retinted with it.',
        commits: ['2cda9eb'],
      },
      {
        kind: 'fixed',
        text: 'The assistant could not reach its provider from the live site. The Edge Functions answered one stale preview origin, so the browser blocked every reply and the app reported it as a network fault. Production origins now live in code and a secret can only add to them.',
        commits: ['76d74b2'],
      },
      {
        kind: 'fixed',
        text: 'The Supabase deploy workflow reported failure while changing nothing: the CLI had grown a confirmation prompt and a CI runner has no terminal to answer it.',
        commits: ['4371c1f'],
      },
      {
        kind: 'improved',
        text: 'The product is called ElvoCode everywhere a person reads it. Eighty-five strings still said the old name; storage keys were deliberately left alone so existing projects and settings survive.',
        commits: ['ded9d34'],
      },
    ],
  },
  {
    date: '2026-10-16',
    title: 'Renamed to ElvoCode',
    summary: 'The wordmark and the page title took the new name.',
    changes: [
      {
        kind: 'improved',
        text: 'The wordmark and document title became ElvoCode.',
        commits: ['1eec5b9', 'f4811d4'],
      },
    ],
  },
  {
    date: '2026-09-18',
    title: 'The hosted assistant made reliable',
    summary:
      'A run of fixes to the path between the browser and the model provider, where most of the failures were.',
    changes: [
      {
        kind: 'fixed',
        text: 'A turn survives a provider’s bad minute instead of ending, and reports a rate limit and an outage as different things.',
        commits: ['23a998e'],
      },
      {
        kind: 'fixed',
        text: 'The hosted Gemini model was migrated, and the request pipeline behind it repaired.',
        commits: ['685c6aa', '1282e0c'],
      },
      {
        kind: 'fixed',
        text: 'Upstream requests from the proxy are bounded, so a provider that accepts a connection and never answers can no longer hold a worker until the platform kills it.',
        commits: ['4d3363c'],
      },
    ],
  },
  {
    date: '2026-09-13',
    title: 'Deployment made repeatable',
    summary: 'The Edge Function deploy became something that could be run on purpose.',
    changes: [
      {
        kind: 'added',
        text: 'A manual workflow for deploying the ai-proxy function.',
        commits: ['109101a'],
      },
    ],
  },
  {
    date: '2026-09-12',
    title: 'The assistant streams, and the workspace holds together',
    summary:
      'Answers arrive as they are written, and a batch of correctness work across the workspace.',
    changes: [
      {
        kind: 'added',
        text: 'Replies stream as the provider writes them rather than appearing at the end, and the assistant asks a provider which models it has instead of asking you to remember.',
        commits: ['dc40725', '430349c'],
      },
      {
        kind: 'added',
        text: 'Where the server holds the key, the assistant opens already connected and asks for nothing.',
        commits: ['bc34fdb'],
      },
      {
        kind: 'improved',
        text: 'The keyboard focus ring reaches the places the keyboard actually goes, and the touch-target floor became something that fails a check rather than something merely intended.',
        commits: ['7d19dfb', '93a7a74'],
      },
      {
        kind: 'fixed',
        text: 'A project whose files the database did not return is refused rather than presented as empty, and the Empty project template gained a page so Run has something to run.',
        commits: ['0df721b', '7325e14'],
      },
    ],
  },
  {
    date: '2026-09-11',
    title: 'The agent can drive the IDE',
    summary: 'Tools that open panels and files, so the assistant can show its work.',
    changes: [
      {
        kind: 'added',
        text: 'The agent can open files, panels and the preview, and errors are reported from where the error is.',
        commits: ['17157cf', '29bb4a9'],
      },
    ],
  },
  {
    date: '2026-09-10',
    title: 'The workspace panels',
    summary:
      'A large batch: the AI project builder, the UI builder, and the panels that report on a project from signals it has actually measured.',
    changes: [
      {
        kind: 'added',
        text: 'The AI project builder and the database studio.',
        commits: ['86ede10'],
      },
      {
        kind: 'added',
        text: 'A UI builder that edits the source that produced the element.',
        commits: ['f020d1d'],
      },
      {
        kind: 'added',
        text: 'Project health, observability and a security centre, each over signals the project already produced rather than estimates.',
        commits: ['8748576', 'cc3961a', 'f34f8f0'],
      },
      {
        kind: 'added',
        text: 'Shared editing with a CRDT over Supabase Realtime, presence, and comments on a project’s code.',
        commits: ['a77c128', '2ef6b20', '6a78e91'],
      },
      {
        kind: 'added',
        text: 'An API studio that sends from the browser rather than through a relay, and an environment manager that does not pretend to hold secrets it cannot protect.',
        commits: ['dfa2ef5', '4f36a86'],
      },
    ],
  },
  {
    date: '2026-09-09',
    title: 'Version control, the Linux workspace, and a security pass',
    summary: 'Git’s model in the browser, a container workspace, and the gate before any of it shipped.',
    changes: [
      {
        kind: 'added',
        text: 'Version control with git’s model, and an independent Linux container workspace.',
        commits: ['2e7e413'],
      },
      {
        kind: 'fixed',
        text: 'The container gateway was hardened after an independent audit, and what one client can ask of it is bounded.',
        commits: ['4562f56', '3f6fe36', 'cad84ea'],
      },
    ],
  },
];
