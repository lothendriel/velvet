import type { NostrEvent, NostrSigner } from '@nostrify/nostrify';

/**
 * Base URL of the moderation API (the Cloudflare Worker). Leave empty to use the
 * same origin as the site, which is how the Worker is deployed with the app.
 */
export const MODERATION_API = (import.meta.env.VITE_MODERATION_API as string | undefined)?.replace(/\/$/, '') ?? '';

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  minors: 'Involves minors',
  non_consensual: 'Non-consensual content',
  illegal: 'Illegal content',
  harassment: 'Harassment or threats',
  spam: 'Spam or scam',
  impersonation: 'Impersonation',
  other: 'Something else',
};

export type ReportReason = 'minors' | 'non_consensual' | 'illegal' | 'harassment' | 'spam' | 'impersonation' | 'other';

export interface ModerationReport {
  id: string;
  reporter: string;
  target_type: 'post' | 'profile';
  target_pubkey: string;
  target_ref: string;
  reason: ReportReason;
  details: string;
  status: 'open' | 'actioned' | 'dismissed';
  created_at: number;
}

/** SHA-256 of a string as lowercase hex. Used to bind a signed auth event to its request body. */
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Build a NIP-98 HTTP auth header for a request. The signer signs an event that names the method,
 * the full URL, and, when there is a body, a `payload` tag with the body's SHA-256. The Worker checks
 * all of these, so a captured header cannot be replayed with a different body.
 */
export async function authHeader(signer: NostrSigner, method: string, url: string, bodyText?: string): Promise<string> {
  const tags: string[][] = [['u', url], ['method', method]];
  if (bodyText !== undefined) tags.push(['payload', await sha256Hex(bodyText)]);
  const event = await signer.signEvent({
    kind: 27235,
    content: '',
    tags,
    created_at: Math.floor(Date.now() / 1000),
  } as Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>);
  return `Nostr ${btoa(JSON.stringify(event))}`;
}

async function request<T>(signer: NostrSigner | undefined, method: 'GET' | 'POST', path: string, body?: unknown, init?: { cache?: RequestCache }): Promise<T> {
  // The Worker compares the signed `u` tag with its full request URL, so sign the absolute URL.
  const url = new URL(`${MODERATION_API}${path}`, window.location.origin).toString();
  const headers: Record<string, string> = {};
  const bodyText = body === undefined ? undefined : JSON.stringify(body);
  if (signer) headers.authorization = await authHeader(signer, method, url, bodyText);
  if (bodyText !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: bodyText, cache: init?.cache });
  const data: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof data === 'object' && data !== null && 'error' in data && typeof data.error === 'string' ? data.error : 'Request failed. Try again.';
    throw new Error(message);
  }
  return data as T;
}

/** Public list of hidden posts and profiles. Velvet filters these out of its feeds. */
export function fetchHidden(): Promise<{ posts: string[]; profiles: string[] }> {
  return request(undefined, 'GET', '/api/hidden');
}

export function submitReport(signer: NostrSigner, input: { targetType: 'post' | 'profile'; targetRef: string; reason: ReportReason; details: string }) {
  return request<{ ok: boolean; duplicate?: boolean }>(signer, 'POST', '/api/reports', input);
}

export type CreatorStatus = 'none' | 'pending' | 'approved' | 'rejected';

export interface CreatorApplication {
  pubkey: string;
  status: 'pending' | 'approved' | 'rejected';
  updated_at: number;
}

/** Public list of approved creator pubkeys. The directory only shows these. */
export function fetchApprovedCreators(): Promise<{ pubkeys: string[] }> {
  // The Worker sends max-age=60, so the browser would otherwise keep serving the pre-opt-out list.
  return request(undefined, 'GET', '/api/creators/approved', undefined, { cache: 'no-store' });
}

export function fetchMyApplication(signer: NostrSigner): Promise<{ status: CreatorStatus }> {
  return request(signer, 'GET', '/api/creators/application');
}

export function applyAsCreator(signer: NostrSigner): Promise<{ status: CreatorStatus }> {
  return request(signer, 'POST', '/api/creators/application', {});
}

/** Creator: withdraw your own approval. The Velvet API drops the creator layout and directory listing. */
export function withdrawCreator(signer: NostrSigner): Promise<{ status: CreatorStatus }> {
  return request(signer, 'POST', '/api/creators/withdraw', {});
}

export function fetchApplicationQueue(signer: NostrSigner): Promise<{ applications: CreatorApplication[] }> {
  return request(signer, 'GET', '/api/moderation/applications');
}

export type CreatorDecision = 'approved' | 'rejected' | 'revoked';

export function decideApplication(signer: NostrSigner, input: { pubkey: string; decision: CreatorDecision }) {
  return request<{ ok: boolean }>(signer, 'POST', '/api/moderation/applications', input);
}

/** Moderator: currently approved creators, for revoking. */
export function fetchApprovedQueue(signer: NostrSigner): Promise<{ creators: { pubkey: string; updated_at: number }[] }> {
  return request(signer, 'GET', '/api/moderation/approved');
}

export interface HiddenItem {
  target_ref: string;
  target_type: 'post' | 'profile';
  hidden_by: string;
  reason: string;
  created_at: number;
}

/** Moderator: every hidden post and profile, including items with no open report. */
export function fetchHiddenQueue(signer: NostrSigner): Promise<{ hidden: HiddenItem[] }> {
  return request(signer, 'GET', '/api/moderation/hidden');
}

/** Whether the signed-in account is a Velvet moderator. The Worker decides, not the browser. */
export function fetchModeratorStatus(signer: NostrSigner): Promise<{ moderator: boolean }> {
  return request(signer, 'GET', '/api/moderation/status');
}

export function fetchReportQueue(signer: NostrSigner): Promise<{ reports: ModerationReport[] }> {
  return request(signer, 'GET', '/api/moderation/queue');
}

export type ModerationAction = 'hide_post' | 'unhide_post' | 'hide_profile' | 'unhide_profile' | 'dismiss_report' | 'delete_post';

export function takeModerationAction(signer: NostrSigner, input: { action: ModerationAction; targetRef?: string; reportId?: string; note?: string }) {
  return request<{ ok: boolean }>(signer, 'POST', '/api/moderation/actions', input);
}
