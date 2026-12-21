import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { InternetSpeedField } from './InternetSpeedField';

function Host({ start, onKeep }: { start?: number; onKeep: (mbps: number | undefined) => void }) {
  const [mbps, setMbps] = useState(start);
  return (
    <InternetSpeedField
      ispMbps={mbps}
      onChange={(next) => {
        setMbps(next);
        onKeep(next);
      }}
    />
  );
}
const setup = (start?: number) => {
  const onKeep = vi.fn();
  render(<Host start={start} onKeep={onKeep} />);
  return {
    user: userEvent.setup(),
    box: screen.getByLabelText('Internet speed'),
    /** What the plan was last given. */
    kept: () => onKeep.mock.lastCall?.[0] as number | undefined,
    unit: screen.getByLabelText('Unit of the internet speed'),
  };
};

describe('InternetSpeedField', () => {
  it('shows a speed in the unit that suits it', () => {
    const { box, unit } = setup(2500);
    expect(box).toHaveValue(2.5);
    expect(unit).toHaveValue('Gbps');
  });

  it('keeps the unit while a number is typed, and takes fractions of a gigabit', async () => {
    const { user, box, unit, kept } = setup();
    await user.type(box, '1200');
    expect(kept()).toBe(1200);
    expect(unit).toHaveValue('Mbps');
    await user.clear(box);
    expect(kept()).toBeUndefined();
    await user.selectOptions(unit, 'Gbps');
    await user.type(box, '1.1');
    expect(kept()).toBe(1100);
  });

  it('means the number in the unit picked, unless that is faster than any connection', async () => {
    const { user, box, unit, kept } = setup();
    await user.type(box, '5');
    await user.selectOptions(unit, 'Gbps');
    expect(kept()).toBe(5000);
    await user.selectOptions(unit, 'Mbps');
    await user.clear(box);
    await user.type(box, '500');
    await user.selectOptions(unit, 'Gbps');
    expect(kept()).toBe(500);
    expect(box).toHaveValue(0.5);
  });

  it('takes a fraction typed before the unit that makes sense of it', async () => {
    const { user, box, unit, kept } = setup();
    await user.type(box, '2.5');
    expect(kept()).toBeUndefined();
    expect(screen.getByRole('alert')).toHaveTextContent('a whole number of Mbps');
    await user.selectOptions(unit, 'Gbps');
    expect(kept()).toBe(2500);
    expect(box).toHaveValue(2.5);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when no plan can have a speed, and gives the plan none', async () => {
    const { user, box, kept } = setup(5000);
    await user.type(box, '00');
    expect(box).toHaveValue(500);
    expect(kept()).toBeUndefined();
    await user.tab();
    expect(box).toHaveValue(500);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
