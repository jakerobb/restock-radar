import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import type { Product } from '../api/types';
import type { Mount } from '../lib/finderFilters';
import { formatPrice } from '../lib/format';
import type { DerivedLine } from '../lib/planChecks';
import { cn } from '../lib/cn';
import { PlanRegionNotice } from './PlanRegionNotice';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

/**
 * The frame the finders under the plan's checks share (those in the Add dialog have its tabs instead): a card under the plan's checks, titled with what it looks for, with a way to close
 * it and a note when the plan mixes store regions. What it asks and what it finds are the finder's own.
 */
export function FinderCard({
  title,
  plan,
  onClose,
  children,
}: {
  title: string;
  plan: DerivedLine[];
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Card
      className="mt-5"
      title={title}
      titleClassName="text-lg"
      aside={
        <button
          type="button"
          className="cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink"
          onClick={onClose}
        >
          Close
        </button>
      }
    >
      <PlanRegionNotice refs={plan.map((l) => l.view.line.ref)} />
      {children}
    </Card>
  );
}

/** A product an option adds, so many of it, under its own title unless given another (a rack's size, say). */
export interface OptionPart {
  product: Product;
  qty?: number;
  title?: string;
}

const partName = (p: OptionPart) => `${(p.qty ?? 1) > 1 ? `${p.qty} × ` : ''}${p.title ?? p.product.title}`;

/**
 * One option a finder offers: what it adds, linked, with its price and stock; the facts about it, as FinderFacts; and a
 * button that adds it to the plan or, with `replacing`, puts it in place of that line.
 */
export function FinderOption({
  label,
  parts,
  cents,
  currency,
  inStock,
  replacing,
  onAdd,
  children,
}: {
  /** What makes it stand out, such as "Cheapest"; only the shortlist has one. */
  label?: string;
  parts: OptionPart[];
  cents: number | null;
  currency: string;
  inStock: boolean;
  /** The name of the line this would take the place of. */
  replacing?: string;
  onAdd: () => void;
  children?: ReactNode;
}) {
  const names = parts.map(partName).join(' and ');
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3">
      <div className="min-w-0 flex-1 basis-56 text-sm">
        {label && <div className="eyebrow">{label}</div>}
        <div className="mt-0.5">
          {parts.map((p, i) => (
            <span key={`${p.product.region}/${p.product.slug}`}>
              {i > 0 && ' + '}
              {(p.qty ?? 1) > 1 && `${p.qty} × `}
              <Link
                to="/p/$region/$slug"
                params={{ region: p.product.region, slug: p.product.slug }}
                className="text-accent underline-offset-2 hover:underline"
              >
                {p.title ?? p.product.title}
              </Link>
            </span>
          ))}
          <span className="ml-2 font-medium tabular-nums">{cents === null ? 'n/a' : formatPrice(cents, currency)}</span>
          <Badge tone={inStock ? 'ok' : 'bad'} className="ml-2">
            {inStock ? 'In stock' : 'Not in stock'}
          </Badge>
        </div>
        {children}
      </div>
      <Button
        variant="secondary"
        className="shrink-0 py-1 text-sm"
        aria-label={replacing ? `Replace ${replacing} with ${names}` : `Add ${names} to the plan`}
        onClick={onAdd}
      >
        {replacing ? 'Use this instead' : 'Add to plan'}
      </Button>
    </li>
  );
}

/** A line about an option, muted unless given a colour of its own. */
export function FinderFact({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('mt-0.5', className ?? 'text-muted')}>{children}</div>;
}

/** The rack mounts an option comes with, if any. */
export function MountsFact({ mounts }: { mounts: Mount[] }) {
  if (mounts.length === 0) {
    return null;
  }
  return (
    <FinderFact>
      With {mounts.map((m) => `${m.qty > 1 ? `${m.qty} × ` : ''}${m.product.title}`).join(', ')}, which it needs to go
      in a rack.
    </FinderFact>
  );
}

/** The plan's lines an option replaces, if any, and why: by default, that they can't be bought now. */
export function ReplacesFact({ replaces, why = "can't be bought now" }: { replaces: DerivedLine[]; why?: string }) {
  if (replaces.length === 0) {
    return null;
  }
  return (
    <FinderFact>
      Replaces {replaces.map((l) => l.view.product?.title ?? l.view.line.ref).join(', ')}, which {why}.
    </FinderFact>
  );
}

/** A finder's shortlist of FinderOptions. */
export function OptionList({ children }: { children: ReactNode }) {
  return <ul className="mt-2 divide-y divide-line">{children}</ul>;
}

/** More FinderOptions, folded away under a summary such as "12 switches would work in all". */
export function MoreOptions({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-muted">{summary}</summary>
      <ul className="mt-1 divide-y divide-line">{children}</ul>
    </details>
  );
}
