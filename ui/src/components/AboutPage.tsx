import { Link, Outlet } from '@tanstack/react-router'
import { PageTitle } from './PageTitle'

/** The About page's tabs. Each is a page of its own, so another page can link straight to one. */
const TABS = [
  { to: '/about', label: 'FAQ' },
  { to: '/about/privacy', label: 'Privacy Policy' },
  { to: '/about/contact', label: 'Contact' },
] as const

// Drawn like the Status page's tabs.
const tab = 'shrink-0 whitespace-nowrap border-b-2 px-3 py-2'

/** The About page: a row of tabs over the one being shown. The tabs are links, not ARIA tabs, since each has its own address. */
export default function AboutPage() {
  return (
    <main className="max-w-3xl px-4 pt-6 pb-12 md:pt-3">
      <PageTitle>About</PageTitle>
      <nav aria-label="About" className="mt-4 flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-line)] md:mt-1">
        {TABS.map((t) => (
          <Link
            key={t.to}
            to={t.to}
            activeOptions={{ exact: true }}
            activeProps={{ className: `${tab} border-current font-semibold` }}
            inactiveProps={{ className: `${tab} border-transparent text-muted` }}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      <div className="mt-4 flex flex-col gap-4">
        <Outlet />
      </div>
    </main>
  )
}
