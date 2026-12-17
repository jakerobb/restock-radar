import { Card } from '../ui/Card'

const link = 'text-accent underline-offset-2 hover:underline'

/** The About page's Contact tab: where to find the owner, and where feedback goes. */
export default function ContactTab() {
  return (
    <>
      <Card aria-label="Where can I reach you?">
        <h2 className="font-semibold">Where can I reach you?</h2>
        <p className="mt-2">
          I&apos;m{' '}
          <a className={link} href="https://www.reddit.com/user/itsjakerobb/">
            u/itsjakerobb on Reddit
          </a>
          ; DMs are open.
        </p>
        <p className="mt-2">
          I&apos;m also{' '}
          <a className={link} href="https://community.ui.com/user/jakerobb2/4a08cd51-978d-4228-aa48-2d73343f05fa">
            jakerobb2 on the UI Community Forums
          </a>
          .
        </p>
        <p className="mt-2">
          To learn more about me and my other projects, visit my personal website at{' '}
          <a className={link} href="https://jakerobb.dev">jakerobb.dev</a>.
        </p>
      </Card>

      <Card aria-label="How can I send feedback?">
        <h2 className="font-semibold">How can I send feedback?</h2>
        <p className="mt-2">
          Ideas, bugs, complaints, and questions are all welcome. Submit them{' '}
          <a className={link} href="https://github.com/jakerobb/restock-radar/issues">on GitHub</a>. If you&apos;re
          up for it, fork the project and address it yourself in a pull request. I can&apos;t promise promptness,
          but I&apos;ll do my best to review and respond.
        </p>
      </Card>
    </>
  )
}
