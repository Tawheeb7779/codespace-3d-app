import { cx } from '@/lib/utils';

export function Mark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cx('shrink-0', className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="square"
      strokeLinejoin="miter"
    >
      <path d="M7.5 7.5 12 12l-4.5 4.5" />
      <path d="M13.5 16.5h4" />
    </svg>
  );
}

const SIZES = {
  sm: { box: 'h-5 w-5 rounded', glyph: 'h-3.5 w-3.5', text: 'text-base' },
  md: { box: 'h-6 w-6 rounded', glyph: 'h-4 w-4', text: 'text-md' },
} as const;

export function Wordmark({
  size = 'md',
  className,
}: {
  size?: keyof typeof SIZES;
  className?: string;
}) {
  const step = SIZES[size];

  return (
    <span className={cx('flex items-center gap-2', className)}>
      <span
        className={cx(
          'flex items-center justify-center bg-accent text-accent-ink',
          step.box,
        )}
      >
        <Mark className={step.glyph} />
      </span>

      <span className={cx('font-semibold tracking-tight text-ink', step.text)}>
        Elvo<span className="font-medium tracking-[0.04em] text-ink-muted">Code</span>
      </span>
    </span>
  );
}
