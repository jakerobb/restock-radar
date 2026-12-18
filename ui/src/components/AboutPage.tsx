import { Outlet } from '@tanstack/react-router';
import { TabLinks } from './ui/Tabs';
import { Page } from './ui/Page';

/** The About page's tabs. Each is a page of its own, so another page can link straight to one. */
const TABS = [
  { to: '/about', label: 'FAQ' },
  { to: '/about/privacy', label: 'Privacy Policy' },
  { to: '/about/contact', label: 'Contact' },
] as const;

/** The About page: a row of tabs over the one being shown. */
export default function AboutPage() {
  return (
    <Page title="About" width="3xl">
      <TabLinks label="About" tabs={TABS} className="mt-4 md:mt-1" />
      <div className="mt-4 flex flex-col gap-4">
        <Outlet />
      </div>
    </Page>
  );
}
