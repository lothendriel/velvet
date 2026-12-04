import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

/** Addressable Velvet creator post kind. Documented in NIP.md. */
export const VELVET_POST_KIND = 35421;

/** Largest price a creator can set for a locked post, in sats. */
export const MAX_PRICE_SATS = 1_000_000;

export type VelvetPostAccess = 'free' | 'locked';

export interface VelvetMedia {
  url: string;
  /** MIME type, e.g. image/jpeg. */
  mime?: string;
  /** SHA-256 of the blob, per BUD. */
  sha256?: string;
}

/** Plaintext payload encrypted inside a locked post. */
export interface LockedPayload {
  body: string;
  media: VelvetMedia[];
}

export interface VelvetPost {
  event: NostrEvent;
  id: string;
  title: string;
  access: VelvetPostAccess;
  /** Price in sats for locked posts. */
  priceSats?: number;
  createdAt: number;
  /** Body text. Undefined for locked posts the viewer cannot decrypt. */
  body?: string;
  /** Media attachments. Undefined for locked posts the viewer cannot decrypt. */
  media?: VelvetMedia[];
}

/** Read the first value of a tag by name. */
function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tagName]) => tagName === name)?.[1];
}

/** Returns true when an event is a well-formed Velvet creator post. */
export function isVelvetPost(event: NostrEvent): boolean {
  if (event.kind !== VELVET_POST_KIND) return false;
  const d = tagValue(event, 'd');
  const access = tagValue(event, 'access');
  if (!d || (access !== 'free' && access !== 'locked')) return false;
  if (access === 'locked') {
    const price = Number(tagValue(event, 'price'));
    return Number.isInteger(price) && price > 0 && price <= MAX_PRICE_SATS;
  }
  return true;
}

/** Read media from a free post's public imeta tags. */
function mediaFromImeta(event: NostrEvent): VelvetMedia[] {
  return event.tags.flatMap((tag): VelvetMedia[] => {
    if (tag[0] !== 'imeta') return [];
    const fields = new Map<string, string>();
    for (const entry of tag.slice(1)) {
      const space = entry.indexOf(' ');
      if (space > 0) fields.set(entry.slice(0, space), entry.slice(space + 1));
    }
    const url = fields.get('url');
    if (!url || !url.startsWith('https://')) return [];
    return [{ url, mime: fields.get('m'), sha256: fields.get('x') }];
  });
}

/** Parse the decrypted JSON payload of a locked post. Returns undefined when malformed. */
export function parseLockedPayload(plaintext: string): LockedPayload | undefined {
  try {
    const data: unknown = JSON.parse(plaintext);
    if (typeof data !== 'object' || data === null) return undefined;
    const body = 'body' in data && typeof data.body === 'string' ? data.body : '';
    const rawMedia = 'media' in data && Array.isArray(data.media) ? data.media : [];
    const media: VelvetMedia[] = rawMedia.flatMap((item: unknown) => {
      if (typeof item !== 'object' || item === null || !('url' in item) || typeof item.url !== 'string') return [];
      if (!item.url.startsWith('https://')) return [];
      const mime = 'mime' in item && typeof item.mime === 'string' ? item.mime : undefined;
      const sha256 = 'sha256' in item && typeof item.sha256 === 'string' ? item.sha256 : undefined;
      return [{ url: item.url, mime, sha256 }];
    });
    return { body, media };
  } catch {
    return undefined;
  }
}

/**
 * Build a Velvet post from a kind 35421 event. Free posts are readable as-is.
 * Locked posts need `decrypted`, which is the plaintext payload from the signer.
 */
export function parseVelvetPost(event: NostrEvent, decrypted?: LockedPayload): VelvetPost | undefined {
  if (!isVelvetPost(event)) return undefined;
  const access = tagValue(event, 'access') as VelvetPostAccess;
  const base = {
    event,
    id: tagValue(event, 'd') ?? event.id,
    title: tagValue(event, 'title') ?? '',
    access,
    createdAt: event.created_at,
  };
  if (access === 'free') {
    return { ...base, body: event.content, media: mediaFromImeta(event) };
  }
  return {
    ...base,
    priceSats: Number(tagValue(event, 'price')),
    body: decrypted?.body,
    media: decrypted?.media,
  };
}

/** Encrypt a locked post payload to the author's own pubkey using the signer. */
export async function encryptLockedPayload(signer: NostrSigner, authorPubkey: string, payload: LockedPayload): Promise<string> {
  if (!signer.nip44) throw new Error('Your signer does not support NIP-44 encryption.');
  return signer.nip44.encrypt(authorPubkey, JSON.stringify(payload));
}

/** Decrypt a locked post payload encrypted to the author's own pubkey. */
export async function decryptLockedPayload(signer: NostrSigner, authorPubkey: string, ciphertext: string): Promise<LockedPayload | undefined> {
  if (!signer.nip44) throw new Error('Your signer does not support NIP-44 encryption.');
  return parseLockedPayload(await signer.nip44.decrypt(authorPubkey, ciphertext));
}

/** Build the tags for a Velvet post. Every Velvet post is marked NSFW (NIP-36 content-warning). */
export function buildVelvetPostTags(options: {
  id: string;
  title: string;
  access: VelvetPostAccess;
  priceSats?: number;
  media?: VelvetMedia[];
}): string[][] {
  const tags: string[][] = [
    ['d', options.id],
    ['content-warning', 'NSFW: adult content'],
    ['client', 'Velvet'],
    ...(options.title ? [['title', options.title]] : []),
    ['access', options.access],
  ];
  if (options.access === 'locked') {
    tags.push(['price', String(options.priceSats ?? 0), 'sat']);
    tags.push(['alt', 'Velvet creator post (locked). Unlock to read.']);
  } else {
    for (const media of options.media ?? []) {
      const fields = [`url ${media.url}`, ...(media.mime ? [`m ${media.mime}`] : []), ...(media.sha256 ? [`x ${media.sha256}`] : [])];
      tags.push(['imeta', ...fields]);
    }
    tags.push(['alt', 'Velvet creator post (free to view).']);
  }
  return tags;
}
