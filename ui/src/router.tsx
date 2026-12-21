import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';
import App, { validateCatalogSearch } from './App';
import { useSnapshotUpdates } from './api/queries';
import { PUBLIC } from './api/site';
import AboutPage from './components/AboutPage';
import ContactTab from './components/about/ContactTab';
import FaqTab from './components/about/FaqTab';
import PrivacyTab from './components/about/PrivacyTab';
import AlertsPage from './components/AlertsPage';
import EventsPage, { validateEventsSearch } from './components/EventsPage';
import ComparePage, { validateCompareSearch } from './components/ComparePage';
import FindPage, { validateFindSearch } from './components/FindPage';
import HomePage from './components/HomePage';
import { NavBar } from './components/NavBar';
import { NewBuildNotice } from './components/NewBuildNotice';
import PlanPage, { validatePlanSearch } from './components/PlanPage';
import ProductPage from './components/ProductPage';
import RecommendationsPage from './components/RecommendationsPage';
import StatusPage from './components/StatusPage';
import { usePlanWatchSync } from './hooks/usePlanWatchSync';
import { validateRecommendationsSearch } from './lib/recommendations';

/** Keeps plan watches in step with the plans here; the public site alone has alerts. */
function PlanWatchSync() {
  usePlanWatchSync();
  return null;
}

function Root() {
  useSnapshotUpdates();
  return (
    <>
      {PUBLIC && <PlanWatchSync />}
      <NavBar />
      <Outlet />
      <NewBuildNotice />
    </>
  );
}

const rootRoute = createRootRoute({ component: Root });

// The About page's tabs are pages of their own, so other pages can link to one.
const aboutRoute = createRoute({ getParentRoute: () => rootRoute, path: '/about', component: AboutPage });
const aboutTabs = aboutRoute.addChildren([
  createRoute({ getParentRoute: () => aboutRoute, path: '/', component: FaqTab }),
  createRoute({ getParentRoute: () => aboutRoute, path: '/privacy', component: PrivacyTab }),
  createRoute({ getParentRoute: () => aboutRoute, path: '/contact', component: ContactTab }),
]);

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/catalog',
    component: App,
    validateSearch: validateCatalogSearch,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/status', component: StatusPage }),
  aboutTabs,
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/events',
    component: EventsPage,
    validateSearch: validateEventsSearch,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/recommendations',
    component: RecommendationsPage,
    validateSearch: validateRecommendationsSearch,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/find',
    component: FindPage,
    validateSearch: validateFindSearch,
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/compare',
    component: ComparePage,
    validateSearch: validateCompareSearch,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/compare/$slug', component: ComparePage }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/plan',
    component: PlanPage,
    validateSearch: validatePlanSearch,
  }),
  createRoute({ getParentRoute: () => rootRoute, path: '/plan/$slug', component: PlanPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/p/$region/$slug', component: ProductPage }),
  // Where people look for a privacy policy.
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/privacy',
    beforeLoad: () => {
      throw redirect({ to: '/about/privacy', replace: true });
    },
  }),
  // Alerts are the public site's: the subscriber service is at its /api/, and the LAN server has none.
  ...(PUBLIC ? [createRoute({ getParentRoute: () => rootRoute, path: '/alerts', component: AlertsPage })] : []),
]);

/** The app's routes. Tests pass a memory history. */
export function createAppRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history, defaultPreload: 'intent' });
}
