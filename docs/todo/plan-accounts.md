# Plan: accounts without identity

Status: needs a plan. The shape is chosen (an anonymous subscriber ID, below);
where it runs and how it is protected from abuse are open.

Today identity comes only from the proxy: the server trusts Authelia's
identity headers on the LAN (DESIGN.md, Access control), and principals hold
permissions such as `overrides:write`. Visitors have no accounts; plans live
in the browser's local storage. Several later features need a subscriber the
server can tell apart from others and deliver to:
[alert subscriptions](plan-subscriptions.md),
[stock watch for a plan](plan-stock-watch.md) and
[notifications](plan-notifications.md).

## Direction: an anonymous subscriber ID

Keep as little about a user as possible. There are no identities: no email
address, name, password or third-party sign-in. A user is a random ID, and the
server holds only what it needs to send them alerts.

### The ID

- **Made on the device**, at the first subscription: 128 random bits or
  more, encoded for copying (base32, say). Using the site, building plans and
  reading stock need no ID; anonymous use works as it does now.
- **A bearer secret.** Whoever holds the ID can read and change its
  subscriptions, so it is never shown in URLs the server logs, and the server
  stores only a hash of it (SHA-256 is enough for a random secret of this
  size; no salt or slow hash needed).
- **No recovery from the server.** The server can't tell who an ID belongs
  to, so a lost ID is gone. Recovery is the device's job (below).

### What the server stores per ID

- The ID's hash.
- Its [delivery targets](plan-notifications.md#delivery-targets): web push
  subscriptions, APNs and FCM tokens.
- Its [subscriptions](plan-subscriptions.md), including any plan being
  [watched](plan-stock-watch.md), stored as the encoded plan the share link
  already uses (`encodePlan`).
- When it was created and last used, for expiry.

Nothing else. Saved plans stay on the device and are uploaded only as part of
a watch.

### Where the ID and plans live on each platform

None of these involve the server or anything the owner runs; each platform's
own account carries the data.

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
- **Web app** ([phase 1](plan-notifications.md#phase-1-installable-web-app-with-web-push)):
  browser storage only. Clearing site data loses the ID, and on iOS a
  home-screen web app's storage is separate from Safari's. Recovery is manual
  (below).
- **Between platforms** (iPhone to Android, or web to app): manual only.

### Moving an ID by hand

A **recovery link or QR code** holding the ID, offered after the first
subscription and in settings: "Keep this to restore your alerts on another
device." Opening it on another device adopts the ID there. It is the one
place a user handles the ID, and the server never learns it was moved. A link
puts the ID in a URL, so it goes in the fragment (`#...`), which browsers
don't send to the server.

### Several devices, one ID

One ID can have several delivery targets: an iPhone and an iPad sharing an
iCloud key-value store, or a phone and a browser joined by a recovery link.
An alert goes to all of them.

### Expiry and deletion

- **Delete** in settings removes the ID and everything stored for it at once.
  With no email or name, nothing else needs erasing.
- **Expiry:** an ID with no delivery targets left (all pruned as gone) and no
  use for some months is deleted. Its owner can't be told first, which is
  acceptable: nothing would reach them anyway.
- **No export needed** beyond the recovery link: the device already holds
  the plans, and the subscriptions are visible in the app.

### The owner's access stays separate

A subscriber ID is another principal source, with a member role and no
permissions beyond its own subscriptions (ui-roadmap.md, Access control). The
owner's admin permissions stay with Authelia on the LAN and are never
reachable from a subscriber ID. Whether the owner's own alerts become a
subscriber ID like anyone's is a question in
[notifications](plan-notifications.md), under "Choosing what notifies".

## What the plan must still answer

- **Where it runs.** The public site is planned as static files
  ([static publish plan](../static-publish-plan.md)). Registering IDs and
  targets needs a small stateful service beside it, which must not reach the
  home LAN. A Cloudflare Worker with D1 or KV, a separate small server, or
  something hosted. Which side sends alerts, and so how subscriptions and
  events meet, is "Who sends" in [notifications](plan-notifications.md).
- **Abuse.** With no sign-up, nothing stops a script making IDs. Options:
  rate limits per IP; a limit on subscriptions and targets per ID; App Attest
  (iOS) and Play Integrity (Android) so only the real apps can register;
  Cloudflare Turnstile for the web app. An ID that can't deliver anywhere
  costs little, so limits may be enough.
- **Privacy note.** A short page saying what is stored (above), that Apple
  and Google see the delivery of each push, and how to delete.
- **Rotating a leaked ID.** Whether settings offers "new ID, same
  subscriptions" for a recovery link that was shared by mistake.

## Static publish

The subscriber service is outside the static tier by definition; the static
site and the apps call it directly.
