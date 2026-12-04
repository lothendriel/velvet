import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

/** Addressable Velvet creator post kind. Documented in NIP.md. */
export const VELVET_POST_KIND = 35421;

export type VelvetPostAccess = 'free' | 'locked';

export interface VelvetPost {
  event: NostrEvent;
  id: string;
  title: string;
  access: VelvetPostAccess;
  createdAt: number;
  /** Plaintext body. Undefined for locked posts the viewer cannot decrypt. */
  body?: string;
}

/** Read the first value of a tag by name. */
function tagValue(event: NostrEvent, name: string): string | undefined {
  return event.tags.find(([tagName]) => tagName === name)?.[1];
}

/** Returns true when an event is a well-formed Velvet creator post by its author. */
export function isVelvetPost(event: NostrEvent): boolean {
  if (event.kind !== VELVET_POST_KIND) return false;
  const d = tagValue(event, 'd');
  const access = tagValue(event, 'access');
  return Boolean(d) && (access === 'free' || access === 'locked');
}

/**
 * Build a Velvet post from a kind 35421 event. Free posts carry their body in
 * plaintext. Locked posts are NIP-44 ciphertext to the author, so the body is
 * only filled in when `decryptedBody` is provided by the author's signer.
 */
export function parseVelvetPost(event: NostrEvent, decryptedBody?: string): VelvetPost | undefined {
  if (!isVelvetPost(event)) return undefined;
  const access = tagValue(event, 'access') as VelvetPostAccess;
  return {
    event,
    id: tagValue(event, 'd') ?? event.id,
    title: tagValue(event, 'title') ?? '',
    access,
    createdAt: event.created_at,
    body: access === 'free' ? event.content : decryptedBody,
  };
}

/** Encrypt a locked post body to the author's own pubkey using the signer. */
export async function encryptLockedBody(signer: NostrSigner, authorPubkey: string, body: string): Promise<string> {
  if (!signer.nip44) throw new Error('Your signer does not support NIP-44 encryption.');
  return signer.nip44.encrypt(authorPubkey, body);
}

/** Decrypt a locked post body encrypted to the author's own pubkey. */
export async function decryptLockedBody(signer: NostrSigner, authorPubkey: string, ciphertext: string): Promise<string> {
  if (!signer.nip44) throw new Error('Your signer does not support NIP-44 encryption.');
  return signer.nip44.decrypt(authorPubkey, ciphertext);
}

/** Build the tags for a Velvet post. */
export function buildVelvetPostTags(options: { id: string; title: string; access: VelvetPostAccess }): string[][] {
  return [
    ['d', options.id],
    ...(options.title ? [['title', options.title]] : []),
    ['access', options.access],
    ['alt', options.access === 'free' ? 'Velvet creator post (free to view).' : 'Velvet creator post (locked, encrypted).'],
  ];
}
