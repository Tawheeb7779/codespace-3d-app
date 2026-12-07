import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Page } from '@/components/marketing/Page';
import { DOC_GROUPS, searchDocs, type DocBlock } from '@/content/docs';

function Blocks({ blocks }: { blocks: DocBlock[] }) {
  return (
    <>
      {blocks.map((block, index) => {
        if (block.kind === 'ul') {
          return (
            <ul key={index} className="flex list-disc flex-col gap-2 pl-5 marker:text-ink-faint">
              {block.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'note') {
          // Set apart because it is usually the sentence that saves someone
          // twenty minutes: a prerequisite, or a limit that is real.
          return (
            <p
              key={index}
              className="rounded border border-line bg-surface-sunken px-3.5 py-3 text-base text-ink-muted"
            >
              {block.text}
            </p>
          );
        }
        return (
          <p key={index} className="text-base leading-relaxed text-ink-muted">
            {block.text}
          </p>
        );
      })}
    </>
  );
}

export default function DocsPage() {
  const { sectionId } = useParams<{ sectionId?: string }>();
  const [query, setQuery] = useState('');

  const matches = useMemo(() => searchDocs(query), [query]);
  const searching = query.trim().length > 0;

  // A link to /docs/<id> should land on that section, not at the top of a long
  // page with the reader left to find it.
  useEffect(() => {
    if (!sectionId || searching) return;
    const target = document.getElementById(sectionId);
    if (target) target.scrollIntoView({ block: 'start' });
  }, [sectionId, searching]);

  return (
    <Page
      title="Documentation"
      description="How ElvoCode works: creating projects, the editor, the shell, the preview, version control, the AI assistant and GitHub."
      path={sectionId ? `/docs/${sectionId}` : '/docs'}
    >
      <div className="mx-auto flex max-w-6xl gap-12 px-4 py-10 sm:px-6 sm:py-14">
        {/* The index is a sibling of the content rather than a drawer: on a
            wide screen there is room for both, and a reader scanning for a
            heading should not have to open something first. */}
        <nav
          aria-label="Documentation"
          className="sticky top-20 hidden h-fit w-56 shrink-0 flex-col gap-6 lg:flex"
        >
          {DOC_GROUPS.map((group) => (
            <div key={group.id}>
              <h2 className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
                {group.title}
              </h2>
              <ul className="mt-2.5 flex flex-col gap-1.5">
                {group.sections.map((section) => (
                  <li key={section.id}>
                    <a
                      href={`#${section.id}`}
                      className="tap-target block text-base text-ink-muted transition-colors hover:text-ink"
                    >
                      {section.title}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <div className="min-w-0 flex-1">
          <header>
            <p className="text-2xs font-medium uppercase tracking-wider text-accent">
              Documentation
            </p>
            <h1 className="mt-3 text-3xl text-ink sm:text-4xl">How ElvoCode works</h1>
            <p className="mt-4 max-w-2xl text-lg text-ink-muted">
              Written against what the application does. Where a feature needs configuration this
              deployment may not have, that is said next to the feature rather than left out.
            </p>
          </header>

          <div className="relative mt-8">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint"
              aria-hidden
            />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search the documentation"
              aria-label="Search the documentation"
              className="w-full rounded border border-line bg-surface py-2.5 pl-9 pr-3 text-base text-ink placeholder:text-ink-faint focus:border-accent focus:outline-none"
            />
          </div>

          {searching ? (
            <div className="mt-10">
              <p className="text-base text-ink-faint" role="status">
                {matches.length === 0
                  ? `Nothing in the documentation matches “${query.trim()}”.`
                  : `${matches.length} ${matches.length === 1 ? 'section' : 'sections'} match “${query.trim()}”.`}
              </p>
              <div className="mt-6 flex flex-col gap-8">
                {matches.map((section) => (
                  <section key={section.id} id={section.id} className="scroll-mt-20">
                    <p className="text-2xs font-medium uppercase tracking-wider text-ink-faint">
                      {section.group}
                    </p>
                    <h2 className="mt-1.5 text-xl text-ink">{section.title}</h2>
                    <div className="mt-3 flex flex-col gap-3">
                      <Blocks blocks={section.blocks} />
                    </div>
                  </section>
                ))}
              </div>
            </div>
          ) : (
            <div className="mt-12 flex flex-col gap-14">
              {DOC_GROUPS.map((group) => (
                <div key={group.id} className="flex flex-col gap-10">
                  <h2 className="border-b border-line pb-2 text-2xs font-medium uppercase tracking-wider text-ink-faint">
                    {group.title}
                  </h2>
                  {group.sections.map((section) => (
                    <section key={section.id} id={section.id} className="scroll-mt-20">
                      <h3 className="text-xl text-ink">{section.title}</h3>
                      <div className="mt-3 flex flex-col gap-3">
                        <Blocks blocks={section.blocks} />
                      </div>
                    </section>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Page>
  );
}
