/**
 * A page's heading. Where the navigation bar lists the pages it already says which one this is, so the heading is
 * only for screen readers there; it shows where the pages are tucked into the ☰ menu.
 */
export function PageTitle({ children }: { children: string }) {
  return <h1 className="text-2xl font-bold md:sr-only">{children}</h1>;
}
