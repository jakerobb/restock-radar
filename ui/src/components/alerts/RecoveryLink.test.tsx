import { act, fireEvent, render, screen } from '@testing-library/react';
import { recoveryLink } from '../../lib/subscriber';
import { RecoveryLink } from './RecoveryLink';

describe('RecoveryLink', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says it copied, then offers to copy again', async () => {
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    render(<RecoveryLink id="abc" />);
    fireEvent.click(screen.getByRole('button', { name: 'Show my recovery link' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    });
    expect(write).toHaveBeenCalledWith(recoveryLink('abc'));
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
  });
});
