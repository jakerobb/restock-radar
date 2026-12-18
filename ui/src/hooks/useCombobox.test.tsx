import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { useCombobox } from './useCombobox';

const ITEMS = ['Alpha', 'Beta', 'Gamma'];

function Box({ selectOnly = false, onPick }: { selectOnly?: boolean; onPick: (item: string) => void }) {
  const [open, setOpen] = useState(false);
  const combo = useCombobox({ items: ITEMS, open, onOpen: () => setOpen(true), onPick, selectOnly });
  return (
    <>
      <input aria-label="Box" {...combo.inputProps} />
      {open && (
        <ul {...combo.listProps} aria-label="Choices">
          {ITEMS.map((item, i) => (
            <li key={item} {...combo.optionProps(i)}>
              {item}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

describe('useCombobox', () => {
  it('opens on an arrow key, then moves through the options, wrapping, and chooses with Enter', async () => {
    const onPick = vi.fn();
    render(<Box onPick={onPick} />);
    const box = screen.getByRole('combobox', { name: 'Box' });
    box.focus();
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await userEvent.keyboard('{Enter}');
    expect(onPick).not.toHaveBeenCalled(); // nothing to choose while closed

    await userEvent.keyboard('{ArrowDown}');
    expect(box).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('option', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{ArrowUp}');
    const gamma = screen.getByRole('option', { name: 'Gamma' });
    expect(gamma).toHaveAttribute('aria-selected', 'true');
    expect(box).toHaveAttribute('aria-activedescendant', gamma.id);
    expect(box).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
    await userEvent.keyboard('{Enter}');
    expect(onPick).toHaveBeenCalledWith('Gamma');
  });

  it('leaves Home, End and Space to a text box, and uses them in a select-only list', async () => {
    const onPick = vi.fn();
    const { unmount } = render(<Box onPick={onPick} />);
    screen.getByRole('combobox').focus();
    await userEvent.keyboard('{ArrowDown}{End} ');
    expect(screen.getByRole('option', { name: 'Alpha' })).toHaveAttribute('aria-selected', 'true');
    expect(onPick).not.toHaveBeenCalled();
    unmount();

    render(<Box selectOnly onPick={onPick} />);
    const box = screen.getByRole('combobox');
    expect(box).toHaveAttribute('aria-haspopup', 'listbox');
    expect(box).not.toHaveAttribute('aria-autocomplete');
    box.focus();
    await userEvent.keyboard('{ArrowDown}{End}');
    expect(screen.getByRole('option', { name: 'Gamma' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Home} ');
    expect(onPick).toHaveBeenCalledWith('Alpha');
  });
});
