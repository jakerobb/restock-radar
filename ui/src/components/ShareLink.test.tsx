import { act, fireEvent, render, screen } from '@testing-library/react';
import { ShareLink } from './ShareLink';

const URL = 'https://radar.example/plan/abc';

describe('ShareLink', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const click = async (name: string) => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name }));
    });
  };
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('says it copied, then offers to copy again', async () => {
    const write = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    render(<ShareLink what="plan" url={URL} />);
    await click('Share this plan');
    await click('Copy link');
    expect(write).toHaveBeenLastCalledWith(URL);

    // A second copy while it still says so starts the wait over.
    await wait(1500);
    await click('Copied');
    await wait(1500);
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    await wait(500);
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();

    await click('Copy link');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(write).toHaveBeenCalledTimes(3);
  });
});
