# Changelog

All notable changes to Velvet are documented here, newest first.
Dates are when the change landed in git.

## 2026-12-04

### Changed
- **Dark-only design ("Black Velvet").** Light mode and theme toggles were removed. Velvet always renders dark.
- **Wallet settings moved** from the header into the Settings page.
- **Header cleanup.** The profile name chip was removed and mobile header overflow was fixed.
- **Browser extension login** was removed from the account menu. It remains available in the login flow.

### Added
- **Post reaction counts.** Each reaction (❤️, 😄, 🍆) shows how many people used it. Counts and your own reactions are read from relays, so they persist after a refresh.
- **Delete posts permanently.** Moderators can delete a reported post for good from the report queue or the Hidden items list. A deleted post stays hidden from Velvet and cannot be restored. The Worker needs migration `003_permanent_delete.sql` and a redeploy.
- **Hidden items list.** `/moderation` shows every hidden post and profile, including ones whose reports were already closed, with an Unhide button. Backed by a new moderator-only `GET /api/moderation/hidden`. The Worker needs redeploying for this to appear.

### Fixed
- **Opt out now removes creator approval.** Opting out used to publish only the Nostr list, so the creator layout and the "Opt out" callout stayed on, and the opt-in callout came back. A new `POST /api/creators/withdraw` endpoint removes the approval first, then the profile list is updated. The Worker needs redeploying for this to take effect.

### Added
- **Revoke creator approval.** Moderators can revoke an approved creator from the Current creators list on `/moderation`. The creator's layout and directory listing are removed, and the revocation is logged.
- **Creator approval.** Opting in now files an application. A moderator approves or rejects it under Pending creators at `/moderation`. Only approved creators get the creator layout and appear in the directory and home posting tools.
- **Report creator profiles.** Signed-in visitors can report a creator profile from its page.
- **Moderation link for moderators.** A Moderation item appears in the account menu only for moderators. The Worker decides who is a moderator (`/api/moderation/status`).
- **Moderation.** Signed-in users can report a post or creator profile. Moderators see a report queue at `/moderation`, and can hide or unhide a post or profile or dismiss a report. Hidden items are removed from the home feed, creator profiles, and the creator directory. Moderation runs on a Cloudflare Worker with a D1 database (`worker/`). Every decision is kept in an audit log.
- **Guidelines page** at `/guidelines`, linked from the home page's "Read our guidelines", the footer, the sidebar, and the mobile menu. It covers consent and age, labeling, paid content, respect, and removing content.
- **Remove photos and videos from Velvet.** Creators can remove a gallery item from their profile and the feed. The original Nostr event is not deleted, and other apps may still show it.

### Changed
- **Creator profile tabs.** Posts, Photos, Videos, and Live are now separate tabs. Each tab shows only its own content, and the selected tab is kept in the URL (for example `#photos`).

### Added
- **Photo and video galleries.** Creators can add photos and videos to their profile from the Photos and Videos sections. Each item can be free or locked with a price, the same as posts.
- **Add gallery media from a link.** Photos and Videos can also take an https link to a file already hosted on a Blossom server. Links must end in a supported image or video extension.
- **Unlock payment feedback.** After a fan starts an unlock, the app waits up to 3 minutes for a matching receipt. If a receipt arrives for a different amount, the fan sees what they actually paid and the exact price. If nothing matching arrives, the fan sees a "payment not detected" message. Either failure offers "Try again with a new invoice".
- **Local relay choice.** Users can pick which of their published relays Velvet uses. The choice is stored on the device only and never publishes a NIP-65 (kind 10002) event. Each relay can be excluded, or limited to read or write.
- **Relay health LEDs** in the relay chooser, with four states: online, degraded, offline, and checking. A probe sends one harmless `REQ`/`CLOSE` and creates or publishes no events. Status shows as provisional until enough probes have run.
- **Settings page** with the user's published relays, wallet settings, and (for creators) media server settings.
- **Creator media servers.** Creators choose their Blossom servers with the standard BUD-03 list (kind 10063). Uploads go to the first server. The app defaults apply only when no list exists.
- **Wallet support.** Nostr Wallet Connect (NWC) and WebLN are supported for sending zaps.
- **Browser extension login** in the account switcher and login dialog (NIP-07).

### Fixed
- Relay health is reliable. A relay counts as up only after it answers a Nostr request, not just when its socket opens. Status is smoothed over the last five probes, so one bad sample doesn't flip the light.

## Earlier changes (2026-11-14 to 2026-11-15)

### Added
- **Locked creator posts.** Creators can publish free or locked posts (kind 35421). Locked posts are encrypted with a per-post key, and the key is released to fans who pay.
- **Paid unlock with zaps.** A fan unlocks a locked post by zapping the author exactly the post's price. Overpayments and underpayments do not unlock. The zap receipt must reference the post. The creator's client then issues a per-fan access grant (kind 7963).
- **Creator composer** with media uploads, locked-post pricing, and an emoji picker.
- **Creator key vault** (kind 34827). The author's client stores each locked post's key, encrypted to the author only, so it can be recovered and used for grants.
- **Creator directory** (`/creators`). Opt-in and self-identified. Creators list themselves on a kind 30000 list.
- **Regular and creator profile pages**, with favorites and owner preview modes.
- **Default dark theme** and persistent theme choice, which were later replaced by the dark-only design.
- **Age gate** that requires visitors to confirm they are 18 or older before entering.

### Changed
- Velvet shows only kind 35421 creator posts. It no longer reads or publishes kind 1 notes.
- Posts are marked NSFW by default with a NIP-36 content warning. Media is blurred until the viewer chooses to see it.

### Notes
- Velvet does not offer a plain Lightning invoice for unlocks yet. Only zaps unlock a post.
- Revoking access does not remove access a fan already has, because a fan who holds a content key can keep it.

## Initial release (2026-11-14)

- Project created with Shakespeare on the MKStack template.
- First version of the Velvet adult creator Nostr client.

See [NIP.md](./NIP.md) for the custom event kinds (35421, 34827, 7963) and their rules.
