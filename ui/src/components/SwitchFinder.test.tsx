import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { productsResponse } from '../test/fixtures';
import { renderWithClient, stubFetch } from '../test/render';
import { SwitchFinder } from './SwitchFinder';

describe('SwitchFinder', () => {
  it('offers hot-swappable power supplies below the power methods, and only while AC is accepted', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET /v1/products': { body: productsResponse() } });
    renderWithClient(<SwitchFinder plan={[]} products={[]} derived={[]} onAdd={() => {}} onClose={() => {}} />);
    const crps = () => screen.queryByRole('checkbox', { name: /Hot-swappable power supplies/ });
    expect(screen.getByRole('checkbox', { name: 'AC' })).toBeChecked(); // AC and PoE are the defaults
    expect(crps()).toBeInTheDocument();
    // It follows the power methods in the page, not the mounting row above them.
    expect(
      crps()!.compareDocumentPosition(screen.getByRole('checkbox', { name: 'PoE' })) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    await user.click(screen.getByRole('checkbox', { name: 'AC' }));
    expect(crps()).not.toBeInTheDocument();
  });

  it('takes ports to leave free, shown as chips that can be removed', async () => {
    const user = userEvent.setup();
    stubFetch({ 'GET /v1/products': { body: productsResponse() } });
    renderWithClient(<SwitchFinder plan={[]} products={[]} derived={[]} onAdd={() => {}} onClose={() => {}} />);
    const free = screen.getByRole('region', { name: 'Ports to leave free' });
    expect(free).toHaveTextContent("Leave ports free for devices that aren't in the plan yet");
    await user.selectOptions(screen.getByLabelText('At least'), '2.5 GbE');
    await user.selectOptions(screen.getByLabelText('PoE at least'), 'PoE++');
    await user.type(screen.getByLabelText('How many'), '24');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('list', { name: 'Current requirements' })).toHaveTextContent(
      '24+ 2.5 GbE+ ports with PoE++ out',
    );
    await user.click(screen.getByRole('button', { name: 'Remove: 24+ 2.5 GbE+ ports with PoE++ out' }));
    expect(screen.queryByRole('list', { name: 'Current requirements' })).not.toBeInTheDocument();
  });
});
