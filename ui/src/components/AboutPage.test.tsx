import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { openMe, renderRoute, stubFetch } from '../test/render'

afterEach(() => vi.unstubAllGlobals())

describe('AboutPage', () => {
  it('renders at /about', async () => {
    stubFetch({ 'GET /v1/me': { body: openMe() } })
    renderRoute('/about')
    expect(await screen.findByRole('heading', { name: 'About' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Restock Radar/ })).toHaveAttribute('href', '/')
    expect(screen.getByRole('link', { name: 'several recommended setups' })).toHaveAttribute('href', '/recommendations')
  })

  it('links to the privacy page, which points to the public site for alerts', async () => {
    stubFetch({ 'GET /v1/me': { body: openMe() } })
    const user = userEvent.setup()
    renderRoute('/about')
    await user.click(await screen.findByRole('link', { name: 'You can find it here: the privacy policy' }))
    expect(await screen.findByRole('heading', { name: 'Privacy' })).toBeInTheDocument()
    for (const a of screen.getAllByRole('link', { name: 'Alerts page' })) {
      expect(a).toHaveAttribute('href', 'https://restock-radar.dev/alerts')
    }
  })
})
