import { render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlanSettings } from './PlanSettings';

type Props = ComponentProps<typeof PlanSettings>;
const show = (over: Partial<Props>) =>
  render(
    <PlanSettings
      internet={{}}
      keepDays={undefined}
      asksInternet
      asksFootage
      open={false}
      onToggle={vi.fn()}
      {...over}
    />,
  );
const fields = <input aria-label="Field" />;

describe('PlanSettings', () => {
  it.each<[string, Partial<Props>]>([
    ['Internet speed not given · No footage target', {}],
    ['Internet speed not given', { asksFootage: false }],
    ['No footage target', { asksInternet: false }],
    ['1 Gbps internet · No footage target', { internet: { mbps: 1000 } }],
    ['Internet on SFP · 1 day of footage', { internet: { port: 'sfp' }, keepDays: 1 }],
    ['2.5 Gbps internet on RJ45 · 30 days of footage', { internet: { mbps: 2500, port: 'rj45' }, keepDays: 30 }],
    // What was given is still said when nothing in the plan has to do with it any more, so that it can be taken back.
    [
      '1 Gbps internet · 30 days of footage',
      { internet: { mbps: 1000 }, keepDays: 30, asksInternet: false, asksFootage: false },
    ],
  ])('says “%s”', (words, over) => {
    show({ ...over, children: fields });
    expect(screen.getByRole('button', { name: `${words}, options for the whole plan` })).toBeInTheDocument();
    expect(screen.queryByLabelText('Field')).not.toBeInTheDocument();
  });

  it('shows the fields when open', () => {
    show({ open: true, children: fields });
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('group', { name: 'Options for the whole plan' })).toContainElement(
      screen.getByLabelText('Field'),
    );
  });

  it('is nothing when the plan has to do with neither', () => {
    const { container } = show({ asksInternet: false, asksFootage: false, children: fields });
    expect(container).toBeEmptyDOMElement();
  });

  it('says only what was given in a plan that can’t be changed', () => {
    const { container, rerender } = show({ keepDays: 30 });
    expect(container).toHaveTextContent(/^30 days of footage$/);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(
      <PlanSettings internet={{}} keepDays={undefined} asksInternet asksFootage open={false} onToggle={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
