# Store apps

Phase 2 of [notifications](../notifications-plan.md): iOS and Android apps,
built only if the installable web app falls short: if the home-screen step
on iOS turns out to be what keeps people from subscribing, or time-sensitive
alerts are needed.

- **Capacitor wrappers** for iOS and Android, with its push plugins, rather
  than hand-written web views.
- **The UI is bundled in the app**, not loaded from the live site: the React
  build only, the same static files the
  [static publish](../static-publish-plan.md) produces. Product data is still
  fetched at run time. Apple rejects apps that only show a website
  (guideline 4.2, minimum functionality); a bundled app with native
  notifications is much less likely to be.
- **Sending** goes to APNs directly (token auth with a `.p8` key) and to FCM
  (HTTP v1). FCM can reach iOS too, but going direct keeps iPhones off
  Google's service.
- **Send settings:** `apns-priority: 10` with the time-sensitive interruption
  level (needs the entitlement) on iOS; high priority on FCM, since normal
  priority can wait out Doze for minutes.
- **Cost and friction:** Apple's developer program is $99 a year; Google's is
  $25 once, but a new personal account must run a closed test (about 12
  testers for 14 days) before publishing. Two release pipelines, and review
  on every release.


## Delivery targets

APNs and FCM tokens become new kinds of delivery target in the subscriber
service, beside web push subscriptions
([delivery targets](../notifications-plan.md#delivery-targets)). The sender's
expiry, collapsing and pruning ([robustness](../notifications-plan.md#robustness))
carry over: `apns-expiration` and FCM `ttl`, `apns-collapse-id` and FCM
collapse keys, and pruning on APNs 410 and FCM `UNREGISTERED`.

## The ID and plans on each platform

None of these involve the server or anything the owner runs; each platform's
own account carries the subscriber ID and saved plans
([accounts](../accounts-plan.md#where-the-id-and-plans-live-on-each-platform)).

- **iOS app:** the iCloud key-value store (`NSUbiquitousKeyValueStore`,
  1 MB, syncs across the user's Apple devices with no sign-in prompt) for the
  ID and saved plans. CloudKit's private database if plans outgrow it.
- **Android app:** there is no equal of iCloud's key-value sync.
  - **Block Store** (Google Play services) keeps a small secret tied to the
    user's Google account, encrypted end to end, and gives it back after a
    reinstall or on a new phone. It is meant for exactly this: the ID goes
    here.
  - **Auto Backup** saves app data (up to 25 MB) to the user's Google Drive
    and restores it on reinstall or a new phone. It is restore, not live sync
    between two devices. Saved plans go here.
  - Live sync between Android devices would need Google Drive's app data
    folder, which means a Google sign-in. Not worth it to start.

## Attestation

App Attest (iOS) and Play Integrity (Android) take Turnstile's place when an
app registers an ID, so only the real apps can register. Checking them may not
fit in the Workers Free plan's 10 ms of CPU per request (see
[plan and limits](../accounts-plan.md#plan-and-limits)), which would be a
reason to move to the Paid plan.

## Already in place

The bucket's CORS policy and the Worker allow the apps' origins
(`capacitor://localhost` on iOS, `https://localhost` on Android), and the
public UI build is what the apps would bundle, with the data fetched from
`https://restock-radar.dev` by absolute URL
([static publish plan](../static-publish-plan.md#6-public-ui-build)).
