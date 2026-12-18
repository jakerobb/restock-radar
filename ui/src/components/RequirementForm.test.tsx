import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RequirementForm } from './RequirementForm';

function setup() {
  const onAdd = vi.fn();
  render(<RequirementForm onAdd={onAdd} />);
  const add = () => userEvent.click(screen.getByRole('button', { name: 'Add' }));
  const kind = (k: string) => userEvent.selectOptions(screen.getByRole('combobox', { name: 'Kind of requirement' }), k);
  const field = (label: string) => screen.getByLabelText(label);
  return { onAdd, add, kind, field };
}

describe('RequirementForm', () => {
  it('adds a port of any kind when nothing is chosen', async () => {
    const { onAdd, add } = setup();
    await add();
    expect(onAdd).toHaveBeenCalledWith({
      kind: 'port',
      minSpeedMbps: undefined,
      media: undefined,
      poeClass: undefined,
      poeDirection: undefined,
      minCount: undefined,
    });
  });

  it('adds a port with a speed, connector, PoE class and direction, and how many', async () => {
    const { onAdd, add, field } = setup();
    expect(field('PoE direction')).toBeDisabled(); // a direction only means something with PoE
    await userEvent.selectOptions(field('At least'), '10 GbE');
    await userEvent.selectOptions(field('Connector'), 'SFP+');
    await userEvent.selectOptions(field('PoE at least'), 'PoE+');
    expect(field('PoE direction')).toBeEnabled();
    await userEvent.selectOptions(field('PoE direction'), 'in (powers this)');
    await userEvent.type(field('How many'), '4');
    await add();
    expect(onAdd).toHaveBeenCalledWith({
      kind: 'port',
      minSpeedMbps: 10000,
      media: 'sfp+',
      poeClass: 'PoE+',
      poeDirection: 'in',
      minCount: 4,
    });
  });

  it('gives no direction for PoE in either direction', async () => {
    const { onAdd, add, field } = setup();
    await userEvent.selectOptions(field('PoE at least'), 'PoE');
    await userEvent.selectOptions(field('PoE direction'), 'either');
    await add();
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ poeClass: 'PoE', poeDirection: undefined }));
  });

  it('asks only for a port, with no kind to choose, when that is all it is for', async () => {
    const onAdd = vi.fn();
    render(<RequirementForm onAdd={onAdd} kinds={['port']} lead="Leave ports free:" />);
    expect(screen.queryByRole('combobox', { name: 'Kind of requirement' })).not.toBeInTheDocument();
    expect(screen.getByText('Leave ports free:')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText('At least'), '2.5 GbE');
    await userEvent.type(screen.getByLabelText('How many'), '24');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ kind: 'port', minSpeedMbps: 2500, minCount: 24 }));
  });

  it.each(['0', '1.5', 'two'])('refuses %s ports', async (count) => {
    const { onAdd, add, field } = setup();
    await userEvent.type(field('How many'), count);
    await add();
    expect(screen.getByRole('alert')).toHaveTextContent('How many ports must be a whole number of at least 1.');
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('adds a radio on a band, with the TX power and gain it needs', async () => {
    const { onAdd, add, kind, field } = setup();
    await kind('radio');
    expect(field('Band')).toHaveValue('6 GHz');
    await userEvent.selectOptions(field('Band'), '5 GHz');
    await userEvent.type(field('TX power ≥ (dBm)'), '26');
    await userEvent.type(field('Antenna gain ≥ (dBi)'), '5.5');
    await add();
    expect(onAdd).toHaveBeenCalledWith({ kind: 'radio', band: '5 GHz', minTxDbm: 26, minGainDbi: 5.5 });
  });

  it('refuses a radio figure that is not a number', async () => {
    const { onAdd, add, kind, field } = setup();
    await kind('radio');
    await userEvent.type(field('Antenna gain ≥ (dBi)'), 'high');
    await add();
    expect(screen.getByRole('alert')).toHaveTextContent('TX power and antenna gain must be numbers.');
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('adds a number between a minimum and a maximum, or with only one of them', async () => {
    const { onAdd, add, kind, field } = setup();
    await kind('metric');
    await userEvent.selectOptions(field('Number'), 'Max power draw (W)');
    await userEvent.type(field('At most'), '30');
    await add();
    expect(onAdd).toHaveBeenLastCalledWith({ kind: 'metric', name: 'power_draw_max_w', min: undefined, max: 30 });
    await userEvent.type(field('At least'), '10');
    await add();
    expect(onAdd).toHaveBeenLastCalledWith({ kind: 'metric', name: 'power_draw_max_w', min: 10, max: 30 });
  });

  it.each([
    ['', '', 'Give a minimum, a maximum, or both.'],
    ['lots', '', 'Minimum and maximum must be numbers.'],
    ['', '-1', 'Minimum and maximum must be numbers.'],
    ['50', '10', 'The minimum is above the maximum.'],
  ])('refuses a number from "%s" to "%s"', async (min, max, message) => {
    const { onAdd, add, kind, field } = setup();
    await kind('metric');
    if (min) {
      await userEvent.type(field('At least'), min);
    }
    if (max) {
      await userEvent.type(field('At most'), max);
    }
    await add();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('adds rack mounting, of any height or no taller than a number of units', async () => {
    const { onAdd, add, kind, field } = setup();
    await kind('rack');
    await add();
    expect(onAdd).toHaveBeenLastCalledWith({ kind: 'rack', maxUnits: undefined });
    await userEvent.type(field('No taller than (U)'), '2');
    await add();
    expect(onAdd).toHaveBeenLastCalledWith({ kind: 'rack', maxUnits: 2 });
  });

  it('refuses a rack height that is not a whole number of units, and clears the message once it is', async () => {
    const { onAdd, add, kind, field } = setup();
    await kind('rack');
    await userEvent.type(field('No taller than (U)'), '1.5');
    await add();
    expect(screen.getByRole('alert')).toHaveTextContent('Rack height must be a whole number of units.');
    await userEvent.clear(field('No taller than (U)'));
    await userEvent.type(field('No taller than (U)'), '1');
    await add();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onAdd).toHaveBeenCalledWith({ kind: 'rack', maxUnits: 1 });
  });
});
