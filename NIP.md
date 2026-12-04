# Velvet NIP

Custom event schemas defined by Velvet. Each kind below is unused by any NIP or registry entry in the Nostr kinds registry as of this writing.

## Kind 35421: Velvet creator post (addressable)

A creator post that is either free (public plaintext) or locked (encrypted with a per-post key).

- **Kind:** `35421` (addressable, `30000 <= kind < 40000`)
- **Identity:** `pubkey` + `kind` + `d` tag. Editing a post republishes with the same `d`.
- **content:**
  - `access=free`: plaintext post body. Media is listed in public `imeta` tags.
  - `access=locked`: ciphertext, `v1:` + base64(iv || AES-256-GCM ciphertext), encrypted with the post's random 32-byte content key. The plaintext is JSON `{"body": string, "media": [{"url": string, "mime"?: string, "sha256"?: string}]}`. Locked media never appears in public tags.
- **Tags:**
  - `d` (required): unique post identifier.
  - `access` (required): `free` or `locked`.
  - `price` (required when `access=locked`): `["price", "<sats>", "sat"]`, a whole number from 1 to 1,000,000.
  - `title` (optional): short headline.
  - `removed` (optional): `true` marks a removal. A removal replaces the item's newest version (same `d`, empty `content`). Clients must hide the item when its newest version has this tag. Older versions on relays are not deleted, and other clients may still show them.
  - `section` (optional): `photos` or `videos` places the item in that creator profile gallery. Omitted or `posts` means a regular post. Free and locked gallery items use the same access rules, prices, and grants as posts.
  - `imeta` (free posts only, optional): NIP-92 media descriptors with `url`, `m`, and `x`.
  - `content-warning` (required): NIP-36 marker. Every Velvet post sets `["content-warning", "NSFW: adult content"]`. Velvet blurs media until the viewer chooses to see it.
  - `client` (required): `["client", "Velvet"]`.
  - `alt` (required by NIP-31): human-readable description.

## Kind 34827: Velvet post key vault (addressable, author only)

Holds the content key of a locked post so the author can recover it and issue grants.

- **Identity:** `pubkey` + `kind` + `d` tag, where `d` equals the post's `d`.
- **content:** NIP-44 self-encrypted base64 of the 32-byte content key.
- **Visibility:** the author's client is the only reader. Nobody else can decrypt it.

## Kind 7963: Velvet access grant (regular)

Gives one paid fan the content key of one locked post.

- **Tags:**
  - `d` (required): `<post d>:<fan pubkey>`.
  - `a` (required): `35421:<author pubkey>:<post d>`.
  - `p` (required): the fan's pubkey.
  - `alt` (required): human-readable description.
- **content:** NIP-44 ciphertext from the author to the fan, containing the base64 content key.
- **Issued by:** the author's client, after it sees a valid payment receipt (see below).

## Payment proof for locked posts

A fan unlocks a locked post by zapping the author exactly the post's price. Velvet does not offer plain Lightning payments for unlocks yet. Payment is proven by a NIP-57 zap receipt (kind 9735) that:

- is signed by the author's Lightning service pubkey (the `nostrPubkey` in the author's LNURL-pay response),
- has `p` = the author and `a` = the post address,
- has a `description` containing a zap request (kind 9734) from the fan, whose `a` tag matches the post and whose `amount` equals the price exactly (in millisats, `price * 1000`). Overpayments and underpayments do not unlock the post.

Velvet only grants access to a fan after a receipt like this exists. A post's content key is never published in the clear, and a non-paying viewer can't decrypt a locked post.

## Access rules

- Only the author can publish posts. Regular users may react to and reply to posts.
- A locked post's body is decrypted only for its author (via the vault) or a fan with a grant.
- Velvet shows only kind 35421 posts. It does not read or publish kind 1 notes.
- Clients must ignore events where `d` is missing, `access` is not `free` or `locked`, or a locked post has no valid `price`.
- Clients must trust only events whose author is the creator being viewed.

## Pay-to-message

A creator can charge fans for private messages. Fans pay for a **block** of messages. Creator replies are free and do not count toward a block.

### Message price (kind 30078)

- **Kind:** `30078` (addressable app data). Identity: `pubkey` + `kind` + `d`.
- **Tags:**
  - `d` (required): `velvet-message-price`.
  - `price` (required): `["price", "<sats>", "sat"]`, the price of one block, a whole number from 1 to 100,000.
  - `alt` (required): human-readable description.
- **content:** empty.
- A price the creator has not set means messages are free.

### Block rule

- A block holds **10** fan messages (`MESSAGE_BLOCK_SIZE`).
- A block starts at the time of its payment, taken from the invoice's own timestamp, and lasts **30 days** (`MESSAGE_WINDOW_SECONDS`).
- Messages are counted in time order. A message counts toward the newest block that started at or before it. A message outside that block's window, or after its 10 messages are used, is not covered.
- A newer block replaces an older one, so unused messages in the old block are lost.
- A message timestamped more than 5 minutes in the future is not covered.
- Each payment counts as **one** block, keyed by its payment hash. Reusing the same payment cannot open a second block.

### Payment proof in a message

Messages are NIP-17 private messages (kind 14 rumor, sealed in kind 13, wrapped in kind 1059). Every Velvet message carries the tag `["client", "Velvet"]` inside the rumor, so other apps' messages are not shown.

A fan's **first message in a new block** carries a payment proof, as tags inside the encrypted rumor:

- `velvet-block`: the invoice's payment hash, hex.
- `velvet-invoice`: the BOLT11 invoice.
- `velvet-preimage`: the preimage, hex.

The proof is valid only when all of these hold:

1. The invoice decodes and charges exactly the block price in millisats (`price * 1000`). Amountless invoices are not valid.
2. The invoice's payment hash equals `velvet-block`.
3. SHA-256 of the preimage equals the payment hash. The preimage is known only to the wallet that paid, so the invoice alone is not a proof.
4. The invoice carries a description hash equal to SHA-256 of the creator's LNURL-pay `metadata` string, which binds the invoice to the creator's Lightning address.

The creator's client and the fan's client apply the same check, so both count blocks the same way. Messages without a valid proof do not open a block. A message inside an open block carries no proof.

`velvet-receipt` may appear on a message as information only. Clients must not count it toward a block.

### Lightning payment

Message blocks are paid with a plain BOLT11 invoice from the creator's Lightning address (LUD-06), not a zap. Tips are zaps. A zap receipt for a tip never opens a block, because a message needs the preimage proof above.

## Known limits

These are design limits of the current version. They are documented, not fixed.

- **Grants depend on the creator's client.** A grant can only be issued by the creator's client, which holds the vault. A fan's unlock completes when the creator's client is online and sees the receipt.
- **Grant issuance reads a bounded set of receipts.** The creator's client reads at most 200 receipts per locked post when it issues grants. A fan whose receipt falls outside that set gets no grant until the set changes. Grant failures are retried on the next render and are not shown to the creator.
- **Content keys can be shared.** Each locked post has one content key, and every paying fan receives it. A fan can publish the key, which unlocks the post for anyone. Revoking access does not remove past access. Velvet does not prevent this.
- **Message send times are chosen by the sender.** A message's `created_at` is set by the sender and is not checked against any relay or service. A sender can backdate a message into a block that still has unused messages, but only within that block's quota and 30-day window. A block's start time comes from the invoice, which is covered by its signature. Only the message timing is unverified.
- **Paid messages are not confirmed as settled.** A proof is checked for amount, payment hash, preimage, and the creator's description-hash binding. Velvet does not ask the Lightning service whether the invoice was paid. A fan who builds an invoice and a preimage that pass these checks can open a block without paying. This is a known weakness of the current design. Creators on any Lightning service can take paid messages. Restoring settlement checks needs a Lightning service that supports LUD-21 for the creator's address.
- **A creator's Lightning details must be readable.** If the creator's profile or LNURL endpoint cannot be read, their messages are hidden and counted as pending until the details can be read again. They are not treated as paid or unpaid.

## Media servers (standard kind 10063, not a Velvet kind)

Creators choose their media servers with the standard BUD-03 user server list, kind `10063`. Velvet does not define its own schema for it.

- Replaceable event with empty `content`, and one `server` tag per server, most trusted first. Each server is an `https://` base URL.
- Uploads go to the first server in the list. The app's default servers are used only when the creator has no list.
- Velvet shows a warning on upload that some servers prohibit adult content and any server can remove files.

## Moderation API (not Nostr)

Velvet moderation runs on its own API (`worker/worker.ts`), not on Nostr relays.

- **Auth:** requests carry a NIP-98 HTTP auth event (kind `27235`, `u` and `method` tags) in the `Authorization: Nostr <base64>` header. The Worker checks the shape, signature, method, URL, and a 60-second freshness window. A request with a body also needs a `payload` tag holding the SHA-256 (hex) of the exact body bytes, so a captured header cannot be replayed with another body.
- **CORS:** the Worker allows only the origin in `ALLOWED_ORIGIN`. If that variable is unset, no browser origin is allowed.
- **Reports** (`POST /api/reports`): any signed-in user. Fields: `targetType` (`post` or `profile`), `targetRef` (post address or pubkey), `reason`, and optional `details`. One open report per reporter and target.
- **Queue, actions, hidden list:** moderators only (`MODERATOR_PUBKEYS` in `wrangler.jsonc`). `GET /api/hidden` is public and lists hidden posts and profiles.
- Hiding does not delete Nostr events. It only changes what Velvet shows.

## Creator approval (Worker, not Nostr)

A Nostr creator list (`velvet-adult-creators`) is a self-declaration. Velvet shows a creator publicly only after a moderator approves the application.

- `POST /api/creators/application`: the signed-in user applies. Re-applying after a rejection returns the application to pending.
- `GET /api/creators/application`: the caller's own status (`none`, `pending`, `approved`, `rejected`).
- `GET /api/creators/approved`: public list of approved pubkeys. The directory and creator layouts use it.
- `GET /api/moderation/applications` and `POST /api/moderation/applications`: moderators list pending applications and approve or reject them. Each decision is written to the audit log.
- `GET /api/moderation/approved`: moderators list approved creators, for revoking.
- Revoking uses `POST /api/moderation/applications` with `decision: "revoked"`. The account is stored as `rejected` with the note "Approval revoked" and logged as a rejection.
- `delete_post` (`POST /api/moderation/actions`): removes a post from Velvet. It is shown in the UI as "Remove from Velvet". The row is stored in `hidden` with `deleted = 1`. It stays hidden from every feed, and `unhide_post` returns 409 for it. It is excluded from `GET /api/moderation/hidden`, so it cannot be restored from the UI. This does not delete the Nostr event, which stays on relays and in other apps. Velvet has no way to delete relay content, since NIP-09 deletions must come from the author. Migration `003_permanent_delete.sql` adds the column and the action.
- `GET /api/moderation/hidden`: moderators list every hidden post and profile, with who hid it, the reason, and when. Used by the "Hidden items" section on `/moderation` to restore items whose reports were already closed.
- `POST /api/creators/withdraw`: the signed-in creator opts out of their own approval. The account is stored as `rejected` with the note "Withdrawn by creator" and logged as a rejection. Opting out on a profile calls this first, then publishes the relay list.
