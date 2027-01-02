import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithClient, stubFetch } from '../test/render';
import { ToolsTab } from './ToolsTab';

describe('ToolsTab', () => {
  it('backs up the database and says what was saved', async () => {
    const calls = stubFetch({
      'POST /v1/backups': {
        status: 201,
        body: { file: 'restock-radar-20270101-120000.db', bytes: 54046720, at: '2027-01-01T12:00:00Z' },
      },
    });
    renderWithClient(<ToolsTab />);
    expect(calls).toEqual([]); // nothing until it's asked for
    await userEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Saved restock-radar-20270101-120000.db (51.5 MB).');
    expect(calls.map((c) => c.key)).toEqual(['POST /v1/backups']);
  });

  it("shows why when the server won't", async () => {
    stubFetch({
      'POST /v1/backups': { status: 503, body: { error: "backups are off on this server (backup_dir isn't set)" } },
    });
    renderWithClient(<ToolsTab />);
    await userEvent.click(screen.getByRole('button', { name: 'Back up now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('backups are off on this server');
    expect(screen.getByRole('button', { name: 'Back up now' })).toBeEnabled();
  });
});
