import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach } from 'vitest';
import { resetRegionChoice } from '../hooks/useRegion';
import { resetCompareStore } from '../lib/compareStore';
import { resetPlanStore } from '../lib/planStore';
import { resetSubscriberId } from '../lib/subscriber';

// The first render in a test file loads the route's modules cold, which on a busy CI runner can take longer than
// testing-library's default one second for a findBy* to wait. Three keeps it under vitest's five-second test limit.
configure({ asyncUtilTimeout: 3000 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPlanStore();
  resetCompareStore();
  resetRegionChoice();
  resetSubscriberId();
});

// jsdom doesn't implement scrolling, which the router calls on navigation.
window.scrollTo = () => {};
