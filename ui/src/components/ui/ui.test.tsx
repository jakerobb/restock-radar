import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Badge } from './Badge';
import { Notice } from './Notice';
import { Page } from './Page';
import { Tabs } from './Tabs';
import { toneClasses } from './tone';

describe('Badge', () => {
  it('takes its colours from the tone map', () => {
    render(<Badge tone="ok">In stock</Badge>);
    for (const cls of toneClasses.ok.split(' ')) {
      expect(screen.getByText('In stock')).toHaveClass(cls);
    }
  });
});

describe('Notice', () => {
  it('announces errors as alerts and successes as status', () => {
    render(
      <>
        <Notice tone="bad">broke</Notice>
        <Notice tone="ok">fine</Notice>
      </>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('broke');
    expect(screen.getByRole('status')).toHaveTextContent('fine');
  });
});

describe('Tabs', () => {
  const TABS = [
    { id: 'a', label: 'Alpha' },
    { id: 'b', label: 'Beta' },
    { id: 'c', label: 'Gamma' },
  ] as const;

  function Harness() {
    const [tab, setTab] = useState<'a' | 'b' | 'c'>('a');
    return (
      <Tabs label="Sections" tabs={TABS} selected={tab} onSelect={setTab}>
        Showing {tab}
      </Tabs>
    );
  }

  it('shows the chosen tab, labelled by it, and only that tab takes focus from Tab', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('tab', { name: 'Beta' }));
    expect(screen.getByRole('tab', { name: 'Beta' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Beta' })).toHaveTextContent('Showing b');
    expect(screen.getAllByRole('tab').map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
  });

  it('moves with the arrow keys, wrapping at the ends, and jumps with Home and End', async () => {
    render(<Harness />);
    await userEvent.click(screen.getByRole('tab', { name: 'Alpha' }));
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'Gamma' })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Showing c');
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Gamma' })).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Alpha' })).toHaveFocus();
  });
});

describe('Page', () => {
  it('is a main landmark headed by its title, hidden on wide screens unless shown', () => {
    render(
      <>
        <Page title="Status">body</Page>
        <Page title="UDM Pro" showTitle />
      </>,
    );
    const [hidden, shown] = screen.getAllByRole('main');
    expect(hidden).toHaveClass('md:pt-3');
    expect(screen.getByRole('heading', { level: 1, name: 'Status' })).toHaveClass('md:sr-only');
    expect(shown).not.toHaveClass('md:pt-3');
    expect(screen.getByRole('heading', { level: 1, name: 'UDM Pro' })).not.toHaveClass('md:sr-only');
  });
});
