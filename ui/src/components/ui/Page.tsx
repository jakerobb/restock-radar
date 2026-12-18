import type { ComponentProps, ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** Literal classes, so Tailwind finds them. */
const widths = {
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
  '6xl': 'max-w-6xl',
  full: '',
} as const;

type PageProps = Omit<ComponentProps<'main'>, 'title'> & {
  /** The page's h1. */
  title: string;
  /**
   * Show the title on every screen. By default it shows only where the pages are tucked into the ☰ menu: where the
   * navigation bar lists them, it already says which page this is, so the title is only for screen readers there.
   */
  showTitle?: boolean;
  /** How wide the page may grow. */
  width?: keyof typeof widths;
};

/** A page: its main landmark, padding, width and h1. The only place a page's frame is defined. */
export function Page({ title, showTitle = false, width = 'full', className, children, ...props }: PageProps) {
  return (
    <main
      {...props}
      // With its title hidden, the page starts closer to the navigation bar.
      className={cn('px-4 pt-6 pb-12', !showTitle && 'md:pt-3', widths[width], className)}
    >
      <h1 className={cn('text-2xl font-bold', !showTitle && 'md:sr-only')}>{title}</h1>
      {children}
    </main>
  );
}

/** A line of muted text in place of a page's content, such as "Loading…" or "No products match your search." */
export function PageMessage({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-muted">{children}</p>;
}
