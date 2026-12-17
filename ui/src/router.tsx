import { createRootRoute, createRoute, createRouter, Outlet, type RouterHistory } from '@tanstack/react-router'
import App from './App'
import { useSnapshotUpdates } from './api/queries'
import { PUBLIC } from './api/site'
import AboutPage from './components/AboutPage'
import AlertsPage from './components/AlertsPage'
import ComparePage, { validateCompareSearch } from './components/ComparePage'
import FindPage, { validateFindSearch } from './components/FindPage'
import { NavBar } from './components/NavBar'
import { NewBuildNotice } from './components/NewBuildNotice'
import PlanPage, { validatePlanSearch } from './components/PlanPage'
import PrivacyPage from './components/PrivacyPage'
import ProductPage from './components/ProductPage'
import RecommendationsPage from './components/RecommendationsPage'
import StatusPage from './components/StatusPage'
import { usePlanWatchSync } from './hooks/usePlanWatchSync'
import { validateRecommendationsSearch } from './lib/recommendations'

/** Keeps plan watches in step with the plans here; the public site alone has alerts. */
function PlanWatchSync() {
  usePlanWatchSync()
  return null
}

function Root() {
  useSnapshotUpdates()
  return (
    <>
      {PUBLIC && <PlanWatchSync />}
      <NavBar />
      <Outlet />
      <NewBuildNotice />
    </>
  )
}

const rootRoute = createRootRoute({ component: Root })

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: App }),
  createRoute({ getParentRoute: () => rootRoute, path: '/status', component: StatusPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/about', component: AboutPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/recommendations', component: RecommendationsPage, validateSearch: validateRecommendationsSearch }),
  createRoute({ getParentRoute: () => rootRoute, path: '/find', component: FindPage, validateSearch: validateFindSearch }),
  createRoute({ getParentRoute: () => rootRoute, path: '/compare', component: ComparePage, validateSearch: validateCompareSearch }),
  createRoute({ getParentRoute: () => rootRoute, path: '/compare/$slug', component: ComparePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/plan', component: PlanPage, validateSearch: validatePlanSearch }),
  createRoute({ getParentRoute: () => rootRoute, path: '/plan/$slug', component: PlanPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/p/$region/$slug', component: ProductPage }),
  // Alerts are the public site's: the subscriber service is at its /api/, and the LAN server has none.
  // The privacy page is about them, so it is the public site's too.
  ...(PUBLIC
    ? [
        createRoute({ getParentRoute: () => rootRoute, path: '/alerts', component: AlertsPage }),
        createRoute({ getParentRoute: () => rootRoute, path: '/privacy', component: PrivacyPage }),
      ]
    : []),
])

/** The app's routes. Tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history, defaultPreload: 'intent' })
}
