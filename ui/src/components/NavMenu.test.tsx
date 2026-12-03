import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NavMenu } from './NavMenu'

// jsdom applies no CSS, so the row of links is always there too; the open menu adds a second copy.
const setup = () => {
  render(
    <NavMenu>
      <a href="#find">Finder</a>
    </NavMenu>,
  )
  return { user: userEvent.setup(), button: screen.getByRole('button', { name: 'Menu' }) }
}

describe('NavMenu', () => {
  it('opens and closes from its button', async () => {
    const { user, button } = setup()
    expect(button).toHaveAttribute('aria-expanded', 'false')
    await user.click(button)
    expect(screen.getAllByRole('link', { name: 'Finder' })).toHaveLength(2)
    await user.click(button)
    expect(screen.getAllByRole('link', { name: 'Finder' })).toHaveLength(1)
  })

  it('closes on Escape, on a click elsewhere and on choosing a link', async () => {
    const { user, button } = setup()
    await user.click(button)
    await user.keyboard('{Escape}')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(button).toHaveFocus()

    await user.click(button)
    await user.click(document.body)
    expect(button).toHaveAttribute('aria-expanded', 'false')

    await user.click(button)
    await user.click(screen.getAllByRole('link', { name: 'Finder' })[1]!)
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })
})
