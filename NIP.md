# Velvet NIP

Custom event schemas defined by Velvet. Each kind below is unused by any NIP or registry entry in the Nostr kinds registry as of this writing.

## Kind 35421: Velvet creator post (addressable)

A creator post that is either free (public plaintext) or locked (NIP-44 encrypted).

- **Kind:** `35421` (addressable, `30000 <= kind < 40000`)
- **Identity:** `pubkey` + `kind` + `d` tag. Editing a post republishes with the same `d`.
- **content:**
  - `access=free`: plaintext post body.
  - `access=locked`: NIP-44 ciphertext encrypted to the author's own pubkey.
- **Tags:**
  - `d` (required): unique post identifier.
  - `access` (required): `free` or `locked`.
  - `title` (optional): short headline.
  - `alt` (required by NIP-31): human-readable description.

### Access model (current stage)

Locked content is encrypted to the author only. Subscriber access (key delivery after payment) is not implemented yet, so fans see a locked placeholder. Future subscriber access will be added via separate events and must not change the schema above.

### Validation

Clients must ignore events where `d` is missing or `access` is not `free` or `locked`. Clients must trust only events whose author is the creator being viewed.
