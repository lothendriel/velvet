# Velvet NIP

Custom event schemas defined by Velvet. Each kind below is unused by any NIP or registry entry in the Nostr kinds registry as of this writing.

## Kind 35421: Velvet creator post (addressable)

A creator post that is either free (public plaintext) or locked (NIP-44 encrypted).

- **Kind:** `35421` (addressable, `30000 <= kind < 40000`)
- **Identity:** `pubkey` + `kind` + `d` tag. Editing a post republishes with the same `d`.
- **content:**
  - `access=free`: plaintext post body. Media is listed in public `imeta` tags.
  - `access=locked`: NIP-44 ciphertext encrypted to the author's own pubkey. The plaintext is a JSON object `{"body": string, "media": [{"url": string, "mime"?: string, "sha256"?: string}]}`. Locked media never appears in public tags.
- **Tags:**
  - `d` (required): unique post identifier.
  - `access` (required): `free` or `locked`.
  - `price` (required when `access=locked`): `["price", "<sats>", "sat"]`, a whole number from 1 to 1,000,000.
  - `title` (optional): short headline.
  - `imeta` (free posts only, optional): NIP-92 media descriptors with `url`, `m`, and `x`.
  - `content-warning` (required): NIP-36 marker. Every Velvet post sets `["content-warning", "NSFW: adult content"]`. Velvet blurs media until the viewer chooses to see it.
  - `client` (required): `["client", "Velvet"]`.
  - `alt` (required by NIP-31): human-readable description.

### Access model (current stage)

Locked content is encrypted to the author only. Subscriber access (key delivery after payment) is not implemented yet, so fans see a locked placeholder. Future subscriber access will be added via separate events and must not change the schema above.

### Validation

Velvet shows only kind 35421 posts. It does not read or publish kind 1 notes. Clients must ignore events where `d` is missing or `access` is not `free` or `locked`. Clients must trust only events whose author is the creator being viewed.
