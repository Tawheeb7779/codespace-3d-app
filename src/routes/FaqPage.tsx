import { Page, PageHeading } from '@/components/marketing/Page';
import { FAQ } from '@/content/faq';

export default function FaqPage() {
  return (
    <Page
      title="FAQ"
      description="Straight answers about projects, the AI website builder, previews, saving, GitHub and the current limitations."
      path="/faq"
      heading={
        <PageHeading
          eyebrow="FAQ"
          title="Questions worth a straight answer"
          lede="Including the ones about what ElvoCode cannot do, which are usually the ones worth reading first."
        />
      }
    >
      <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6 sm:py-16">
        {/* Open by default rather than an accordion: these are short, and a
            page of closed rows makes a reader click nine times to find out
            whether the answer they need is here at all. */}
        <dl className="flex flex-col divide-y divide-line border-y border-line">
          {FAQ.map((entry) => (
            <div key={entry.id} id={entry.id} className="scroll-mt-20 py-7">
              <dt className="text-lg text-ink">{entry.question}</dt>
              <dd className="mt-3 flex flex-col gap-3 text-base leading-relaxed text-ink-muted">
                {entry.answer.map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Page>
  );
}
