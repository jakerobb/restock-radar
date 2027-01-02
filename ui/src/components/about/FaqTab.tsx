import { Link } from '@tanstack/react-router';
import { Card } from '../ui/Card';

const link = 'text-accent underline-offset-2 hover:underline';

/** The About page's FAQ tab. Each section is a Card with a title; add or remove sections freely. */
export default function FaqTab() {
  return (
    <>
      <Card title="What is Restock Radar?">
        <p>
          Restock Radar is a passion project by{' '}
          <a className={link} href="https://jakerobb.dev">
            Jake Robb
          </a>
          . It does cost me a bit of money to operate, and I would appreciate anyone who wants to contribute. I do not
          currently have a way to accept money, but I will explore options at some point in the future.
        </p>
        <p>
          Initially, it was intended to be a stock tracker for the Ubiquiti UniFi online store, which was (and is, as of
          this writing) notorious for being out of stock for highly in-demand items &mdash; in part due to scalpers and
          other resellers, who snap up new products and resell them on Amazon and elsewhere for huge markups.
          Ubiquiti&apos;s own system for notifying customers about restocked products was terrible (it&apos;s improved
          significantly in the past year, but still leaves a fair amount to be desired).
        </p>
        <p>
          So, Restock Radar was born, and initially I tracked the status and price of just a small handful of items. The
          UniFi Travel Router in the US store was first. I gradually added a handful more. As I continued to improve the
          app, it became apparent that I could track <em>everything</em> in the US store for not much more effort; later
          I added seven other regional stores.
        </p>
        <p>
          Meanwhile, I continued to add features and tweak the user experience. Product comparisons, tech specs, new
          product detection, and the thing I&apos;m perhaps most proud of &mdash; the build planner. Put together the
          collection of products you have and are considering, and Restock Radar will highlight any issues with your
          plan. Do you have enough ports? Enough PoE budget? Did you remember to include a power adapter with your Flex
          2.5G PoE? Do you have the right controllers? And most importantly of all, is everything you need in stock
          today in your regional store? Once everything checks out, it takes just a few clicks to add it all to your
          cart automatically.
        </p>
      </Card>

      <Card title="Why isn't Restock Radar available in my region?">
        <p>
          Restock Radar covers every regional store that Ubiquiti has open. If you don&apos;t see your country, it may
          be part of a larger region, like Europe. Otherwise, Ubiquiti doesn&apos;t have a store there yet, so
          there&apos;s no stock or pricing for me to track.
        </p>
        <p>
          The Philippines seems like it will be next. Ubiquiti has set up a web address for a store there, but for now
          it just sends you to the US store. I check for new stores every day, and I&apos;ll add that one once it opens.
        </p>
      </Card>

      <Card title="Is it open source?">
        <p>
          It sure is! Check it out here:{' '}
          <a className={link} href="https://github.com/jakerobb/restock-radar">
            https://github.com/jakerobb/restock-radar
          </a>
        </p>
      </Card>

      <Card title="Does Ubiquiti know or care?">
        <p>
          Frankly, I haven&apos;t asked. I hope they don&apos;t mind! I&apos;ve done my best to build this in a way that
          burdens their web servers as little as possible. My hope is that this improves the experience of anyone
          who&apos;s trying to put together a system, and that Ubiquiti sees it as a net benefit to their customers. My
          primary goal is to help.
        </p>
        <p>
          To Ubiquiti: if anyone is reading this and takes issue with what I&apos;m doing, please feel free to{' '}
          <Link to="/about/contact" className={link}>
            reach out
          </Link>
          . Or, if you love what I&apos;m doing and want to talk about integrating it into your own offerings. Whatever
          &mdash; I&apos;m happy to discuss.
        </p>
        <h2 className="mt-4 font-semibold">Is this why the site doesn&apos;t have any product images?</h2>
        <p>
          Yep, exactly! I don&apos;t want to step on any copyright land mines. If you want photos, click on the Store
          link and check them out there.
        </p>
      </Card>

      <Card title="Is it vibe-coded?">
        <p>
          It depends on how you mean. I am a software engineer; I&apos;ve been building software for forty years.
          I&apos;ve done it the hard way, and I&apos;ve done it the easy way. In 2026, it&apos;s <em>much</em> faster
          for me to let an LLM write code and tests while I act as reviewer and product manager. I know what I want and
          how it should be done; I describe that to the model, review the output, and provide feedback if I have any.
          Repeat until it satisfies my desires and meets my expectations. My expectations often involve the code itself
          and not just the user-facing product; I&apos;m still very much a software engineer!
        </p>
        <p>
          It&apos;s a very different approach to building software than what I&apos;m used to, but frankly, it is
          amazing. I can build incredible tools like this with <em>far</em> less effort than I could have before. If not
          for LLMs, I wouldn&apos;t have the time to do this.
        </p>
        <h3 className="mt-4 font-semibold">But AI is terrible!</h3>
        <p>
          It is; no question! The energy use, the water use, the effect on RAM and storage pricing. The shady land
          deals. The impact on jobs in tons of industries.
        </p>
        <p>
          Unfortunately, it is also our reality for the time being. I&apos;m doing my part to address that by voting,
          speaking out, and being active in my community. At the same time, it&apos;s taking over my industry. If I
          don&apos;t run with it, I will fall far behind my peers in productivity and face the loss of my livelihood. I
          wouldn&apos;t wish that on anyone, and if it happened to me, I would be hard-pressed to support my family, let
          alone continue to advocate for change. I can&apos;t say I&apos;m at peace with it, but I am doing my best and
          for me that&apos;s enough.
        </p>
        <p>Meanwhile, it also gives me the bandwidth to create cool apps like this one. I hope you love it.</p>
      </Card>

      <Card title="What products do you recommend?">
        <p>
          I&apos;ve put together{' '}
          <Link to="/recommendations" className="underline underline-offset-2">
            several recommended setups
          </Link>{' '}
          for users getting started with Ubiquiti products.
        </p>
      </Card>

      <Card title="Do we really need to be so strict about PoE?">
        <p>
          The plan checker computes PoE usage based on combined maximum draw of the connected devices, and complains if
          you exceed its budget by even half a watt. In most cases, most devices rarely if ever actually draw their
          maximum, so this seems like overkill &mdash; right? Well, kinda.
        </p>
        <p>
          Some PoE devices draw their maximum power right at startup time. Cameras with condensation mitigation heaters
          that run for six hours after every power-up. Embedded Linux operating systems running through everything they
          need to do at startup; powering on all subsystems. When you first power on a switch, power to every downstream
          PoE device is going to come on at about the same time.
        </p>
        <p>
          Spikes aren&apos;t just a first-boot thing, either. If you have PoE cameras with infrared illuminators, those
          are probably all going to turn on at the same time. PTZ cameras with overlapping coverage might all track a
          subject at the same time.
        </p>
        <p>
          Cables incur voltage drop. Since power scales with voltage, this means that the switch has to provide more
          power than the device actually consumes. We don&apos;t account for this anywhere (even in Restock Radar&apos;s
          calculator), so leaving some wiggle room is a good idea.
        </p>
        <p>
          If you&apos;ve underprovisioned, you&apos;re likely to experience brownouts at some point; this will cause
          some or maybe all of your devices to shut down and start over. In the worst case, this puts you in a situation
          where none of your devices can start up unless you unplug some subset of devices and then babysit them as they
          come online, reconnecting more devices as you make progress.
        </p>
        <p>
          Given that, the most responsible thing is to be strict. I would hate for the plan builder to tell you
          everything is fine on your build and for you to then experience issues on something it checked specifically.
        </p>
      </Card>

      <Card title="Do you collect my data?">
        <p>
          As little as I possibly can. The{' '}
          <Link to="/about/privacy" className={link}>
            privacy policy
          </Link>{' '}
          spells out exactly what&apos;s stored and who sees it.
        </p>
      </Card>
    </>
  );
}
