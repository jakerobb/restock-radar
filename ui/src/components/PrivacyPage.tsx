import { Link } from '@tanstack/react-router'
import { Card } from './ui/Card'

const link = 'text-accent underline-offset-2 hover:underline'

/**
 * What the public site keeps about a visitor, chiefly for alerts. It isn't in the navigation bar, so its heading is
 * shown rather than left to PageTitle. Keep it in step with docs/accounts.md and the Worker's schema.
 */
export default function PrivacyPage() {
  return (
    <main className="max-w-3xl px-4 pt-6 pb-12 md:pt-3">
      <h1 className="text-2xl font-bold">Privacy</h1>

      <div className="mt-4 flex flex-col gap-4">
        <Card aria-label="The short version">
          <h2 className="font-semibold">The short version</h2>
          <p className="mt-2">
            There are no accounts. I never ask for your name, email address or a password, and there are no ads, analytics
            or tracking cookies. Browsing products and building plans needs nothing from you. Alerts need only an
            anonymous ID that your browser makes up, and you can delete everything stored for it at any time.
          </p>
        </Card>

        <Card aria-label="What stays in your browser">
          <h2 className="font-semibold">What stays in your browser</h2>
          <p className="mt-2">
            Your plans, your compare list, the store region you picked, and your sort and chart settings are kept in this
            browser's storage and don't leave it, except for a plan you choose to watch (below). Your alerts ID is kept
            there too, and is sent only to the alerts service, to show and change your alerts.
          </p>
        </Card>

        <Card aria-label="What alerts store">
          <h2 className="font-semibold">What alerts store</h2>
          <p className="mt-2">
            When you turn on your first alert, your browser makes a random ID. The alerts service stores, for that ID:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-6">
            <li>a hash of the ID, not the ID itself, and a random key of its own that alerts are sent by;</li>
            <li>
              the devices your alerts go to: for each, the push address and encryption keys your browser made for it, and
              when it was added;
            </li>
            <li>your alerts: each product, variant and store, what to alert on, any price limit, and whether it's paused;</li>
            <li>for each plan you watch, its name and what is still to buy in it;</li>
            <li>when the ID was made and last used.</li>
          </ul>
          <p className="mt-2">Nothing else. Not your IP address, your plans, or anything that says who you are.</p>
        </Card>

        <Card aria-label="Who else sees what">
          <h2 className="font-semibold">Who else sees what</h2>
          <ul className="mt-2 list-disc space-y-1 pl-6">
            <li>
              <strong className="font-medium">Cloudflare</strong> hosts the site and the alerts service, so it handles
              every request, as any host would. When you make an ID, its Turnstile check makes sure you're not a bot, and
              the service keeps a keyed hash of your IP address for about two hours, to limit how many IDs one address can
              make.
            </li>
            <li>
              <strong className="font-medium">My own server</strong> keeps a copy of your devices, alerts and watched plans
              so it can send the alerts. It never sees your ID.
            </li>
            <li>
              <strong className="font-medium">Your browser's push service</strong> (Apple, Google, Mozilla or Microsoft,
              depending on your browser) delivers each alert. Alerts are encrypted, so it can see that one was sent to your
              device and when, but not what it says.
            </li>
          </ul>
        </Card>

        <Card aria-label="Your recovery link">
          <h2 className="font-semibold">Your recovery link</h2>
          <p className="mt-2">
            The recovery link holds your ID, and whoever has it can see and change your alerts. Keep it to yourself. If you
            shared it by mistake, make a new one on the{' '}
            <Link to="/alerts" className={link}>
              Alerts page
            </Link>
            : the old one stops working at once.
          </p>
        </Card>

        <Card aria-label="Deleting it all">
          <h2 className="font-semibold">Deleting it all</h2>
          <p className="mt-2">
            On the{' '}
            <Link to="/alerts" className={link}>
              Alerts page
            </Link>
            , Delete everything removes your ID, devices, alerts and watched plans from the alerts service at once, and from
            my server within a minute. The database's backups can hold them for up to 30 days after that. Clearing this
            browser's data only forgets the ID here; what the service holds stays until you delete it or it expires.
          </p>
          <p className="mt-2">
            An ID that no device receives alerts on any more and that hasn't been used for 90 days is deleted on its own.
          </p>
        </Card>

        <Card aria-label="Questions">
          <h2 className="font-semibold">Questions</h2>
          <p className="mt-2">
            Ask{' '}
            <a href="https://github.com/jakerobb/restock-radar/issues" className={link}>
              on GitHub
            </a>
            . The code is all{' '}
            <a href="https://github.com/jakerobb/restock-radar" className={link}>
              open source
            </a>
            , so you can check any of this.
          </p>
        </Card>
      </div>
    </main>
  )
}
