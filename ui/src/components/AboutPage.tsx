import {Link} from '@tanstack/react-router'
import {PageTitle} from './PageTitle'
import {Card} from './ui/Card'

const link = 'text-accent underline-offset-2 hover:underline'

/** Static page about the project. Each section is a Card with an h2; add or remove sections freely. */
export default function AboutPage() {
  return (
      <main className="max-w-3xl px-4 pt-6 pb-12 md:pt-3">
        <PageTitle>About</PageTitle>

        <div className="mt-4 flex flex-col gap-4 md:mt-1">
          <Card aria-label="What is Restock Radar?">
            <h2 className="font-semibold">What is Restock Radar?</h2>
            <p className="mt-2">
              Restock Radar is a passion project by <a className={link} href="https://jakerobb.dev">Jake Robb</a>. It
              does cost me a bit of money to operate, and I would appreciate anyone who wants to contribute. I do not
              currently have a way to accept money, but I will explore options at some point in the future.
            </p>
            <p className="mt-2">
              Initially, it was intended to be a stock tracker for the Ubiquiti UniFi online store, which was
              (and is, as of this writing) notorious for being out of stock for highly in-demand items &mdash; in
              part due to scalpers and other resellers, who snap up new products and resell them on Amazon and
              elsewhere for huge markups. Ubiquiti&apos;s own system for notifying customers about restocked
              products was terrible (it&apos;s improved significantly in the past year, but still leaves a
              fair amount to be desired).
            </p>
            <p className="mt-2">
              So, Restock Radar was born, and initially I tracked the status and price of just a small handful
              of items. The UniFi Travel Router in the US store was first. I gradually added a handful more.
              As I continued to improve the app, it became apparent that I could track <em>everything</em> in
              the US store for not much more effort; later I added seven other regional stores.
            </p>
            <p className="mt-2">
              Meanwhile, I continued to add features and tweak the user experience. Product comparisons, tech
              specs, new product detection, and the thing I&apos;m perhaps most proud of &mdash; the build
              planner. Put together the collection of products you have and are considering, and Restock Radar
              will highlight any issues with your plan. Do you have enough ports? Enough PoE budget? Did you
              remember to include a power adapter with your Flex 2.5G PoE? Do you have the right controllers?
              And most importantly of all, is everything you need in stock today in your regional store? Once
              everything checks out, it takes just a few clicks to add it all to your cart automatically.
            </p>
          </Card>

          <Card aria-label="Is it open source?">
            <h2 className="font-semibold">Is it open source?</h2>
            <p className="mt-2">
              It sure is! Check it out here: <a className={link} href="https://github.com/jakerobb/restock-radar">
              https://github.com/jakerobb/restock-radar</a>
            </p>
          </Card>

          <Card aria-label="Does Ubiquiti know or care?">
            <h2 className="font-semibold">Does Ubiquiti know or care?</h2>
            <p className="mt-2">
              Frankly, I haven&apos;t asked. I hope they don&apos;t mind! I&apos;ve done my best to build this
              in a way that burdens their web servers as little as possible. My hope is that this improves the
              experience of anyone who&apos;s trying to put together a system, and that Ubiquiti sees it as a
              net benefit to their customers. My primary goal is to help.
            </p>
            <p className="mt-2">
              To Ubiquiti: if anyone is reading this and takes issue with what I&apos;m doing, please feel
              free to reach out. I&apos;m <a className={link} href="https://www.reddit.com/user/itsjakerobb/">
              u/itsjakerobb on Reddit</a>; DMs are open. I&apos;m also{' '}
              <a className={link} href="https://community.ui.com/user/jakerobb2/4a08cd51-978d-4228-aa48-2d73343f05fa">
                jakerobb2 on the UI Community Forums
              </a>. Or, if you love what I&apos;m doing and want to talk about integrating it into your own
              offerings. Whatever &mdash; I&apos;m happy to discuss.
            </p>
            <h2 className="mt-4 font-semibold">Is this why the site doesn&apos;t have any product images?</h2>
            <p className="mt-2">
              Yep, exactly! I don&apos;t want to step on any copyright land mines. If you want photos, click on the
              Store link and check them out there.
            </p>
          </Card>

          <Card aria-label="Is it vibe-coded?">
            <h2 className="font-semibold">Is it vibe-coded?</h2>
            <p className="mt-2">
              It depends on how you mean. I am a software engineer; I&apos;ve been building software for forty
              years. I&apos;ve done it the hard way, and I&apos;ve done it the easy way. In 2026,
              it&apos;s <em>much</em> faster for me to let an LLM write code and tests while I act as reviewer
              and product manager. I know what I want and how it should be done; I describe that to the model,
              review the output, and provide feedback if I have any. Repeat until it satisfies my desires and
              meets my expectations. My expectations often involve the code itself and not just the user-facing
              product; I&apos;m still very much a software engineer!
            </p>
            <p className="mt-2">
              It&apos;s a very different approach to building software than what I&apos;m used to, but
              frankly, it is amazing. I can build incredible tools like this with <em>far</em> less effort
              than I could have before. If not for LLMs, I wouldn&apos;t have the time to do this.
            </p>
            <h3 className="mt-4 font-semibold">But AI is terrible!</h3>
            <p className="mt-2">
              It is; no question! The energy use, the water use, the effect on RAM and storage pricing. The
              shady land deals. The impact on jobs in tons of industries.
            </p>
            <p className="mt-2">
              Unfortunately, it is also our reality for the time being. I&apos;m doing my part to address that
              by voting, speaking out, and being active in my community. At the same time, it&apos;s taking
              over my industry. If I don&apos;t run with it, I will fall far behind my peers in productivity
              and face the loss of my livelihood. I wouldn&apos;t wish that on anyone, and if it happened to
              me, I would be hard-pressed to support my family, let alone continue to advocate for change. I
              can&apos;t say I&apos;m at peace with it, but I am doing my best and for me that&apos;s enough.
            </p>
            <p className="mt-2">
              Meanwhile, it also gives me the bandwidth to create cool apps like this one. I hope you love it.
            </p>
          </Card>

          <Card aria-label="What products do you recommend?">
            <h2 className="font-semibold">What products do you recommend?</h2>
            <p className="mt-2">
              I&apos;ve put together{' '}
              <Link to="/recommendations" className="underline underline-offset-2">
                several recommended setups
              </Link>{' '}
              for users getting started with Ubiquiti products.
            </p>
          </Card>

          <Card aria-label="Do we really need to be so strict about PoE?">
            <h2 className="font-semibold">Do we really need to be so strict about PoE?</h2>
            <p className="mt-2">
              The plan checker computes PoE usage based on combined maximum draw of the connected devices, and complains
              if you exceed its budget by even half a watt. In most cases, most devices rarely if ever actually draw
              their maximum, so this seems like overkill &mdash; right? Well, kinda.
            </p>
            <p className="mt-2">
              Some PoE devices draw their maximum power right at startup time. Cameras with condensation mitigation
              heaters that run for six hours after every power-up. Embedded Linux operating systems running through
              everything they need to do at startup; powering on all subsystems. When you first power on a switch, power
              to every downstream PoE device is going to come on at about the same time.
            </p>
            <p className="mt-2">
              Spikes aren&apos;t just a first-boot thing, either. If you have PoE cameras with infrared
              illuminators, those are probably all going to turn on at the same time. PTZ cameras with overlapping
              coverage might all track a subject at the same time.
            </p>
            <p className="mt-2">
              Cables incur voltage drop. Since power scales with voltage, this means that the switch has to
              provide more power than the device actually consumes. We don&apos;t account for this anywhere (even in
              Restock Radar&apos;s calculator), so leaving some wiggle room is a good idea.
            </p>
            <p className="mt-2">
              If you&apos;ve underprovisioned, you&apos;re likely to experience brownouts at some point; this will cause
              some or maybe all of your devices to shut down and start over. In the worst case, this puts you in a
              situation where none of your devices can start up unless you unplug some subset of devices and then
              babysit them as they come online, reconnecting more devices as you make progress.
            </p>
            <p className="mt-2">
              Given that, the most responsible thing is to be strict. I would hate for the plan builder to tell you
              everything is fine on your build and for you to then experience issues on something it checked
              specifically.
            </p>
          </Card>

          <Card aria-label="Do you have a privacy policy?">
            <h2 className="font-semibold">Do you have a privacy policy?</h2>
            <p className="mt-2">
              Of course. <Link to="/privacy" className={link} aria-label="You can find it here: the privacy policy">You
              can find it here.</Link> Spoiler alert: I&apos;m working hard to avoid collecting your data wherever
              possible.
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
        </div>
      </main>
  )
}
