# Restock Radar: Design

Restock Radar watches products on the UniFi store and pushes a notification
when stock or price changes. The server is a small Go service for a homelab;
mobile apps with native push come later. A read-only copy of its data and web
UI is published as static files, served publicly at `restock-radar.dev` (see
[Public site](#public-site)), and public subscribers get their own alerts as
web push notifications (see [Push alerts](#push-alerts)).

This replaces the March 2026 design, which put ChangeDetection.io and a
headless browser in front of a webhook receiver.

## How it gets data

The store is a Next.js app. Alongside every page it serves the JSON the page
renders from, at `/_next/data/{buildId}/{region path}/...json`. We read that
directly instead of loading pages, so there is no browser and no HTML parsing.
Requests ask for gzip or deflate (`Accept-Encoding`), which shrinks the JSON about 9x.

- **buildId.** Changes whenever the store deploys. Scraped from the storefront
  HTML (`"buildId":"..."`) and cached. A 404 with a body other than
  `{"notFound":true}` means the buildId is stale: refetch it and retry once.
- **Product endpoint.** `/_next/data/{buildId}/us/en/products/{slug}.json`.
  `pageProps.currentProductId` picks the product out of `collection.products`.
  Each variant carries `status` (`Available`, `SoldOut`, `ComingSoon`,
  `PreOrderRegister`, ...), `displayPrice`, `displayRegularPrice` (set when
  discounted), `restockEtaAt`, `soldOutAt` (when it last sold out, to the
  millisecond; null while in stock, and on some variants that sold out long
  ago), and its pre-order terms (see Pre-orders). Prices are in minor units.
  A product's tags can say when a variant is expected
  (`available:<region>:<sku>:<date|week|month|quarter>:<date>`), which the
  store's page shows while the date is still to come ("Available Dec 21",
  "Available Q1 2027"), and the UI beside the variant's status.
- **Category endpoint.** `/_next/data/{buildId}/us/en/category/{id}.json`, where
  `id` is a leaf category (the one in `pageProps.category.currentCategory.id` of
  a product page; parent categories redirect home). `pageProps.subCategories[]`
  lists the whole family of sibling categories, each with `products[]` carrying
  the same variant fields as the product endpoint. It is unpaginated, so one
  request (~0.4-0.7 MB uncompressed) covers every product in the family.
- **Collection endpoint.** `/_next/data/{buildId}/us/en/collections/{slug}.json`
  is a collection's page: the page of its first product, whose
  `collection.products` lists every product in it with the same fields as a
  category page. Most collections are filed in a category
  (`pageProps.category.currentCategory`, or a redirect to a page under one), whose
  page already lists them. Some aren't: apparel is in no category, and its
  products' own pages redirect to `/collections/apparel/products/{slug}`. A
  collection filed in no category is read as a category of its own, under the id
  `collection:{slug}` (in `products.category`, `categories` and everywhere else a
  category id goes); one filed in a category counts as having no page of its own.
  Its product type is what a rule in `internal/category` names
  (`collection:apparel` is Apparel), and any category outranks it.
- **Redirects.** Old slugs answer HTTP 200 with `pageProps.__N_REDIRECT`
  rather than a 3xx. We follow it, if it targets a product page, up to three hops.
- **Unknown slug.** 404 with `{"notFound":true}`.

This is an undocumented API. It can change or be blocked without notice, so
the design assumes failure is normal and loud (see Failure handling).

## Behaviour

- Every `poll_interval` (default 20m, +/- jitter) the poller refreshes the
  watch list, sequentially, with a short randomized delay between requests.
  Items whose category is known are grouped, and one category request covers
  every item in the group (and in sibling categories already covered). Items
  with no known category, or that their category page doesn't list, get a
  product request of their own. Products found only through category pages
  (`discovered`) are never requested individually.
- **Discovery.** Every product on a category page that we haven't seen is added
  to the watch list (`source = discovered`) and baselined. If the category was
  already ingested (the `categories` table), the product is new to the store and
  a `new` event is queued, so it is announced like any other change; otherwise
  it is adopted silently, so the first look at a category doesn't announce the
  catalog. Discovered products don't count toward `max_items`.
- **Category discovery.** Once a day (hourly after a failure) each region's
  home page is read for category links, and the `_app-*.js` bundle it loads for
  the category enum. Neither is an official list: an empty one raises an alert.
  The home page's collection links are read too, with every collection any region
  has recorded, since a home page doesn't link all its region sells (Taiwan's sells
  apparel without a link). Pages are read for ids we have never read or hold no
  product of; a page covers its whole family. The first pass that reads
  everything sets the region's baselines, one for categories
  (`category_baselines`) and one for collections (`collection_baselines`):
  collections were first read long after every region's categories had a
  baseline, and the first look at them should be silent too. After it,
  categories new to the region are announced (a family with none seen before as
  a new category, else each as a new subcategory, and a collection as a new
  collection), as are their products. Announcements wait in `categories.notice`
  until sent.
- **Hidden products.** Some products a region sells are on none of its category
  pages, because the region has no page for their category at all (the UAE sells
  the UNAS Pro without a network storage page). Only the product's own page says
  it exists, so each cycle asks for up to five pages worth trying
  (`searchHidden`): those a region's home page links to (read along with its
  categories), and those of products any other region has. One the region sells,
  in stock or not, is tracked (`source = hidden`) and, as no category page covers
  it, requested individually at its region's rate.

  The store also takes products off a region's pages on purpose, with a tag
  (`exclude-from-store-grid:za`), and those are left alone, in stock or not. In
  January 2027 40 of the 596 products we knew had such a tag, 25 of them for the
  US, Canada, the EU and the UK alike: nearly all old models, some with stock left
  over. Being in stock doesn't tell them apart (8 of 24 looked at in Canada were),
  and nor does a link from the home page (South Africa's linked to the first Dream
  Machine). The cost is a few current products kept off one or two regions' pages.
  Tags are the same in every region, so a product tagged for a region isn't even
  asked for there, unless the home page links to it. A hidden product tagged after
  we began tracking it stays tracked.

  Whatever had nothing to track is asked for again after a week
  (`hidden_checks`). A page that fails is left for a day (`fetch_skips`), and a
  block ends the cycle. At 13 regions the first look takes about three days. It is
  silent, region by region: once everything worth trying in one has been tried
  (`hidden_baselines`), finds are announced as new, except a product an earlier
  look found and left alone. A region isn't searched before its categories and
  collections have a baseline. If a category page comes to list a hidden product,
  it becomes `discovered`. At 30 hidden products the search stops, with an alert,
  since each costs requests of its own. A product that is hidden everywhere and
  that no home page links to isn't found.
- **Regions.** Category ids are the same in every region, but each sells a
  different range (Japan has a handful of products in a category the US has 37 in).
  Each cycle, every region gets a group for every category any region's products
  are in, and a region with no page for one (the store redirects it home, which
  the client reports as not found) is left alone for a day. Products found this
  way are discovered like any other: silent the first time a region's category
  is read, announced after that. A region's `poll_every` rolls it: with
  `poll_interval` p and `poll_every` e, each cycle reads the `ceil(n*p/e)`
  groups (and category-less products) whose last read is oldest, never-read
  first. A page's whole family counts as read, so a family is read once however
  many of its categories are due. The read times are in memory only.
- **Store regions.** Once a day (hourly after a failure) the poller reads the
  list of regional stores in the `_app-*.js` bundle, and asks each one's address,
  without a language (`ph.store.ui.com/ph`), where it leads. An open store sends
  you to its own pages; one that is listed but not open sends you to the US
  store. One ntfy message says what changed: a region listed or dropped, opened
  or closed. The `storefronts` table keeps what was last seen. It is updated only
  once the message is sent, so a failed one is tried again, and the first look
  is silent. A store that answers with an error is left as it was. An empty list
  raises an alert, since it means the bundle changed shape.
- **Hot pages.** Restocks cluster right after sell-outs: in the 30 days to
  December 3, 2026, 46% of US restocks came within half an hour of the product
  selling out, and 77% within a day. Some last only minutes, less than the time between cycles. So
  between cycles, once a minute, the poller reads the category pages of
  products likely to restock soon: those out of stock that sold out within the
  last 24 hours, or whose published restock or pre-order launch date has come
  (within the last 7 days, so a date the store never cleared doesn't keep a
  product hot for ever).
  Only the 10 pages with the most such products are read (ties go to the most
  recent sell-out), in any region, and none the cycle or an earlier page in
  the same pass read within the last minute. Each read is conditional
  (`If-None-Match` with the ETag the page last came with), and the store answers
  an unchanged page with an empty 304, so a quiet minute costs it next to
  nothing. A changed page is recorded like any other read, and its events are
  sent at once, and the next cycle leaves the page out if it starts within the
  minute. An unchanged one isn't counted as a read, so the cycle still reads
  it, which is what records its products as checked. Coming Soon products aren't hot: other regions list
  dozens for months, and they would crowd out the pages that matter. Hot reads
  are skipped while backing off, and a blocked one stops them until the next
  cycle (see Failure handling).
- **Pinned pages.** The rules above only see demand coming from a product's
  own history. A launch can make one sell out at once every time it comes back
  (the SuperLink Gateway, after Protect 7.4 and the Alarm Keypad came out in
  December 2026) while it has neither sold out within a day nor reached its
  restock date. So an admin can pin a region's category page from the status
  page (`pinned_categories`). Every hot pass reads the pinned pages first,
  in the order they were pinned, then the automatic ones: pins don't take the
  automatic pages' places, and a page both pinned and hot is read once. At most
  10 can be pinned, which bounds what pinning adds to the load on the store; each
  read is conditional like the rest, so a quiet page costs it next to nothing.
  A page covers its whole family, so pinning one category reads its siblings too.
- **Sell-out times.** A sell-out is seen only at the read after it, up to a
  cycle late, but the store's `soldOutAt` says when it was. A variant found sold
  out that the last read saw in stock is recorded as selling out at that time
  (to the second), provided it falls between the two reads; otherwise (a page
  cached from before the last read, a store clock ahead of ours) at the read.
  The variant's `last_changed`, the "Was in stock for..." of the sell-out
  notification, and restock lengths follow it. Restocks have no such time:
  the store clears `soldOutAt` when a variant comes back and gives nothing in
  its place, so a restock is still recorded at the read that saw it.
- **Restock dates.** A change in a variant's `restockEtaAt` (set, moved or
  cleared) is recorded as a `restock_eta` event with the dates before and after,
  so how the store's promises moved can be looked back on: in December 2026 the
  SuperLink Gateway's went from Dec 9 to Dec 17, came back early on Dec 11
  anyway, then moved to Dec 22 and Dec 23. These events are history only: never
  sent to ntfy, left out of the stock and price history, and not counted as
  the variant's last change. A push subscription can ask for a date set or
  moved (see Push alerts); one cleared alerts nobody. The first sight of a variant is its baseline,
  as for stock and price, and a restock usually clears the date in the same read.
- **Pre-orders.** The store first took pre-orders in December 2026, for the
  UniFi Remote KVM: status `PreOrderRegister`. A pre-order is a place in line
  with no payment; when the buyer's unit is ready the store emails them, and
  they have `preOrderPurchaseWindowHours` (36) to buy it. A variant also
  carries `preOrderLaunchDate`, `preOrderCustomerCap` (the most one customer
  may pre-order, 2) and `isPreOrderQueueFull`, all kept on the variant. The
  line filling up or making room again, with the status unchanged, is a
  `preorder_queue` event, notified and pushed like a sell-out or a restock; a
  status event records whether the line was full before and after it. A new
  launch date is a `preorder_launch` event, history only like a restock date.
  The store's code names more statuses than we have seen (`PreOrderUnlock`,
  `Backorder`, `Unavailable`). Those the app has no meaning for are shown as
  the store words them, and the first sight of each sends one ntfy warning,
  so it can be given one (`unknown_statuses` keeps which have been warned of).
- **Distributors only.** `RegionNotAvailable` is the first status that warning
  turned up: a product the region's store lists but doesn't sell, whose page
  has a "Find a Distributor" button to Ubiquiti's stock locator in place of
  Add to Cart. In December 2026 it was on five Singapore products and one in
  the UK, none of which had had another status. The UI calls it "Distributors
  only", in the neutral tone (blank in the history chart), and a product all
  of whose variants have it is a stock state of its own rather than sold out.
  Alerts treat it like any status that isn't `Available`.
- **Missed restocks.** A restock can come and go between two reads: in
  December 2026 the SuperLink Gateway came back with a batch of US restocks and
  sold out about two minutes later, before the next read. The store's
  `soldOutAt` gives it away. A variant that was sold out when last read, is sold
  out now, and has a `soldOutAt` more than a minute after the last time we
  recorded it selling out (or first saw it) came back and sold out again in
  between. Both events are recorded, marked `inferred`: the sell-out at the
  store's time, the restock a minute before it (or at the last read that saw it
  sold out, if that was later). They are history only: never sent as
  notifications or push alerts, since the restock was over before we knew of
  it. They count as restocks ("Back in stock 3 times..."), but not towards how
  long restocks last, since their length is a guess. A sell-out we saw is
  recorded at the store's time (see Sell-out times), or at the read when that
  time can't be used, which comes after it but for a difference between the
  store's clock and ours; the minute of slack absorbs that.
  One missed restock is all a read can show, however many there were, and one
  that sold out before we recorded the previous sell-out can't be told apart from it.
- **Variant names.** A variant's title is built from the product's `options`
  and the variant's `optionValueIds` ("White / 0.2 m / 10-Pack"), because the
  store's own variant `title` exists only on the product endpoint and the
  category endpoint would blank it. An option with a single value ("Color:
  White" on a cabinet sold only in white) is left out, as it tells variants
  nothing apart. Where the ids resolve to nothing, the store's title is used.
  When products merge into one card, each variant is named for its product's
  short title less the group's shared prefix; where that leaves two variants
  with the same name (the 12U cabinets all share "12U Rack Cabinet"), the full
  titles ("450 mm, Glass Door") name them instead, and a SKU in parentheses
  covers what is still the same.
- **Product details.** Only the product endpoint carries `category.breadcrumbs`,
  whose titles ("UniFi Patch Cables") are the store's own grouping of products
  within a collection; we store the one containing each product as its group,
  and `shortTitle` as its short title. Products found only on category pages
  have neither, so after the regular requests each cycle fetches up to 5
  products (listed ones first, then oldest) that have never come from the
  product endpoint, then those that last did over a week ago. A failure skips
  that product for a day (`fetch_skips`). The UI merges products only when they share a
  collection and a group.
- **Technical specifications.** The product endpoint also carries the product's
  full specification (`technicalSpecification`: sections of entries, each a
  text value, a yes/no flag, or a group heading with entries under it). It is
  the same data as the tech specs site, with the same feature ids and values,
  so we read it here and not from there. Category pages carry only a six-entry
  grid summary, which is never taken for the specification. Entries the store
  lists for the category but leaves blank (a flag of `Empty`) are dropped, with
  any group left with nothing under it; malformed entries are dropped and
  logged, not treated as a failed fetch, since stock and price matter more.
  The values are display text ("5.8 dBi", "16 (8 PoE+; 8 PoE++)\n(1G/100M/10M)"),
  stored as they come so that anything derived from them (ports, radios,
  numeric metrics for searching and sorting) can be rebuilt from the stored copy
  without fetching again. A response without a specification leaves the stored
  one alone; one with an empty specification clears it.
- **Tech specs links.** Each product card links to its page on
  `techspecs.ui.com/unifi/<category>/<slug>`. The slug is the store's. The
  category is the store's category id mapped by prefix to one of the site's
  seven top-level categories; the site doesn't check that it's the product's
  own, only that it exists, and redirects unknown slugs to its home page. So a
  `HEAD` request that isn't redirected is how we know a page exists. Each cycle
  checks up to 5 watched products with a known category that have never been
  checked, then those last checked more than a week ago, stalest first, and
  stores the URL (or none) with the check time. The link is shown only when a
  check found a page. A failed check skips that product for a day
  (`fetch_skips`), and a 429/403/503 ends the cycle's checks.
- Each observation is applied to SQLite in one transaction. A variant seen
  for the first time sets a baseline silently. After that, a change in
  `status` yields a `status` event, and a change in price, regular price, or
  surcharges yields a `price` event. Surcharges (memory, tariffs, ...) are the
  store's add-ons to the base price: events record the price including them and
  the surcharge types before and after, and notifications say which moved and
  whether a type was added or removed. The store gives only the total, so a
  surcharge's own amount isn't known when a product has several types. Values
  not yet known (rows from before surcharges were tracked) never count as a change.
- **Event context.** A restock, a sell-out or a price change gets a sentence
  or two saying whether it's notable, worked out from the history recorded
  before it and stored with the event (`events.context`), so a retried
  notification says the same thing. Notifications add it to the body, before the
  price for a change of stock; it doesn't change their priority. What is said of stock (`StockSummary`) is
  said as of a moment: for an event, the event's. A sell-out says how long the
  restock lasted ("Sold out after about 6 minutes", or "Back in stock and sold
  out again between checks" for an inferred one). Both say how often the
  variant came back lately ("Back in stock 3 times in the last 24 hours", "4
  times in the last 30 days"). If it hadn't, a restock says how long it was in
  stock before it sold out, if that was in the last 30 days ("It had been in
  stock for 45 days before that", or "at least" that long for one in stock
  since it was first seen): a short gap in a long supply isn't a rare restock. Going on sale from coming soon or
  pre-order is a launch (`Restock.Launch`): it isn't counted as coming back,
  and the UI says "Launched" of it, but how long it lasted counts below. A restock, or a variant still in
  stock, also says how soon it's likely to sell out, from its last 10 restocks
  that ended in the last 90 days, given at least 3, or else the region's in
  the last 30 days, called "storewide" as each region has its own store (left
  out after saying how long it had been in stock, which tells more). Restock lengths split in two (a small batch is gone in
  minutes, a real shipment lasts hours or days), so a median lands between
  them and describes neither. When at least a third sold out within 30
  minutes, it says how many ("7 of its last 10 restocks sold out within 30
  minutes", "Its last 3 restocks all sold out within 30 minutes", "Storewide,
  40% of restocks in the last 30 days sold out within 30 minutes");
  otherwise it gives the median ("It usually stays in stock for about 5
  hours", "Restocks storewide usually last about 2 hours"). In the 30
  days to December 3, 2026, 18% of restocks were gone within 30 minutes and
  42% within 2 hours. A price change compares the base price, without surcharges,
  because totals were only recorded from November 2026 and a surcharge would
  read as a new high: how far below the regular price a sale is, how long a sale
  that ended lasted, and, for a variant tracked at least 30 days, whether the
  price is the lowest since tracking began (or matches it), the lowest in 90
  days, or the highest yet. A change to the surcharges or the regular price
  alone gets none. At startup, events recorded before the column existed (NULL)
  are filled in the same way, from the history before each.
- **Stock summary.** A variant's row says the same of its stock, but as of
  when it is read, so "in the last 24 hours" always ends now and a restock
  that sold out since doesn't read as news. A stored context can't do that,
  nor can a server-side one on the published site, which is only as new as
  the last publish. So the API sends each variant's restocks of the last 90
  days (`restocks`) and each region's of the last 30 days
  (`region_restocks`), and the UI works the sentence out in the browser
  (`ui/src/lib/stockSummary.ts`), again as time passes. The Go and TypeScript
  copies run the same cases (`src/internal/store/testdata/stock_summary.json`),
  so a change to one that isn't made to the other fails a test. A row's
  `last_change_context` is now only a price change's.
- Events are the system's source of truth. Alerting is a separate step: the
  push sender matches each event after the last one it matched
  (`push_state.event_id`) against subscribers' choices ("only a price drop of
  10% or more") ([Push alerts](#push-alerts)). The owner is a subscriber like
  any other. Until December 2026 every event also went to the owner's ntfy
  topic, marked `notified_at` once sent; that column now only marks the
  events nobody is told of.
- The ntfy topic is the owner's: it says when something is wrong or new to
  the app (a failing item, a status it doesn't know, push alerts failing or
  quiet, a new store category), not when stock or prices change.

## Identity and regions

- Items are identified by **product slug** and, once seen, by the store's
  product and variant UUIDs. The database keys on `(region, uuid)`, so a slug
  rename doesn't create a new product.
- A product can have several variants (colors, regional SKUs). State and
  events are per variant.
- **Region is part of every key and every API call.** Thirteen storefronts
  answer with product data and are built in (`us`, `ca`, `eu`, `uk`, `jp`, `br`,
  `tw`, `sg`, `in`, `me`, which is the United Arab Emirates, `za`, `cn`, `mx`;
  each on its own host, and each read in English, as in `jp/en`,
  even where the store defaults to another language: the English pages have
  the same products, stock and local prices, and the spec parsers read English).
  The store lists one more, `ph`, that isn't built in because it isn't open: in
  January 2027 its address redirected to the US store from everywhere tried,
  the Philippines included, as the address of a region that doesn't exist does.
  (`in`, `me`, `za`, `cn` and `mx` only redirected too in November 2026; by
  January 2027 they answered, from the US.) The server watches for it opening
  (see Store regions, under [Behaviour](#behaviour)). Regions are config
  (`id`, `base_url`, `path`), stock does not sync across them (the same product
  can be in stock in one and coming soon in another), and an empty `?region=`
  means all.
- **Money.** Amounts are minor units, except that the store sends yen in whole
  yen; `minorUnits` (Go) and `minorPerUnit` (UI) know that.

## Components

```
src/cmd                 entry point: config, DB, poller goroutine, HTTP server
src/internal/config     YAML config + ${ENV} interpolation + validation
src/internal/unistore   store client: buildId, product fetch, redirects
src/internal/store      SQLite: products, variants, events; migrations
src/internal/poller     poll loop, change recording, delivery, failure alerts
src/internal/notify     Notifier interface, message rendering, ntfy sender
src/internal/push       alerts for public subscribers: sync with the subscriber service, matching, web push
src/internal/metrics    Prometheus counters and rendering
src/internal/dbcopy     database backups, scheduled and on demand (VACUUM INTO)
src/internal/publish    public snapshot: the read API as static files, uploaded to a bucket
src/internal/specs      derives ports, radios, PoE budgets and numbers from a specification; applies overrides
src/internal/api        JSON API (state, history, add product, specs, overrides)
src/internal/webui      embedded static web UI
ui/                     React + TypeScript source of the web UI
worker/                 subscriber service for public alerts (Cloudflare Worker + D1)
```

### Storage

SQLite via `modernc.org/sqlite` (pure Go, so the image is `FROM scratch` with
CGO off). WAL mode lets the API read while the poller writes, and writes are
serialized with `BEGIN IMMEDIATE`. Tables: `products`, `variants` (latest
state), `events` (history, with `notified_at`). Schema is versioned with
`PRAGMA user_version`. Needs a single replica and a persistent volume.

`variant_numbers` gives every variant a permanent small integer (`num`, served on each variant by `/v1/products`). It is `AUTOINCREMENT`, so a number is never reused, and it identifies the region, product and variant at once. Shared build-plan links are made of these numbers, after the plan's name (UTF-8, at most 50 characters, behind a number 2^31 plus its length in bytes). The bytes are deflated (fflate, sync, so the link is ready as the page renders) when that makes them shorter, behind a leading 0 byte, which a plan's own bytes never start with since their first number is at least 1; small plans go as they are. Inflating is into a fixed buffer, so a crafted link can't make the page allocate more than an uncompressed slug of the longest length read would.

Some switches state several PoE budgets, one for each way they can be powered (`poe_budget`: "PoE+ input" 16 W, "210W AC adapter input" 196 W). The plan asks which, where a PoE or adapter input is on offer and no adapter is in the box (`lib/powering.ts`; the Ultra 60W and 210W, which are separate products and not variants, have theirs in the box and need no choice). The choice is the scenario's name by a 16-bit code (a hash, so a share link needn't carry the derived data), kept by line key in the plan's `powering` (in `restock-radar.plans`) and in the slug as an entry numbered 2^29 plus the variant's, with the code where a quantity would be. An adapter the store sells separately (`ADAPTER_PRODUCTS`, the 210 W one) is added to the plan when it is chosen, and a `power-adapter` check warns when the plan has fewer than one for each switch that runs on it; adapters sold only with a model (the 60 W ones) aren't offered. The finders take a switch nobody has chosen the power of to run on its best input. All of a product's PoE inputs are one option, "PoE", since the class is where the switch is plugged in and not something to choose: its budget is that of the best input the port it is placed on can supply (a switch taking PoE+ and PoE++ has the PoE++ budget on a PoE++ port, the PoE+ one on a PoE+ port), the allocator giving it the best port left and settling the budget with the load. Products of one collection that come with an adapter in the box (the Ultra 60W and 210W) are options too, by changing the product (`withSiblings`). A switch set to PoE is a PoE-powered device like an access point: it needs a port of that class and draws what it uses itself (`power_draw_excl_poe_w`) plus the load of the devices placed on it, which the allocator settles in a few rounds because it depends on where the switch goes; it can't be placed on its own ports, nor two switches on each other's. A switch on an adapter, or unchosen, needs nothing upstream.

A variant the store stops listing for a product (it renames one, which gives it a new id, so the old row would otherwise sit there with a stale price) is marked `delisted_at` when the product is next observed, since every observation carries all of a product's variants. It is kept, for its history and so that an old plan link naming its number still resolves, but `/v1/products` leaves it out of `variants` and gives its number and SKU under `retired`; it isn't counted in the status figures. If the store lists it again the mark is cleared. The time it was missing, from when it was last seen until it came back, is kept in `variant_gaps`, and `/v1/history` shows it as a point with no status and no price, so the chart leaves it blank (white, "Not listed or not tracked" in its key) rather than holding the old state across it. A variant that never comes back needs no gap: its timeline already ends at its last check. Past relists weren't recorded, so they still read as unbroken.

Category pages also give each product its `linkedProducts`: other products the store sells with it on its page, as a choice (a Cloud Gateway's 1 TB and 2 TB SSDs, a UPS's PDU Pro; the store's `?linked-variant=` link preselects one). The store's data lists more of them than its page offers (the UPS 2U Pro and the Cloud Gateway Max list the same PDU and SSDs), the choice being a table in the storefront's own code, so `offeredLinks` repeats that table and only those pairs are kept (the UPS 2U gets the PDU Pro, a Cloud Gateway Fiber or Max NS the 1 and 2 TB SSDs); a pair the store adds later needs adding there. They are products with a variant of their own, not variants of the product, and have no page of their own that we can read, so each is recorded as a product from what the category page says (named by its SKU, with price and stock, and events for changes) but isn't made an item: it isn't read for specifications or announced as new. `linked_products` records which go with which, in the store's order, and `/v1/products` serves it as `linked` (slugs). One that a category lists in its own right, or that is already watched, is observed as any other product. The product's own page words the choices in its collection's `sections` ("No Storage", "1 TB", "2 TB"): a section whose tag is the end of a linked product's slug (`ssd-1tb`, `uacc-ssd-1tb`) names that product's choice, and the most specific section made only of the product's own tags names having none (`linked_base_label`, `linked_products.label`). These are read when the product's page is, kept when a category page (which doesn't have them) observes the product again, and served as `linked[].label` and `linked_none`. The plan offers the choice on the product's row, under those names where known; picking one adds that product to the plan beside it. (The store ships the SSD with its tray as a bundle; the tray isn't modelled.)

`product_specs` holds each product's specification, one row per entry in the
store's order: its section (id, label, and type, `Standard` or the grid's
`Overview`), the feature's id and label, its parent group's feature id, the kind
(`text`, `flag` with value `true`/`false`, or `group`), the value, and the
store's footnote. A feature id is unique within a section but repeats across
them (the grid summary echoes features shown elsewhere), so rows are keyed by
position. `products.specs_hash` identifies the stored rows, so an unchanged
specification isn't rewritten, and `products.specs_fetched_at` is when the
product endpoint last supplied the product; it decides when the product is
next fetched.

### Derived specifications and overrides

The stored specification is display text ("16 (8 PoE+; 8 PoE++)\n(1G/100M/10M)"),
so searching and sorting by it needs numbers. `internal/specs` derives them, as
pure functions of a product's specification, and the store keeps the result in
tables that can be queried:

| Table | One row per | Answers |
|-------|-------------|---------|
| `product_ports` | group of identical ports (split by PoE class) | "a 10GbE PoE+++ port": media, count, speeds, PoE class, direction (`out`/`in`), watts per port, combo, role |
| `product_poe_budget` | PoE budget figure | the device's budgets; `selected` marks the one used for sorting |
| `product_radios` | radio band | "a 6 GHz radio"; antenna gain, TX power, streams, max rate; `tech` separates WiFi from 60 GHz, Bluetooth and SuperLink |
| `product_metrics` | number | `poe_budget_w`, `power_draw_max_w`, `power_draw_excl_poe_w`, `switching_capacity_gbps`, `nonblocking_throughput_gbps`, `forwarding_rate_mpps`, `ids_ips_throughput_mbps`, `wifi_generation`, `nvr_cameras_hd`/`_2k`/`_4k` (how many cameras of each class an NVR manages; the first configuration when two are given), `fan` (1 with a fan, 0 when fanless, absent when nothing says), `app_network`/`app_protect`/`app_access`/`app_talk` (1 when the product runs that UniFi application: the flags under "UniFi Application Suite" of a gateway or console, or an NVR's "Management Application"; a camera, reader or phone naming the application that manages it doesn't count), `managed_devices` and `managed_access_hubs` (how many UniFi devices and access hubs a console manages, as published; `at_least` for "100+"), `camera_megapixels` (one sensor's resolution, from the pixel dimensions where given, else the headline), `camera_sensors` (how many, when more than one: "(4) 8MP", or a main and a package camera), `drive_workload_tb_year` (a hard drive's rated writes a year, from its "Workload Rating"), `nvr_drive_bays` (an NVR's bays, from the first line of its storage entries that counts them) and `nvr_storage_tb` (the storage of an NVR with no bays: a microSD card, the CloudKey+'s SSD), `shadow_mode` (1 for a VRRP gateway pair: a flag or a line saying Shadow Mode), `hot_swap_psu` (1 for a CRPS flag or a power or redundancy line saying the PSUs or power modules are hot-swappable; fans and the external RPS don't count) and `pppoe_acceleration` (1 where an entry whose label names PPPoE is a true flag or says hardware acceleration: the store doesn't publish it, so it exists only where the owner adds the fact as an override, for the Cloud Gateway Fiber, the Industrial and the Gateway Fiber); with the text each came from |
| `product_power` | way of being powered | "Power Method": `poe` (with the lowest class that powers it), `passive_poe`, `ac`, `dc`, `usb`, `battery`, `rps` (a redundant-supply input) or `other` (powered by an accessory or another device); one row per distinct kind, with the line it came from. No rows means the specification doesn't say |
| `product_derived` | product | rack mount and U height, size in mm, which facts were found, issues, what overrides changed |

Things worth knowing about how it reads the text, each found by testing against
the whole real catalog:

- Only the standard sections are read; the grid overview is a summary of them.
  Text is normalised first (non-breaking spaces and hyphens, a fullwidth `<`,
  `<a>` links), and the stored text is never altered.
- **PoE budget** is the figure after the colon on each line: `210W AC adapter
  input: 196W` is a 196W budget, and the largest number in the text is wrong for
  some products. A product that ships an external power supply gets the scenario
  for that supply (USW-Ultra-60W: 52W, USW-Ultra-210W: 202W); any other gets its
  best case, and every scenario is kept.
- **PoE direction.** A port listed `PoE+++` on a device whose `Max. PoE Output`
  is PoE++ is the one the device is powered through (the text sometimes says
  "input" and sometimes doesn't), so it is stored as an input and never matches a
  search for PoE+++ ports that supply power. Watts per port come from the
  device's own table, since PoE+ is 30W on some and 32W on others.
- **Radios** are the union of the bands named under antenna gain, TX power, MIMO
  and data rate, which don't all list every band. WiFi generation says nothing
  about 6 GHz: several WiFi 7 access points have no 6 GHz radio. A figure that
  spans several antennas keeps the largest, flagged `multi`; EIRP figures are not
  conducted power.
- **Size.** The store lists a device's three dimensions in no consistent order,
  so they are stored sorted (`min`, `mid`, `max`). Width, depth and height are
  set only where they can be told apart: a rack-mount device of known height,
  where the height is that of its units and the width is a 19-inch rack's. A
  size that is given for several parts or configurations is used only if one is
  the bare device ("Without mount") and otherwise left unread. A fit check for a
  smaller rack (10-inch) is a query against these numbers, not stored data.
- "No ports" or "no 6 GHz radio" is only a claim about a product whose ports or
  radios were found (`known_*` on `product_derived`); otherwise it is unknown.
- What it cannot read goes to `issues`, with the label and value, and the rest of
  the product is still derived. A panic in a parser is recovered and recorded the
  same way; it never stops a product being tracked.

A product is derived in the same transaction that stores a changed
specification, and again when its overrides change. `product_derived.version`
records which derivation made each row; starting up with a newer one derives the
stored specifications again, with no fetching.

**Overrides** are the user's corrections: a value replaced (an IDS/IPS throughput
the store rates at 5 Gbps but a teardown shows exceeding 8), an entry the store
doesn't publish added, or a published entry hidden. They live in `spec_overrides`,
apart from the published rows, so the store republishing a product doesn't lose
them. An override is found by its product slug and its target (section, group,
label), not by the store's ids, and is applied before anything is derived, so a
value is read by the same parsers whether it was published or typed. The
published value stays visible beside an overridden one in `/v1/products/.../specs`
(`published_value` on the entry; `overridden` on the derived facts). Each override
records the value the store published when it was made; if the store later
publishes something else, the override still applies and is reported `stale`, and
saving it again clears that. An override whose target has disappeared is
`orphan` and does nothing. Each carries a source URL and a reason.

### Watch list and web UI

The watch list is the `items` table, not the config. Each row has a `source`:
`config` rows are reconciled with the config's `items` at startup (added, or
removed if no longer listed) and `ui` rows are added through the web UI and
never touched by the reconcile; `discovered` rows come from category pages and
`hidden` ones from the search for products no category page lists, and both
are likewise left alone. Once a poll resolves an item, its row records
the product ID, which is how the UI tells "tracked, waiting for first check"
from "tracked and seen".

The UI is a React + TypeScript single-page app (Vite, Tailwind CSS v4, React
Query) in `ui/`. It is compiled to static files and embedded in the Go binary
with `go:embed`, so deployment is still one `FROM scratch` image: the Dockerfile
builds the UI in a Node stage and copies the result into the Go build. Next.js
was considered and passed over; the app has no server rendering or routing
needs, so Vite gives the same precompiled output with far less framework.

Adding a product goes through `Poller.Add`: parse the slug or URL against the
configured regions, fetch it from the store, refuse if its product ID is already
known, otherwise add the item under the store's canonical slug and record a
silent baseline. `POST /v1/items` requires a JSON content type, which a
cross-site form can't send, and refuses a foreign `Origin` or
`Sec-Fetch-Site: cross-site`. Who may change things is decided in
`internal/auth` (see Access control below).

### Alternatives

A product page lists what could be bought in its place (`ui/src/lib/alternatives.ts`): for a product in stock, what costs less; for one that isn't, whatever similar is in stock. It is worked out in the browser, from the same derived catalog the finder reads, which the page fetches only for a product it can compare.

- **Kinds.** Switches, gateways, access points, cameras and NVRs. The specs of the rest (cables, mounts, sensors) give nothing to compare, so their pages have no such card. An alternative is of the same kind and region; an access point also goes in the same place (ceiling, wall, outdoors) and a camera has the same shape, by the store's category.
- **Similar** means meeting requirements made from the product's own specs (`requirementsFor`), judged as the finder's are: at least three quarters of its numbers (ports, PoE budget, coverage, resolution, camera capacity), and all of what can't be traded: its fastest port's speed, its PoE class, every Wi-Fi band and the generation, the applications an NVR runs, and going in a rack. One whose specs leave any of these unsettled isn't offered.
- **A gateway** does several jobs, and nothing says which of them somebody is looking at it for. So an alternative has to do only one of them as well: inspect traffic (IDS/IPS) at three quarters of its speed, have its Wi-Fi, give nearly as much PoE of its class, or record nearly as many cameras. Those that do more of them come first. A UniFi Express 7 is listed for a Cloud Gateway Industrial because of its Wi-Fi.
- **Price.** Something in stock is only offered what costs less, and something sold out what costs up to twice as much. There is no lower limit, for the same reason: whether something far cheaper would do depends on why somebody is there.
- **Explained.** Each says where its main specs differ, "none" included, or what is the same when nothing does. For an access point that is the uplink, bands, streams, coverage, Wi-Fi generation and cooling. The rest is a link away: a comparison of the two, with every published entry and correction. For a camera, only the resolution and the number of sensors are derived, so most of what sets two apart is there.
- **Cooling** is the `fan` metric. The store publishes it for its largest switches only, so elsewhere it comes from an override: an entry labelled "Fan" in the Hardware section, yes or no. Nothing is shown of a product nobody has said it of.

### API

| Endpoint | Purpose |
|----------|---------|
| `GET /` | web UI (static files embedded in the binary) |
| `GET /v1/products` | products with variants grouped, last sync time, pending items. Each variant's `last_change` says what last changed, and `last_change_context` whether a price change was notable (see Event context); `restocks` and `region_restocks` are what the UI says of stock from (see Stock summary) |
| `POST /v1/items` | add a product: `{"item": slug-or-URL, "region": optional}` |
| `GET /v1/debug/poller` | the poller's own state, which the metrics don't hold: when the process started, cycles finished, whether one is running and since when, the last one's duration and whether the store blocked it, the backoff factor, how long the store asked us to wait (`last_retry_after_seconds`), when the next is due, the hot reads between cycles (`hot_passes`, `last_hot_pass`, and the pages the last one read, `hot_read`, and found changed, `hot_changed`), and `failing`: every item with a failed fetch since its last success, including before a restart (most failures first) with the consecutive count, whether the alert has gone out, the last error (cut to 500 bytes) and its `fetches_total` result. Needs no permission, like the other reads: it names products and store error text, not people |
| `GET /v1/status` | counts for the `/status` page: products, categories, specs and techspecs URL coverage, stock, activity, and `by_region`: each configured region's products, variants, in-stock count, ingested categories, newest and stalest check, how often it is read, and how many variants are overdue (unchecked for three read intervals). `watches` counts what public subscribers are alerted about (products, plans and new-product alerts, paused ones included): `total`, `new_24h` (made in the last 24 hours and still there) and `by_region`, whose `region` is null for watches on any region and plans with lines in several. It is left out of the public snapshot |
| `GET /health` | liveness; includes time of last completed poll |
| `GET /v1/history?days=` | the status and price timelines over the last `days` (default 30, max 365) of the listed variants that changed in that window, rebuilt from the window's `events` by undoing them from the current state. A variant that didn't change is left out, since all there is to draw is its current state, which `/v1/products` has with `first_seen` and `last_checked`; the UI draws it from there, from its last change on if that came after the history was read. That keeps the response to the few hundred variants that moved rather than every one (in December 2026, the 30-day window went from 1.66 MB, 184 KB gzipped, to 435 KB, 41 KB). There's no region filter: the UI reads one response for all regions, which suits the fixed files of the [static publish](docs/static-publish.md); a price change carries `price_reason` (sale started or ended, surcharge added or removed) where one applies. The window (`since`, `until`) ends at the latest variant check, not the time of the request, so the response, and its ETag, stay the same until the poller reads something; the UI keeps the window's length and ends it at its own clock, so the chart still moves with time |
| `GET /v1/variants?region=` | latest state of every variant |
| `GET /v1/events?region=&since=&limit=` | changes with `id > since`, oldest first, each with its `context` where it has one, and `inferred: true` on a restock and sell-out no read saw (see Missed restocks); a `restock_eta` event carries `old_restock_eta` and `new_restock_eta` (see Restock dates); a `status` or `preorder_queue` event carries `old_queue_full` and `new_queue_full`, and a `preorder_launch` event `old_launch_date` and `new_launch_date` (see Pre-orders). Ids are in the order events were recorded, so an inferred pair comes after events with later timestamps |
| `GET /v1/products/{region}/{slug}/specs` | a product's effective specification (origin of each entry, published value beside an overridden one), its overrides with their status, and what is derived from it |
| `POST /v1/products/{region}/{slug}/refresh` | fetch one tracked product from the store now, instead of waiting for the next read, and record what it finds as a poll would: price and stock, group, specification (re-derived if it changed). Returns `{region, slug, title, variants, spec_entries, specs_changed, events}`. `404` for a product we don't track, `400` if the store no longer has it or has given the slug to another product, `502` if the store can't be reached. Notifications for any change it finds go out with the next poll. |
| `GET /v1/derived?region=` | what is derived for every product: ports, PoE budgets, radios, numbers, rack, size |
| `GET /v1/unifi-devices` | Ubiquiti's public list of devices (`static.ui.com/fingerprint/ui/public.json`) cut down to `{sku, name, type, shortnames, sysids}` for each, for the plan's UniFi import to tell what the model codes in a console's file are. Fetched on first use and then daily; the last good copy is served when a fetch fails, and 502 when there never was one. Needs no permission and holds nothing about anyone |
| `GET /v1/me` | who the service takes the caller to be and what they may do: `{mode, authenticated, open, user, name, email, roles, permissions}`; never cached |
| `GET /v1/overrides/history?region=&slug=&limit=` | the append-only record of changes to overrides, newest first: who, when, and the override before and after. Needs `overrides:write` |
| `GET /v1/overrides?region=&slug=` | overrides, each with its status (`overrides`, `hides`, `adds`, `orphan`), `stale`, and the value published now |
| `PUT /v1/overrides` | create or replace an override: `{"slug", "region" (optional), "action": "set"\|"hide", "section", "group" (optional), "label", "kind" (optional), "value", "note", "source_url", "reason"}` |
| `DELETE /v1/overrides/{id}` | remove an override |
| `GET /v1/specs/gaps` | the tracked products with no tech specs stored (`fetched_at` is null when the product page hasn't been read yet, so they may just not be collected) and the list of products marked as having none to expect, by slug without its region suffix (`created_by` only for those with `overrides:write`) |
| `PUT /v1/specs/not-expected` | `{"slug", "reason" (optional)}`: say no tech specs are expected for a product (a cable, a bracket), so a plan holding it isn't called unsure for lack of them. Keyed by the slug with its region suffix dropped, so it covers the product in every region. Needs `overrides:write` and takes the same cross-site checks and rate limit as overrides |
| `DELETE /v1/specs/not-expected/{slug}` | take a product off that list. Needs `overrides:write` |
| `PUT /v1/categories/{region}/{id}/pin` | pin a category page hot (see Hot pages): `204`, `404` for a category never read in that region, `409` when 10 are pinned already. Needs `categories:pin` (admins), and takes the same cross-site checks and rate limit as overrides. `/v1/status` marks each category `pinned` |
| `DELETE /v1/categories/{region}/{id}/pin` | unpin one: `204`, or `404` if it wasn't pinned. Needs `categories:pin` |
| `POST /v1/backups` | back up the database now (see Backups): `201` with `{file, bytes, at}`, `409` while another backup is being written, `503` when backups are off. Needs `backups:write` (admins). No body, so like a refresh its only cross-site guard is the `Origin`/`Sec-Fetch-Site` check; limited to 3 an hour, since each one can push the oldest backup out |

`POST /v1/products/{region}/{slug}/refresh` has no body, so its only cross-site guard is the `Origin`/`Sec-Fetch-Site` check; it is limited to 10 a minute, since each one is a request to the live store. A refresh doesn't count toward the consecutive-failure alert: the caller sees the error.

`PUT` and `DELETE /v1/overrides` take the same cross-site checks as `POST
/v1/items` (a JSON content type for `PUT`, no foreign `Origin` or `Sec-Fetch-Site:
cross-site`), refuse unknown fields, require an `http(s)` source URL, bound the
length of every field, and are limited to 30 changes a minute. A target that
isn't a published entry of the product, or a hide of something that isn't there,
is refused with a message rather than stored.

`since` lets a client page forward by remembering the last event ID it saw.
Reading needs no permission. The routes that change something are wrapped by
`require(permission, handler)`; see Access control.

### Query subcommand

`restock-radar query "SQL"` (`cmd/query.go`, `internal/dbquery`) runs before any of the service's start-up (no
logging setup, no migration, no config sync, no poller), so running it in the pod never touches state. It opens the
database with `mode=ro` and `query_only`, so every write is refused, and takes no write lock; under WAL it reads
alongside the running service. It exists because the image is `FROM scratch`: `kubectl exec` can run the binary
where there is no shell, `sqlite3` or `tar`. A database that doesn't exist is an error, not created. Output is TSV
(`NULL` written out, tabs and newlines escaped so a row is one line) or, with `--json`, an array of objects, capped
at `--limit` rows (default 1000).

### Access control

Who is asking, and what they may do, is separate from what each route does.
`auth.Authenticator` turns a request into a `Principal` (user, roles); roles
hold `Permission`s (`overrides:write`, `watchlist:write`, `products:refresh`, `categories:pin`, `backups:write`);
`Server.require(perm, handler)` wraps every route that changes something (and
the override history, which names people), answering 401 to somebody not
signed in and 403 to somebody who is but may not. The handler reads the
principal from the request context, never from headers. Anything that
authenticates differently (accounts of the service's own, say) is another
`Authenticator`; nothing else changes.

Two modes. `open` treats everyone as an administrator, for a deployment only its
owner reaches; `public: true` is a config error there. `proxy` believes
identity headers (Authelia's by default) only when the request's own connection
(`RemoteAddr`, never `X-Forwarded-For`) comes from a `trusted_proxies` network,
and maps proxy groups to roles. Header values with control characters or odd
lengths are refused rather than recorded. If the config can't be made sense of
at run time, `auth.New` returns an authenticator that treats everybody as
nobody: it fails closed, not open.

Overrides record `created_by` and `updated_by`, and every create, update and
delete appends a row to `spec_override_history` (before and after as JSON; no
foreign key, so a deleted override is still on record). A save that changes
nothing adds no row. Anyone without `overrides:write` gets overrides without the
names.

### Metrics

`GET /metrics` renders counters kept by `internal/metrics` (updated by the
poller) plus a few gauges read from SQLite at scrape time. The one that matters
most is `restock_radar_last_success_timestamp_seconds`: it moves only on a
successful product fetch and starts at process start, so "no successful fetch
for an hour" covers a blocked store, an outage, and a hung poller alike
(`/health` can't, since it only says the process is up). `fetches_total` by
result tells those causes apart. With push alerts on, `push_deliveries_total` and
`push_syncs_total` by result, `push_dropped_total` by reason, `last_push_sync_timestamp_seconds`, and gauges of
devices, subscriptions, held price events and queued alerts cover the sender.

### Notification failures

New-category announcements to ntfy are delivered in order and retried: one is
cleared only after ntfy accepts it. A transient failure (network error, 5xx,
429, 408) stops the pass and retries on the next one. So does a 401 or 403: a
wrong or expired token, or a topic we may not publish to, is fixed in
configuration. A permanent rejection (any other 4xx) can never succeed, so the
announcement is counted as `dropped` and skipped. The owner's warnings are
sent once, and those that must not be lost (an unknown status, a failing item,
a change in the store's regions) are tried again at the next chance. Message
headers are built from store-supplied titles, so control characters are
stripped and the length capped before sending.

`pending_events` counts the events the push sender hasn't matched yet; it
matches every 5 seconds, so a count that stays up means it is stuck or off.

### Backups

`internal/dbcopy` copies the database with `VACUUM INTO` into `backup_dir`
every `backup_interval`, keeping the newest `backup_keep` copies. It exists
because products added in the UI have no other home: config items are in git,
but UI-added ones live only in the database. Backups are anchored on the
newest file's age, not process start, so crash-looping doesn't churn them.

`POST /v1/backups` takes one on demand, through the same `dbcopy.Copier` as the
schedule, which writes one at a time. It's an ordinary backup: it counts toward
`backup_keep`, and since the schedule is anchored on the newest file, it puts
the next one off by a full interval.

### Public site

The public site is static files in a Cloudflare R2 bucket, served on
`restock-radar.dev`, so visitors never reach the home LAN or the Go server and
the server stays the single poller however many people visit. The
[static publish](docs/static-publish.md) has the full design and
what the first publishes measured.

- **What is published.** `internal/publish` calls the API's own handlers as
  an anonymous principal (`api.Server.Anonymous()`) and writes their
  responses as JSON files: products, derived facts, spec gaps, status, the
  UniFi device list, the four history windows the UI offers, and each
  product's specification. Each document passes through a typed allowlist
  that copies only public fields, so override notes, sources, who made a
  change and override history never leave the LAN. A test fails when a
  handler returns a field the allowlist neither copies nor names private, and
  the publisher refuses to run if the anonymous handler grants any
  permission.
- **Atomic snapshots.** Files go under `snap/<id>/`, which never change once
  written; a snapshot's `index.json` says which snapshot holds each file, so
  one whose content hasn't changed is reused rather than uploaded again.
  `latest.json`, written last, names the newest index. Readers see one whole
  snapshot or the next, never a mix. The publisher's own record of each
  snapshot (`manifests/`) is written first, so a publish that fails part way
  is still pruned later; pruning keeps the newest `keep_snapshots` and
  deletes only objects that no kept manifest lists, without listing the
  bucket.
- **When.** After every poll cycle, a hot pass that read a changed page, a
  product added or refreshed, and an override or "no specs expected" change.
  A trigger waits 5 seconds for more, triggers during a publish make one more
  after it, and publishes start at most once a minute. A start publishes
  at once when the published snapshot is older than the poll interval or
  another build made it (its web UI, schema or allowlist isn't this one's),
  so a new UI goes out without waiting for a poll. Nothing is published
  until the poller knows when it last finished a cycle; it keeps that in
  the database, so after a restart it knows at once. A hot publish writes
  about ten objects in a few seconds; one to an empty bucket writes about
  3,500 and takes a few minutes.
- **The web UI** is published with each snapshot: the public build of the
  same UI (`npm run build:public`), which reads the snapshot instead of the
  API and is offered no permissions, so it shows nothing that changes
  anything. The server embeds it beside the LAN build but doesn't serve it.
- **Alerts in the web app.** Only the public build can subscribe: a "Get
  alerts" button on each product page, "Watch this plan" on the plan page, an
  Alerts page that lists and changes them, and the device's push subscription, all through the subscriber
  service below with the visitor's subscriber ID (in the browser's storage,
  carried to another device by a recovery link or its QR code). The build
  adds a web app manifest, icons and a service worker (`ui/pwa/`) at the
  site's root; the worker shows each push and opens its link when tapped. On
  iOS, push works only from the home screen, so Safari there explains how to
  add the site first.
- **Serving** is Cloudflare's, set up in the homelab repo's Terraform: a
  rewrite gives `index.html` for any page path, a Cache Rule caches what R2
  serves by each object's `Cache-Control` (30 seconds for `latest.json`, a
  year for everything under `snap/` and the UI's hashed assets), and a header
  rule adds the same security headers the server sets.
- **Off by default.** The `publish:` section turns it on; a section that is
  enabled but incomplete stops the service at start.
  `restock-radar snapshot` builds the same snapshot into a directory for a
  local preview, or publishes once to the configured bucket.

The subscriber service for public alerts shares the domain under `/api/`: a
Cloudflare Worker with D1 in [`worker/`](worker/README.md), which stores
anonymous subscriber IDs, their devices and subscriptions, for the home server
to pull (see [accounts](docs/accounts.md)). Nothing for delivery goes
through the snapshot.

### Push alerts

Public subscribers' alerts are sent from this server, as web push, by
`internal/push`; [notifications](docs/notifications.md) has the
reasons. It is off unless the `push:` section enables it.

- **The copy.** Every 15 seconds the server asks the subscriber service
  (`worker/`) for its changes since the last one it has
  (`GET /api/v1/sync/changes`), and applies them to its copy of devices and
  subscriptions (`push_targets`, `push_subscriptions`), with the sequence
  number to ask from next, in one transaction. A 410 means the service has
  forgotten deletions since then, so the whole feed is read again and the
  copy made exactly that; devices that stay keep their queued alerts.
  Each watch's `created_at` is copied too, only to count new ones on the
  status page; for those copied before the service sent it, the server reads
  the feed once more for the times alone.
  Subscribers are known by the service's own key for them, never their ID.
- **Matching.** Every 5 seconds, events after the last one matched are
  matched against the copy: subscriptions for the product (by its id, the
  same in every region), for the variant (by SKU) or for any region. What
  a subscriber wants to know is when they can get one, so a restock is
  anything that opens a variant to buying or to pre-ordering with room in
  the line, and a sell-out anything that closes it: pre-orders opening, or
  a full line making room, is a restock, and the line filling up a sell-out.
  A restock, sold out or other status change is queued at once, one alert per
  subscriber however many of their subscriptions match, and so is a restock
  or pre-order launch date the store sets or moves, for a subscription that
  asks for those ("U7 Pro: restock pushed back to Jan 9, 2027"). A date
  cleared isn't an alert: it goes when the variant comes back, which is. A price change is
  held for the subscriber (`push_held`), and when their oldest held one is
  10 minutes old, everything held goes as one alert ("Price dropped on 14 of
  your products"), or as itself if it is alone. The first start begins after
  the newest event there is, so turning it on sends no history. An alert's
  title labels the product with its region ("[US] ", "[EU] ") only when a
  subscription it is for covers more than one: any region, or a plan with
  lines in several. No region is special, the US included.
- **The outbox** (`push_outbox`) has one row per alert per device, with an
  expiry from the event: 5 minutes for a restock, since a late one is worse
  than none, and an hour for the rest (a grouped price alert, an hour from
  when it is made). An event already past that when it is matched, after the
  sender was off, say, is dropped for each subscriber who wanted it (see
  dropped alerts, below). A row also records the events it is about. A new alert replaces one still queued
  for the same device and topic (a variant and its sort of change, or the
  subscriber's grouped price alert); the same topic goes to the push
  service in the `Topic` header, which does the same for a device that is
  offline.
- **Sending.** Each push is encrypted for its device (RFC 8291, aes128gcm)
  and signed with the server's VAPID key (RFC 8292), eight at a time. The
  `TTL` header is what is left of the alert's life, and a restock is
  `Urgency: high`. The endpoint is checked against the browsers' push
  services before every send, as the subscriber service checks it on the way
  in, since the server POSTs to it from the home network; redirects aren't
  followed. A 404 or 410 means the device's subscription is gone: it is
  deleted with its alerts, and reported back. A network error, 408, 429 or
  5xx is retried after 30 seconds, doubling to 10 minutes and at least what
  `Retry-After` asks, until the alert would expire. Any other answer is
  given up on.
- **Dropped alerts.** An alert a subscriber wanted and won't get is a drop:
  too old to send when matched (counted once per subscriber, since it never
  reached the outbox), out of date in the outbox before it was sent, still
  failing when the next attempt would be past its expiry, or refused by the
  push service. A device that is gone isn't one. Each is logged as `push:
  dropped an alert` with the reason, subscriber, device, title, product,
  SKU, region, event ids and times, attempts and last error, and counted in
  `push_dropped_total`. The owner gets one ntfy message saying how many and
  why: it waits a minute for the rest of a burst (a restart's backlog), and
  another follows no sooner than 30 minutes later, so an outage costs the
  topic two messages an hour at most. Restocks among them make it high
  priority. The counts are kept in memory, so a restart
  before the message goes loses it; the log keeps each drop.
- **Reports.** After each sync the server posts the devices that are gone
  and when it last reached each subscriber (`POST /api/v1/sync/reports`),
  which keeps an ID in use from expiring. They are kept in `push_reports`
  until the service has them.
- **The owner's alerts.** With `push.owner_id` (the owner's own subscriber
  ID, from the web app's recovery link), every product on the watch list
  that the owner put there (config or web UI; not discovered) is kept
  subscribed under that ID, in its item's region, for every event (restocks,
  sell-outs, other changes of status, price drops of any size and price
  increases), so the owner sees all a subscriber can be sent. Every minute
  the watch list is compared with what was subscribed
  (`push_owner_subscriptions`); only a
  difference calls the service, through its routes for devices
  (`POST`/`DELETE /api/v1/subscriptions`). What the owner does in the web app
  wins: changed settings are kept, a subscription they remove isn't made
  again, and one they had made before the product was watched is adopted
  rather than replaced, and left when the product goes. The exception is a
  change to the settings the server subscribes with (`ownerSettings`, recorded
  with each subscription): it is applied once to those made before it that
  are still there. A refusal (the
  100-subscription limit, an ID that was deleted or replaced by a new
  recovery link) is logged and tried again 15 minutes later. This is the
  only subscriber ID the server holds, and the only way the owner gets
  product alerts: the ntfy topic no longer carries them.
- **Failing and quiet.** The owner's ntfy topic is warned when sending fails
  (`push/health.go`): a push the push service didn't take (to retry, or
  refused), or a step of delivery that failed (matching, releasing held
  price events, sending the outbox). The first failure is told at once,
  naming the push service and the error; then no sooner than 6 hours after
  the last warning, with the count since, so an outage costs four messages a
  day. Once alerts are delivered with no failure since a warning, the owner
  is told that too. Separately, when no alert has been delivered for 24 hours
  (`push_state.delivered_at`), the owner is told, with the events recorded
  meanwhile and the devices registered (no events either points at the
  poller), and again every 24 hours while it lasts; `quiet_warned_at` keeps a
  restart from repeating it early. Failures are counted in memory, so a
  restart forgets ones not yet told.
- **Dropped products.** A product page that answers with a 404, or that the
  store sends to a category, is the store saying it has no such product
  (`unistore.ErrNotFound`). The first time starts a clock on the product in
  that region (`products.missing_since`); once it has said so for three days
  (`dropAfter`), with no read finding the product in between, the product is
  marked dropped there (`dropped_at`). Any read that finds it clears both. A
  single read can't tell a dropped product from a passing fault, hence the
  wait. A discovered product that leaves its category page is read on its own
  only when its details are due, a week after the last, and about daily after
  that, so it is found dropped some days later; that is soon enough for a
  product that won't come back. Each subscription to a dropped product (in its
  region; for any region, only once every region it is tracked in has dropped
  it), paused ones included, is dealt with once: its subscriber gets one alert
  per product ("WIDGET is no longer sold", kind `dropped`, for a day), and the
  subscription is reported (`dead_subscriptions`) to the subscriber service,
  which deletes it, all recorded in `push_dropped_subscriptions` so a
  subscription is never told twice; the record goes when the deletion comes
  back through the feed. A report the service doesn't answer for (one from
  before this) is retried rather than taken as done. The owner's subscription
  to a dropped watched product goes the same way, and isn't made again.
- **Plan watches.** A subscriber's alerts for a whole plan come in the feed
  as kind `plan`: the device's own id for the plan (`key`), its name, the lines
  still to buy (product id, SKU, region, quantity) and three events, copied to
  `push_plans` and `push_plan_lines`. A line coming back, or any drop in its
  price, matches as a subscription to that variant would and joins the
  subscriber's one alert for the event, so a product subscription and a plan
  line never send two. After each batch of events, each plan with a line whose
  status changed is checked: it can be bought when every line's variant is
  still listed and open (in stock, or open for pre-order with room in the
  line). Going from not buyable to buyable queues one alert (kind `plan`,
  high urgency, five minutes like a restock, with the totals by currency and
  the plan's key so the web app opens it); going back says nothing, so the
  next time it becomes buyable alerts again. What a check finds is kept in
  `push_plans.buyable`. A watch that is new or changed is checked once with no
  alert (`buyable` is NULL until then), so it starts from how the plan stands
  and an edit never alerts. A paused watch is still checked, so resuming it
  doesn't alert on what happened meanwhile.
- **New-product alerts.** A subscriber's alerts for every product the radar
  finds new come in the feed as kind `new_products`, with a region or none
  for any, at most one per subscriber, copied to `push_new_products`. Each
  `new` event matches those for its region and those for any region. The
  store lists a product in each region as a new product of its own, so for
  any region it matches only the product's first appearance: no earlier `new`
  event for the product, and no other region tracking it from before the
  event (a region read silently first). The new products one batch of events
  finds for a subscriber go as one alert, at once: one product as itself
  (kind `new_product`, opening its page in the web app), several as "5 new
  products" listing the first four (kind `new_products`, opening the web
  app's product list), since a launch or a new category arrives as a burst.
  They aren't held like price alerts, being news worth having soon. They keep
  for six hours, longer than a change of stock, and are `Urgency: normal`.
- **The payload** is JSON for the web app's service worker (`push.Payload`):
  kind, title, body, the store's product page, a tag for replacing a shown
  notification, the product, SKU and region, and the subscriber's
  subscriptions it is for, so the alert can lead to changing them.

The private VAPID key and the service's `HOME_TOKEN` come from the
environment. The web app subscribes with the VAPID public key, which the
server logs at start and `restock-radar vapid-keys` prints with a new private
key; changing the key strands every device.

### Limits and hardening

The only endpoint that makes the server call out on demand is `POST /v1/items`,
so it is rate limited (10 per minute) and bounded by `max_items` and a 75s
timeout. The HTTP server sets read, write and idle timeouts and a header size
cap. Every response carries a strict Content-Security-Policy (same-origin
only, no inline script or style, no framing) plus `nosniff`, `no-referrer` and
`X-Frame-Options: DENY`. API and metrics responses are `no-store`, except
the shared read endpoints (products, specs, derived, overrides, spec gaps,
UniFi devices, history, variants, events, status), which carry a weak `ETag`
and `private, no-cache`: the browser keeps them but asks again each time, and
gets a 304 when nothing changed, so the UI's 30-second refetch rarely moves
the body. `/v1/me`, `/metrics` and `/v1/debug/poller` stay `no-store`. API,
metrics and health responses of 1 KB or more are gzipped when the client
accepts it (`internal/api/encoding.go`); `/v1/products` shrinks about 12x.

### Notifications

`notify.Notifier` takes a delivery-agnostic `Message` (title, body, click URL,
priority, tags). ntfy is the only implementation, for the owner's warnings and
new-category announcements; subscribers' alerts are push (`internal/push`).
The click URL is always the product page, never a cart link.

## Failure handling

- **Blocked or rate limited** (403, 429, 503): abandon the rest of the cycle,
  double the wait (max 8x), reset after a clean cycle. If the response has a
  `Retry-After` (seconds or an HTTP date), the next cycle waits at least that
  long, capped at 6 hours so a bad value can't stop polling. The between-cycle
  hot reads stop while backing off; a blocked hot read stops them until the next
  cycle, which waits at least as long as that response asked.
- **Per-item failures** (not found, schema drift, network): after
  `failure_alert_after` consecutive failures for one item, send one ntfy
  alert; send one more when it recovers.
- **ntfy down:** category announcements wait and are retried; warnings are
  logged, and the important ones retried.
- **Push alerts failing, or none for a day:** an ntfy warning, at most one
  every 6 hours for failures and one a day for silence (see Push alerts).
- **A status the app doesn't know** (see Pre-orders): one ntfy warning the
  first time any variant has it, retried at the next read if it can't be sent.
- **Subscriber service unreachable:** the copy stays as it was, matching and
  sending go on from it, and the sync is tried again 15 seconds later; reports
  wait in the database. A device's alerts are retried as above until they
  expire. `restock_radar_last_push_sync_timestamp_seconds` shows how stale the
  copy is.
- **Publish fails** (bucket unreachable, credentials refused): the previous
  snapshot stays served, the publish is retried after a minute, doubling to
  15, and the poller never waits for it. `publish_stale` alerts after an
  hour with no successful publish.
- **Restart:** all state is in SQLite, including each failing item's
  consecutive count, whether its alert went out and its last error
  (`item_failures`, written only when an item fails or recovers), so a restart
  neither repeats a failure alert nor loses the recovery notice that pairs
  with it. Cycle timing and backoff start afresh.

## Not supported

Removing products from the UI, alerts on anything but a tracked product,
variant or plan (saved searches, new products), APNs/FCM tokens for store apps,
anti-scalper measures (jitter, rate limits, device attestation), Live
Activities, trend analysis, and the Philippine store, which isn't open yet. The
event history already stores what trend analysis would need. Saved-search alerts
are described in [docs/todo/ui-roadmap.md](docs/todo/ui-roadmap.md).

## Open questions

- Whether the EU storefronts share one inventory pool, before adding EU.
- Whether Ubiquiti tolerates this at app scale. A fleet of clients each
  polling would be unacceptable, so the server must stay the single poller.

### NVR storage and retention

The drives of an NVR are plan lines like any product (`uacc-hdd-*`, the store's 1, 4, 10, 16 and 24 TB; the 8 TB isn't offered; Singapore and Taiwan sell the 1 TB as `HDD-1TB`, without the `UACC-`), put there by the drive choice on the NVR's row with a quantity of the drives per NVR times the NVR's, so they are priced, stocked and shared like the rest. Each size is its own product, so a drive line has a size choice in place of a variant one: it swaps the line for that size's product (`swapProduct`), keeping its place and quantity, and the NVR's choice, which reads the plan, follows. A line holding the 8 TB keeps it as a choice. The NVR check (`lib/nvrChecks.ts`) deals the plan's drives out to the NVRs with bays, one at a time round them, up to the bays, and the M.2 SSDs sold with a gateway (its `linked` ones) one to a gateway. Drives in an array count at the smallest. A drive's `drive_workload_tb_year` (its "Workload Rating") goes with it to the NVR it is dealt to, and the `nvr-workload` check warns when the NVR's cameras would write more than the lowest of them a year to each drive: the year's footage (Mbps × 86400 × 365 / 8e6 TB) over the drives' worth of storage that the first, default, way of protecting them leaves (`usable`), which is all of it on one drive or a mirror, 1/(n−1) in RAID 5 and 2/n in RAID 10. `lib/nvrStorage.ts` has the RAID rules from help.ui.com (two drives RAID 1, three or more RAID 5, RAID 6 from nine on an NVR with that many bays, RAID 10 for an even number from four; hot spares aren't modelled) and the days: decimal TB × 8e6 / (Mbps × 86400), the Mbps being that of the cameras the check placed on the NVR. A camera's bitrate (`lib/cameraBitrate.ts`) is a rate for its resolution class (HD 20, 2K 30, 4K 65 GB a day, or 1.85, 2.8 and 6 Mbps; scaled by megapixels past a 4K sensor's), times its sensors. The rates are worked out from the days that [UniFi's capacity calculator](https://ui.com/cloud-gateways/resource-calculator) gives, which are for Super Encoding; that is a setting, and without it a camera can record about twice as much, so whatever is said of days or workload says so (`ENCODING_NOTE`); a camera with a `camera_bitrate_mbps` metric uses that; the store doesn't publish one, so it exists only where the owner adds a fact labelled "Recording Bitrate" ("24 Mbps") to the camera. A camera of unknown resolution is left out of the days, and the row says so. An NVR with no drives in the plan is noted and isn't a problem, as the owner may have drives already.

A plan can say how many days of footage to keep (`keepDays`, 1 to 365, kept with the plan and in its share slug as a number of its own). It is set with the internet connection's settings, in one place under the plan's verdict (`PlanSettings`), which shows each only once a check it bears on is there or it has been given. The `nvr-retention` check then compares each NVR that cameras are on with it, counting the storage as the workload check does, protected the default way. It is there only with a target. Short is a warning, never a failure, because the bitrates are estimates; days are rounded down, so a shortfall can't read as the target. It suggests the smallest drive size that would do with every bay filled, since that is what choosing a size on the NVR's row does. An NVR whose specs don't say what storage it has is "can't tell".

A plan can also give the speed of its internet connection (`ispMbps`, 1 Mbps to 100 Gbps, kept and shared as `keepDays` is). The `role-gateway-speed` check compares it with each gateway's fastest data port and its `ids_ips_throughput_mbps` (`speedFit` in `lib/roles.ts`), and reports on the gateway that gets the most through. The message names the port when that is too slow, since turning IDS/IPS off wouldn't help then. Slower is a warning, not a failure, because the gateway still works, just not at the connection's full speed; a gateway that states no throughput (any third-party one) is "can't tell" unless its ports are known to be too slow or another gateway is fast enough. Ports that aren't known are left out of it. The gateway finder (`lib/roleFinder.ts`) treats the speed as a preference: its picks are made among the gateways that meet it when there are any, and the full list has those first. The exception is replacing a gateway for being too slow, where only ones that meet it are offered. What the connection comes in on (`ispPort`, `rj45` or `sfp`, kept and shared the same way) is checked too: `role-gateway-port` compares it and the speed with the gateway's data ports (`ispPortFit` in `lib/ispPort.ts`). Copper in an SFP-style cage passes up to 10 Gbps, with a note that it needs a module. Any port of a UniFi gateway can be WAN or LAN, so `wanPort` picks the one that leaves the most for the rest: the slowest that suits, not a PoE one if there is another. When none is fast enough it is the fastest, of either kind if the plan doesn't say which. `openPorts` (`lib/shadow.ts`) takes that port off every gateway, described connection or not, for both the PoE check and the ports check, so the finders and the topology are given the connection too. A third-party gateway, described by its LAN ports, loses none. Behind a WAN switch the port is of the kind that connects the two (`internetAtGateways`). With a shadow mode pair and a WAN switch, `net-wan` checks the WAN switch's ports instead, less the one it is managed by. The gateway finder prefers and replaces by it as it does by the speed.

### RJ45 modules

The store's RJ45 modules are in `data/product-facts.json` by slug (the port each is made for, and its slowest and fastest link), since their specs say it only in words the derivation doesn't read; a plan holding one isn't called unsure for that. The `net-modules` check takes its links from the switch-port check (`moduleLinks` in the `Trace`: each uplink or device on a copper port at one end and a cage at the other) and from `wanPort` for the internet connection, so it can't disagree with the arrangement shown. The plan's modules go to the links with the least choice first. What is left without is on the check as `modulesShort`, which is all the finder (`lib/moduleFinder.ts`) works from. The access point and camera finders don't count a missing module against a device.

### Shadow mode pairs

`shadowPair` (`lib/roles.ts`) finds the plan's high-availability pair: the first two units of one product with a `shadow_mode` metric, on one line or two; nothing is stored, so it can't disagree with the plan. Only the same model pairs (help.ui.com). The shadow mirrors the primary, so it is left out of whatever a standby adds nothing to: `withoutShadow` for the NVR check and the count of Network controllers, `activeQty` for the PoE supply and the drive choice. In `lib/netPorts.ts` its ports are only for the second uplink (`mirror`) that a switch on the primary gets, and aren't spare. The port joining the two is taken off each as one of the slowest copper ones (`withoutSlowestCopper`): the store doesn't mark it, but the guide's port numbers are that on every model. The same function finds a WAN switch's management port. `lib/shadow.ts` has the `net-shadow` and `net-wan` checks. The gateway finder's `pairs` filter makes `findRoles` try two of each gateway (`qtys`, beside `rows`); `RoleFinder` checks its box by itself for a plan with a pair or a WAN switch, until somebody changes it. `findNvrs` needs no box: a gateway that takes a pair's place there is always a pair. A WAN switch (category `switching-wan`) isn't `isSwitchLine`, though its type is Switches.

### Topology graph

`lib/topology.ts` turns the checks' own arrangement into a tree for `components/TopologyGraph.tsx`: `planChecks` takes an optional `Trace` that the PoE check (which switch powers each device, and whether each switch that runs on PoE has power) and the switch-port check (each switch's uplink, each device's port, what got none) fill in as they run, so the graph and the checks can't disagree and nothing is worked out twice. Gateways are the roots (the root switch is, with no gateway); what has no uplink, port or power hangs from the first root as a dashed red "problem" box, in the tree where it would have gone. Each trace entry carries a `Link` (speed, port type, the device's best speed) and the checks add each switch's spare ports, PoE load and spare PoE ports, SFP misses, and which lines take rack space and outlets, so a box can say how it is plugged in ("Uplink: 10GbE SFP+", the warn colour when slower than the device could do, also shown as a dashed connector), its switch figures, rack height, outlets and stock. Each node lists the ids of the checks that concern it (`checks`); `PlanPage` holds the hover state, so pointing at a check outlines its boxes and pointing at a box tints its checks. The tree is nested lists joined by borders (`index.css`, `.topo`), so it is real markup and scrolls sideways when wide. The plan page chooses its layout in script (`useMediaQuery` at Tailwind's `xl`, 80rem) since the section opens by default only when wide, and the topology spans both columns above the plan and the checks, which are columns of their own, a grid of rows leaving a gap under the shorter one. The zoom is the CSS `zoom` property on the tree, which resizes its layout so the scroll area follows it; it is per visit, not remembered.

### Importing a plan from UniFi

"Import from UniFi" on the plan page makes a new plan from the equipment a console already has. It runs entirely in the browser: the page's policy allows only same-origin requests, and the file is never sent, stored or put in a link. `lib/unifiImport/` reads two kinds of file, each cut down at once to `{model, shortname, sysid, type}` of each adopted device, so MAC addresses, serials, names, passwords, keys and client lists are never held past the read.

- A **support file** (a gzipped tar) is streamed through `DecompressionStream`; every entry but `*/unifi/devices.json` is skipped without being kept, and reading stops at that one, so even a gigabyte support file costs little. It has the console's `shortname` ("U7PROXGS") and system id for each device.
- A **UniFi Network backup** (`.unf`) is AES-128-CBC under a key and IV that are the same for everyone and public. WebCrypto insists on PKCS#7 padding that the file lacks, so a block of valid padding is made (encrypting nothing with the last ciphertext block as the IV) and added. The result is a zip, read by its central directory, whose `db-config.jsonl.gz` holds the configuration as `table` lines (name, columns) each followed by that table's `row` lines; only the `device` table is read. Backups of versions before the move to PostgreSQL (a Mongo `db.gz`) and the whole-console UniFi OS backup (`.unifi`) are refused with a message saying so.

A console reports its own codes ("UAPA6A4", "USMINI"), not store SKUs. `/v1/unifi-devices` serves Ubiquiti's list of devices, and `match.ts` resolves each device by, in turn: the model among a device's names (`shortnames`, which is how the older codes are found), the support file's short name, the support file's system id, and the last four hex digits of the model (a newer model code ends in its system id: `UAPA6A4` is `a6a4`); the first to name exactly one device wins. The device's SKU (then its other names, regional suffixes dropped) is matched to a product's slug or a variant's SKU, letters and digits only, in the region's catalog: the variant whose SKU is the device's if there is one, else the usual default. Devices of one kind are one row with a count, a quantity capped at what a plan line holds. A device Ubiquiti knows that the store doesn't list, one nothing identifies, and one that more than one product answers to are listed as not added, and the owner adds them from the page. The review lets rows be unticked, and "Create a plan" makes a new plan ("UniFi import", made unique), leaving the others alone; powering choices and controller hosting are not inferred.

### Equipment already owned

A plan holds what the owner has as well as what they mean to buy, so the checks see the whole build. A line's optional `owned` (0 to `qty`, kept as a fifth part of the saved text, `us/slug:SKU:3:19900:1`) says how many of its units are already had. Everything about the build (ports, PoE, rack, outlets, topology, NVR storage) counts all of `qty`; what concerns buying counts `buy = qty - owned` (`buyQty`, `LineView.buy`). The line's total is the price of `buy` units, so the plan's total is what is left to spend. A line with nothing left to buy is given the state `in` by `viewLine` whatever the store says, so the stock check, the finders and the role and PoE checks treat an owned item as available, and a variant the store dropped doesn't warn; a partly owned line is judged on its remaining units (the stock list shows `buy`). The store cart takes `buy` units and lists an all-owned line as "already owned". In a share link, `owned` is an entry numbered 2^29 + 2^28 plus the variant's, with the count where a quantity would be, after the powering entries; a link without them reads as owning nothing. "Import from UniFi" makes its lines all owned, since a console's devices are had already. "Mark what I own" on the plan page (`MarkOwnedDialog`) sets it for many lines at once; it hands back only the lines that were changed, so one that changed elsewhere meanwhile (another tab) isn't overwritten.

A plan can also hold devices and drops that aren't store products (a desktop, a TV, a NAS, wall drops to rooms), so a plan can't pass its port checks while a few ports short. Each is described only by what the checks need (`lib/devices.ts`): a port kind (RJ45, SFP, SFP+, SFP28) and speed, a PoE class for a copper one (with an optional draw, else the class's maximum), a count and an optional name. They are kept in the plan's `devices` (in `restock-radar.plans`), apart from its lines, and listed in the plan's table after them with no price or stock. For the checks, the topology and the finders, each becomes a `DerivedLine` with no product: a line ref with no region (`/device-<id>`, so it never counts as one of the plan's stores), all of it owned (state `in`, nothing to buy), a `label` used as its name, and a made-up `Derived` with one data port (PoE in when it takes PoE) and the draw as `power_draw_max_w`. So it takes a switch port, or a PoE port and budget, like any device, needs a cage when its only port is SFP, and is drawn in the topology (in italics); it has no rack height, outlet, specs gap or stock to report, and doesn't need a Network controller (a gateway still, as anything on the network does). Presets on the add form ("Wall drop", "NAS"...) only fill its fields. In a share link a device is an entry numbered 2^30 + 2^29 plus its count, followed by its port kind, speed in Mbps, PoE class (0 for none), draw in tenths of a watt (0 for the class's maximum), and its name's length and UTF-8 bytes; converting a plan to another region keeps them as they are.

The same list holds third-party switches, gateways, racks and access points (a MikroTik switch, an OPNsense router, a rack bought anywhere, an Omada access point), each with a `kind` (what was kept before kinds is a device). A switch or gateway is described by runs of alike ports (count, kind, speed, PoE class given out), a PoE budget when it has PoE ports (none given leaves the PoE checks unable to tell), a rack height (0 for desktop) and an optional depth; a gateway by its LAN ports, so none of them is taken for the internet connection. A rack is its height, width, 2 or 4 posts and an optional mounting depth. An access point is a copper port's speed, a PoE class and draw as a device's are (none when it runs on mains), whether it is outdoors, and optionally what one covers, in the unit of the visitor's region. It is checked as a device is, and to the access point finder it is one of the plan's own: `ap` on its line says where it is, and its `Derived` states its coverage in both units (`coverage_sqft`, `coverage_m2`), so it counts whichever the area is given in. The others' made-up `Derived` carries those as ports, `poe_budget_w`, `rack`/`dims` and the rack metrics (`rack_capacity_u`, `rack_posts`, `rack_mount_depth_max_mm`), and a switch or gateway runs on AC, unless the switch is described as powered by PoE (`poeIn`, a class). No check adds up what is drawn from the mains, so only a switch on PoE is asked for its own draw (`drawW`). Such a switch has one port that takes the power in, split off its first run of copper ports that gives no PoE out (else its first copper run), so no device goes on that port. To the PoE check it is what a store switch set to run on PoE is (`isPoweredSwitch` in `planChecks.ts`): it can't power itself, and it draws its own draw (`power_draw_excl_poe_w`) plus that of the devices on it. With no draw given it counts as its class's maximum in all, what it passes on included. Its PoE budget can't be more than its class's maximum less its own draw. Which part of the network a line is was read from the product's type; it is now asked of the line (`isSwitchLine`, `isGatewayLine` in `roles.ts`), which a described one answers by its `stands`. A third-party gateway fills the gateway role and nothing else (`fillsLine`): it runs no UniFi application, so UniFi devices still need a Network controller, and none of the equipment counts as a UniFi device for a controller's capacity. A rack, and what is rack-mount, is 19-inch unless its `widthIn` says 10; it goes to the rack fit check as a made-up `rack_width_in` metric, which no store product has (`fitsNarrow` in `rackFit.ts` judges those by their sizes). In a share link, equipment is an entry numbered 2^30 + 2^29 + 2^16 plus 128 times its kind's position in `GEAR_KINDS` plus its count (and 2^10 when it is 10-inch, and 2^11 when it is powered by PoE), followed by its facts (`writeDescribed` in `plan.ts`) and its name as a device's is.

A plan can say what its devices plug into (`plugs`, a map from a row's line key to that of a switch or gateway, described ones included; `lib/plugs.ts`). It is kept in `restock-radar.plans` beside `powering`, and `planStore` drops an entry whenever its row or its switch leaves the plan. For the checks, the topology and the finders each choice is on its line (`DerivedLine.plugsInto`), so whatever takes the plan's lines keeps to it; one that names nothing in the plan counts as none. The PoE check (`place` in `planChecks.ts`) gives those devices their ports and power first, on the units of the chosen line only, then tries injectors for the ones left; an injector that takes one is tied to the chosen line for its own port (`tied`). `netPortCheck` does the same for devices without PoE. Since the PoE check runs first and knows nothing of those, automatic PoE devices could take the ports they need: `layout` then runs the two again with a PoE port of that switch held back for each device left out, until all have one or no automatic device is left on it. Swapping lines moves the choices in the same step (`setPlanMoving`): onto the first new line that is a switch or gateway for what was plugged into the old one, which is also how a finder tries a candidate (`planWith`). In a share link a choice is an entry numbered 2^30 + 2^28 + 3 followed by the row and what it plugs into, each as twice its variant's number, or twice its position among the link's described entries plus one; a link without them reads as all automatic.

### Adding a plan to the store's cart

"Add to UniFi cart" on the plan page fills the visitor's own cart at the store. The store is another origin and its cart is the visitor's session, so the page can't do it; instead it makes a **bookmarklet** (`ui/src/lib/storeCart/bookmarklet.js`) that the owner drags to the bookmarks bar once and runs on a store page. Nothing is bought, and nothing leaves the browser but calls to the store's own cart API.

The bookmarklet is self-contained because the store's CSP (`connect-src`, `script-src`) would stop a loader, and a call back to this server, from its page. It is imported as text (`?raw`), stripped of comment lines and indentation, and wrapped as `javascript:` + `encodeURIComponent('void ' + source)` (`storeCart.ts`; the `void` stops the browser showing the script's value as the page). React 19 swaps a `javascript:` `href` for code that throws, so `AddToStoreCart` sets it on the element by hand; the link is only dragged or copied.

The plan reaches it as JSON, `{"v": 1, "n": name, "r": region, "i": [[variantId, sku, qty], ...]}`: in the fragment (`#rr=...`) of the store URL that the dialog's button opens (a fragment isn't sent to any server), and also copied to the clipboard; with no fragment the bookmarklet tries the clipboard, then asks for a paste. The ids are the `id` we keep for each variant, which is the store's `storeProductVariantId`, so no lookup is needed. Each store (region) has its own host, cart and ids, so a plan holding several regions is offered one store at a time (a picker in the dialog, shown only then, starting on the region the site is showing); the store's origin and locale come from the products' own links. One bookmark serves every region. Because the clipboard fallback can hold another region's plan, the bookmarklet compares the plan's `r` with the first segment of the page's path (`us`, `eu`: the region ids) and stops before touching the cart on a mismatch; a plan with no `r` (an older plan page) isn't checked. Lines that aren't `Available` are left out and listed; so are lines that are all owned ("already owned"), and a line partly owned goes in with only the quantity still to buy. A plan is read strictly (UUID ids, whole quantities of 1 to 99), since the fragment is data from a URL.

It tops the cart up rather than adding: the quantity the store's API takes is a change (`-1` removes one), so it reads what the cart holds, adds the difference for each product (one request each, so one refusal doesn't lose the rest), and shows what it will do and asks first. Run twice, the second changes nothing. Then it opens the cart.

**When the store changes** this is the part that breaks, and the bookmarklet's header lists exactly what it relies on. Re-derive each from the store's own "Add to Cart" with the browser's network tab:

1. `window.__APOLLO_CLIENT__.cache.extract()` holds an `ActiveCheckout` record (`id`, `secret`, `storeId`) and a `StorefrontCheckout` record whose `language.locale` the calls must repeat. With no `ActiveCheckout` (a visitor who has never added anything) the bookmarklet asks for one item to be added first; making a checkout itself (`storefrontCreateCheckout`) and teaching the page about it was left out as unverifiable without a fresh session.
2. `POST https://ecomm.svc.ui.com/graphql`, cookies included, mutation `storefrontUpdateCheckout` with `input: {id, secret, language, updateItems: [{storeProductVariantId, quantity}]}`; errors arrive as HTTP 200 with a top-level `errors`.
3. The read query `storefrontCheckout(input: {id, secret, language})`, and the response shape `checkout.items[].{sku, quantity, variant.id}`.
4. The cart's address, `/<region>/<language>/cart`.

An old bookmark can't be updated from here, so a change to the payload bumps `PLAN_FORMAT` (and the bookmarklet's `VERSION`): a bookmarklet older than the plan it is given says to drag a new copy. `bookmarklet.test.ts` runs the built text against a fake store, so a change to the bookmarklet itself is tested; a change to the store is not, and shows up as the "something went wrong" message. Browsers run a bookmarklet outside the page's CSP (Chrome, Firefox and Safari do); one that doesn't would need the same code pasted into the developer console.
