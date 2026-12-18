import { Outlet } from '@tanstack/react-router';
import { PageTitle } from './PageTitle';
import { TabLinks } from './ui/Tabs';

/** The About page's tabs. Each is a page of its own, so another page can link straight to one. */
const TABS = [
  { to: '/about', label: 'FAQ' },
  { to: '/about/privacy', label: 'Privacy Policy' },
  { to: '/about/contact', label: 'Contact' },
] as const;

/** The About page: a row of tabs over the one being shown. */
export default function AboutPage() {
  return (
    <main className="max-w-3xl px-4 pt-6 pb-12 md:pt-3">
      <PageTitle>About</PageTitle>
      <TabLinks label="About" tabs={TABS} className="mt-4 md:mt-1" />
      <div className="mt-4 flex flex-col gap-4">
        <Outlet />
      </div>
    </main>
  );
}
