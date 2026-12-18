import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/cn';

type CardProps = Omit<ComponentProps<'section'>, 'title'> & {
  /**
   * The card's heading. A string also becomes the card's accessible name; for anything richer (a count in a span, say),
   * give aria-label too. An aria-label always wins over the title.
   */
  title?: ReactNode;
  /** The title's heading level: 2 unless the card sits under a heading of its own. */
  titleLevel?: 2 | 3;
  /** Extra classes for the title, e.g. text-lg on the app's own pages. */
  titleClassName?: string;
  /** Shown at the end of the title's row, such as a count or a button. It keeps its width; the title wraps instead. */
  aside?: ReactNode;
};

/**
 * A bordered surface. Paragraphs and lists directly inside it are spaced apart on their own (see .card in index.css);
 * any other layout inside it is the caller's business.
 */
export function Card({ title, titleLevel = 2, titleClassName, aside, className, children, ...props }: CardProps) {
  const Heading = `h${titleLevel}` as const;
  const heading = title != null && title !== '' && (
    <Heading className={cn('font-semibold', aside && 'min-w-0', titleClassName)}>{title}</Heading>
  );
  return (
    <section
      aria-label={typeof title === 'string' ? title : undefined}
      {...props}
      className={cn('card rounded-xl border border-line bg-surface p-4', className)}
    >
      {aside ? (
        <div className="flex items-baseline justify-between gap-3">
          {heading}
          <div className="shrink-0">{aside}</div>
        </div>
      ) : (
        heading
      )}
      {children}
    </section>
  );
}
