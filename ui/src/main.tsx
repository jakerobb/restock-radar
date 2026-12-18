import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PUBLIC } from './api/site';
import { syncThisDevice } from './lib/alertsDevice';
import { registerServiceWorker } from './lib/push';
import { createAppRouter } from './router';
import './index.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });
const router = createAppRouter();

// The public site is installable and shows push alerts: its service worker, and this device's place among its
// subscriber ID's devices, checked once a load.
if (PUBLIC) {
  void registerServiceWorker().then(() => syncThisDevice().catch(() => {}));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
