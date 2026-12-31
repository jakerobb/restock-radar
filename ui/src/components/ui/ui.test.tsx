import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { Badge } from './Badge';
import { LoadState } from './LoadState';
import { Menu } from './Menu';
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

describe('LoadState', () => {
  const q = (o: Partial<{ data: unknown; isPending: boolean; isError: boolean }> = {}) => ({
    data: undefined,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
    ...o,
  });

  it('says it is loading while the first query is pending, not while only another is', () => {
    const { rerender } = render(<LoadState queries={[q({ isPending: true }), q()]} what="the catalog" />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    rerender(<LoadState queries={[q({ data: 1 }), q({ isPending: true })]} what="the catalog" />);
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });

  it('says what failed and retries the queries that did, but not one that still has data', async () => {
    const failed = q({ isError: true });
    const stale = q({ isError: true, data: 1 });
    render(<LoadState queries={[stale, failed]} what="the catalog" />);
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the catalog.");
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(failed.refetch).toHaveBeenCalled();
    expect(stale.refetch).not.toHaveBeenCalled();
  });

  it('shows nothing for a failure with data to show, and draws a compact error as a line', () => {
    const { rerender } = render(<LoadState queries={[q({ isError: true, data: 1 })]} what="the status" />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    rerender(<LoadState queries={[q({ isError: true })]} what="the history" compact />);
    expect(screen.getByRole('alert').tagName).toBe('P');
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the history. Retry");
  });
});

describe('Menu', () => {
  const setup = () => {
    const picked = vi.fn();
    render(
      <>
        <Menu
          label="Things to do"
          groups={[
            [
              { label: 'One', onSelect: () => picked('one') },
              { label: 'Two', onSelect: () => picked('two'), disabled: true },
            ],
            [],
            [{ label: 'Three', onSelect: () => picked('three') }],
          ]}
        >
          Do
        </Menu>
        <button type="button">After</button>
      </>,
    );
    return { picked, button: screen.getByRole('button', { name: 'Things to do' }) };
  };
  const item = (name: string) => screen.getByRole('menuitem', { name });

  it('opens on its first item, and moves with the arrow keys, Home and End, past what is disabled', async () => {
    const { button, picked } = setup();
    const user = userEvent.setup();
    button.focus();
    await user.keyboard('{ArrowDown}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(item('One')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(item('Three')).toHaveFocus();
    await user.keyboard('{ArrowDown}'); // round to the top
    expect(item('One')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(item('Three')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(item('One')).toHaveFocus();
    await user.keyboard('{End}{Enter}');
    expect(picked.mock.calls).toEqual([['three']]);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
  });

  it('closes on Escape, Tab, a click elsewhere or a second click, choosing nothing', async () => {
    const { button, picked } = setup();
    const user = userEvent.setup();
    await user.click(button);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    await user.click(button);
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
    await user.click(button);
    await user.click(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await user.click(button);
    await user.click(button);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(picked).not.toHaveBeenCalled();
  });
});
