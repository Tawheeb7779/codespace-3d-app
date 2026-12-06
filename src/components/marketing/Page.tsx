import { useEffect, type ReactNode } from 'react';
import { SiteFooter } from '@/components/marketing/SiteFooter';
import { SiteHeader, type HeaderSection } from '@/components/marketing/SiteHeader';

const SITE = 'https://www.elvocode.com';

/**
 * Sets the title, description and canonical for a page, and puts them back on
 * the way out.
 *
 * There is no server rendering here, so a crawler sees these only once the
 * bundle has run. That is a real limit and not worth pretending about — but a
 * page whose tab and search snippet still say "Your Browser-Based Development
 * Environment" while the reader is on the privacy policy is worse.
 *
 * Restoring on unmount matters: without it, navigating from `/privacy` back to
 * `/` leaves the privacy title and canonical in place, and the canonical is
 * the one that would tell a crawler the home page is a duplicate.
 */
function useDocumentMeta(title: string, description: string, path: string) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = `${title} — ElvoCode`;

    const descriptionMeta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const previousDescription = descriptionMeta?.content ?? null;
    if (descriptionMeta) descriptionMeta.content = description;

    const canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    const previousCanonical = canonical?.href ?? null;
    if (canonical) canonical.href = `${SITE}${path}`;

    return () => {
      document.title = previousTitle;
      if (descriptionMeta && previousDescription !== null) descriptionMeta.content = previousDescription;
      if (canonical && previousCanonical !== null) canonical.href = previousCanonical;
    };
  }, [title, description, path]);
}

export interface PageProps {
  /** Goes in the tab, before the product name. */
  title: string;
  /** The meta description, and usually the sentence under the heading. */
  description: string;
  /** Path for the canonical link, e.g. `/about`. */
  path: string;
  /** Anchors for the header, on a page that has sections of its own. */
  sections?: readonly HeaderSection[];
  /** Rendered above the content, inside the measure. */
  heading?: ReactNode;
  children: ReactNode;
}

/**
 * The shell every public page sits in: one header, one footer, one measure.
 */
export function Page({ title, description, path, sections, heading, children }: PageProps) {
  useDocumentMeta(title, description, path);

  return (
    <div className="ta-ground flex h-full flex-col overflow-y-auto overflow-x-hidden">
      <SiteHeader sections={sections} />
      <main className="flex-1">
        {heading}
        {children}
      </main>
      <SiteFooter />
    </div>
  );
}

/** The standard heading block: an eyebrow, a title and a sentence. */
export function PageHeading({
  eyebrow,
  title,
  lede,
}: {
  eyebrow: string;
  title: string;
  lede: string;
}) {
  return (
    <div className="border-b border-line">
      <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6 sm:py-20">
        <p className="text-2xs font-medium uppercase tracking-wider text-accent">{eyebrow}</p>
        <h1 className="mt-3 text-3xl text-ink sm:text-4xl">{title}</h1>
        <p className="mt-4 text-lg text-ink-muted">{lede}</p>
      </div>
    </div>
  );
}

/** A section of running text, at a readable measure. */
export function Prose({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
      <div className="flex flex-col gap-8">{children}</div>
    </div>
  );
}

/** A heading plus its paragraphs, anchored so it can be linked to. */
export function Topic({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-20">
      <h2 className="text-xl text-ink">{title}</h2>
      <div className="mt-3 flex flex-col gap-3 text-base leading-relaxed text-ink-muted">
        {children}
      </div>
    </section>
  );
}
