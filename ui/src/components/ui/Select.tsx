import type { ComponentProps } from 'react';
import { cn } from '../../lib/cn';

export function Select({ className, ...props }: ComponentProps<'select'>) {
  return (
    <select
      className={cn('rounded-lg border border-line bg-surface px-2.5 py-2 text-ink', 'focus-ring-flush', className)}
      {...props}
    />
  );
}
