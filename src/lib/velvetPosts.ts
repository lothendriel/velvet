import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';
import { decryptContent, encryptContent, generateContentKey, isEncryptedContent, keyToBase64 } from '@/lib/velvetCrypto';

/** Addressable Velvet creator post kind. Documented in NIP.md. */
export const VELVET_POST_KIND = 35421;

/** Addressable vault kind holding a post's content key, encrypted to the author only. */
export const VELVET_VAULT_KIND = 34827;

/** Largest price a creator can set for a locked post, in sats. */
export const MAX_PRICE_SATS = 1_000_000;

export type VelvetPostAccess = 'free' | 'locked';

/** Where a post appears on a creator profile. Posts without a `section` tag are regular posts. */
export type VelvetSection = 'posts' | 'photos' | 'videos';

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
  /** Profile section: regular posts, the photo gallery, or the video gallery. */
  section: VelvetSection;
  /** Price in sats for locked posts. */
  priceSats?: number;
  createdAt: number;
  /** Address of the post, `35421:<author>:<d>`. */
  address: string;
  /** Body text for free posts. Locked posts are decrypted separately, per viewer. */
  body?: string;
  /** Media attachments for free posts. */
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
    return Number.isInteger(price) && price > 0 && price <= MAX_PRICE_SATS && isEncryptedContent(event.content);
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

const MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

/**
 * Turn a user-entered media URL into a media descriptor. Only https URLs with a
 * known image or video extension are accepted. A 64-character hex sha256 in the
 * path (the Blossom convention, `https://server/<sha256>.ext`) is kept as `sha256`.
 * Returns an error message instead of media when the URL cannot be used.
 */
export function mediaFromUrl(input: string, section: 'photos' | 'videos'): VelvetMedia | string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return 'Enter a full link that starts with https://';
  }
  if (url.protocol !== 'https:') return 'Media links must start with https://';
  if (url.username || url.password) return 'Media links cannot include a username or password.';
  const filename = url.pathname.split('/').pop() ?? '';
  const extension = filename.includes('.') ? filename.split('.').pop()?.toLowerCase() ?? '' : '';
  const mime = MIME_BY_EXTENSION[extension];
  if (!mime) return 'Link must point to a file ending in .jpg, .png, .webp, .gif, .mp4, .webm, or .mov.';
  const isVideo = mime.startsWith('video/');
  if (section === 'photos' && isVideo) return 'Photos must be an image link. Use the Videos section for video.';
  if (section === 'videos' && !isVideo) return 'Videos must be a video link (.mp4, .webm, or .mov).';
  const hash = /^([0-9a-f]{64})(?:\.[a-z0-9]+)?$/i.exec(filename)?.[1];
  url.hash = '';
  return { url: url.toString(), mime, sha256: hash?.toLowerCase() };
}

/** Read a post's profile section. Anything unknown is treated as a regular post. */
export function sectionOf(event: NostrEvent): VelvetSection {
  const section = tagValue(event, 'section');
  return section === 'photos' || section === 'videos' ? section : 'posts';
}

/** Build the address of a post: `35421:<author>:<d>`. */
export function postAddressOf(event: NostrEvent): string {
  return `${VELVET_POST_KIND}:${event.pubkey}:${tagValue(event, 'd') ?? ''}`;
}

/**
 * Build a Velvet post from a kind 35421 event. Free posts are readable as-is.
 * Locked posts keep their ciphertext in `event.content` until a viewer holds the key.
 */
export function parseVelvetPost(event: NostrEvent): VelvetPost | undefined {
  if (!isVelvetPost(event)) return undefined;
  const access = tagValue(event, 'access') as VelvetPostAccess;
  const base = {
    event,
    id: tagValue(event, 'd') ?? event.id,
    title: tagValue(event, 'title') ?? '',
    access,
    section: sectionOf(event),
    createdAt: event.created_at,
    address: postAddressOf(event),
  };
  if (access === 'free') {
    return { ...base, body: event.content, media: mediaFromImeta(event) };
  }
  return { ...base, priceSats: Number(tagValue(event, 'price')) };
}

/**
 * Seal a locked post. Generates a content key, encrypts the payload with it,
 * and NIP-44 encrypts the key to the author so the author can recover it later.
 */
export async function sealLockedPost(
  signer: NostrSigner,
  authorPubkey: string,
  payload: LockedPayload,
): Promise<{ content: string; vault: string }> {
  if (!signer.nip44) throw new Error('Your signer does not support NIP-44 encryption.');
  const key = generateContentKey();
  const content = await encryptContent(key, JSON.stringify(payload));
  const vault = await signer.nip44.encrypt(authorPubkey, keyToBase64(key));
  return { content, vault };
}

/** Recover a post's content key from the author's vault. Returns undefined on failure. */
export async function openVault(signer: NostrSigner, authorPubkey: string, vault: string): Promise<string | undefined> {
  if (!signer.nip44) return undefined;
  try {
    return await signer.nip44.decrypt(authorPubkey, vault);
  } catch {
    return undefined;
  }
}

/** Decrypt a locked post's payload with its content key. Returns undefined if the key is wrong. */
export async function openLockedContent(keyBase64: string, content: string): Promise<LockedPayload | undefined> {
  const plaintext = await decryptContent(keyBase64, content);
  return plaintext === undefined ? undefined : parseLockedPayload(plaintext);
}

/** Build the tags for a Velvet post. Free posts carry public imeta; locked posts carry a price. */
export function buildVelvetPostTags(options: {
  id: string;
  title: string;
  access: VelvetPostAccess;
  priceSats?: number;
  media?: VelvetMedia[];
  section?: VelvetSection;
}): string[][] {
  const tags: string[][] = [
    ['d', options.id],
    ['content-warning', 'NSFW: adult content'],
    ['client', 'Velvet'],
    ...(options.title ? [['title', options.title]] : []),
    ['access', options.access],
    ...(options.section && options.section !== 'posts' ? [['section', options.section]] : []),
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

/** True when a post's newest version is a removal marker. Velvet hides these posts. */
export function isRemovedPost(event: NostrEvent): boolean {
  return tagValue(event, 'removed') === 'true';
}

/**
 * Build a removal marker for a gallery item. It replaces the item's newest version
 * (same `d`, so the address is unchanged) with empty content and a `removed` tag.
 * Velvet stops showing the item. Older copies may still exist on other relays and clients.
 */
export function buildRemovalTags(options: { id: string; section: VelvetSection }): string[][] {
  return [
    ['d', options.id],
    ['access', 'free'],
    ['section', options.section],
    ['removed', 'true'],
    ['content-warning', 'NSFW: adult content'],
    ['client', 'Velvet'],
    ['alt', 'Velvet creator media removed from Velvet.'],
  ];
}

/** Build the tags for the author's private vault entry for a locked post. */
export function buildVaultTags(postId: string): string[][] {
  return [
    ['d', postId],
    ['client', 'Velvet'],
    ['alt', 'Velvet private key for a locked post. Readable only by its author.'],
  ];
}
