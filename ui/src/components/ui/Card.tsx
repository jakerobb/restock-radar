import type { ComponentProps } from 'react'
import { cn } from '../../lib/cn'

type CardProps = ComponentProps<'section'> & {
  /** Rendered as the card's h2 and, unless aria-label says otherwise, as its accessible name. */
  title?: string
  /** Extra classes for the title's h2, e.g. text-lg on the app's own pages. */
  titleClassName?: string
}

/**
 * A bordered surface. Paragraphs and lists directly inside it are spaced apart on their own (see .card in index.css);
 * any other layout inside it is the caller's business.
 */
export function Card({ title, titleClassName, className, children, ...props }: CardProps) {
  return (
    <section
      aria-label={title}
      {...props}
      className={cn('card rounded-xl border border-line bg-surface p-4', className)}
    >
      {title && <h2 className={cn('font-semibold', titleClassName)}>{title}</h2>}
      {children}
    </section>
  )
}
