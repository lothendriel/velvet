/**
 * Velvet moderation API (Cloudflare Worker + D1).
 *
 * Every write is authenticated with a NIP-98 HTTP auth event (kind 27235) signed by
 * the user's Nostr key. The signature, the URL, the method, and the timestamp are
 * all checked here, so the caller's pubkey is trusted. Moderator access is a
 * list of pubkeys set in wrangler.jsonc (MODERATOR_PUBKEYS).
 */
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

/** The subset of Cloudflare's D1 API that this Worker uses. Declared here so no extra package is needed. */
interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}
interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

interface Env {
  DB: D1Database;
  /** Comma-separated hex pubkeys allowed to moderate. */
  MODERATOR_PUBKEYS: string;
  /** Allowed browser origin for CORS, e.g. https://velvet.example. Use * only for testing. */
  ALLOWED_ORIGIN?: string;
}

interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

const REPORT_REASONS = ['minors', 'non_consensual', 'illegal', 'harassment', 'spam', 'impersonation', 'other'] as const;
const ACTIONS = ['hide_post', 'unhide_post', 'hide_profile', 'unhide_profile', 'dismiss_report', 'delete_post'] as const;
/** Auth events must be fresh. This limits replay. */
const AUTH_WINDOW_SECONDS = 60;
const MAX_BODY_BYTES = 8_000;
const HEX64 = /^[0-9a-f]{64}$/;
const POST_ADDRESS = /^35421:([0-9a-f]{64}):.+$/;

function json(data: unknown, status = 200, origin = '*'): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'cache-control': 'no-store',
    },
  });
}

/**
 * Only the configured site origin may call the API from a browser. If ALLOWED_ORIGIN is unset, no
 * origin is allowed: the API fails closed rather than falling back to `*`. `*` is only used when set
 * explicitly, for testing.
 */
function corsOrigin(request: Request, env: Env): string {
  const allowed = env.ALLOWED_ORIGIN?.trim();
  if (!allowed) return 'null';
  if (allowed === '*') return '*';
  return request.headers.get('origin') === allowed ? allowed : 'null';
}

/** Verify a NostrEvent id and signature. */
function verifyEvent(event: NostrEvent): boolean {
  if (!HEX64.test(event.pubkey) || !/^[0-9a-f]{128}$/.test(event.sig)) return false;
  const serialized = JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]);
  const id = bytesToHex(sha256(new TextEncoder().encode(serialized)));
  if (id !== event.id) return false;
  try {
    return schnorr.verify(hexToBytes(event.sig), hexToBytes(event.id), hexToBytes(event.pubkey));
  } catch {
    return false;
  }
}

/**
 * Authenticate a request with a NIP-98 Authorization header
 * (`Nostr <base64 event>`). Returns the pubkey, or throws a 401 response.
 */
async function authenticate(request: Request, url: URL, bodyText: string): Promise<string> {
  const header = request.headers.get('authorization') ?? '';
  if (!header.startsWith('Nostr ')) throw json({ error: 'Sign in to continue.' }, 401);
  let event: unknown;
  try {
    event = JSON.parse(atob(header.slice(6).trim())) as unknown;
  } catch {
    throw json({ error: 'Invalid authorization.' }, 401);
  }
  // Check the shape before anything else, so a malformed event is a 401, not a server error.
  if (!isNostrEventShape(event)) throw json({ error: 'Invalid authorization.' }, 401);
  const now = Math.floor(Date.now() / 1000);
  const tag = (name: string) => event.tags.find(([n]) => n === name)?.[1];
  const fresh = Math.abs(now - event.created_at) <= AUTH_WINDOW_SECONDS;
  const matches = event.kind === 27235
    && tag('method') === request.method
    && tag('u') === url.toString();
  // A request with a body must be signed for that exact body. Otherwise a captured header could be
  // replayed with a different body inside the freshness window.
  const payloadOk = bodyText === ''
    ? true
    : tag('payload') === await sha256Hex(bodyText);
  if (!fresh || !matches || !payloadOk || !verifyEvent(event)) throw json({ error: 'Authorization failed. Sign in again.' }, 401);
  return event.pubkey;
}

/** Structural check for an auth event before any field is read. */
function isNostrEventShape(value: unknown): value is NostrEvent {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  return typeof e.id === 'string'
    && typeof e.pubkey === 'string'
    && typeof e.created_at === 'number'
    && typeof e.kind === 'number'
    && Array.isArray(e.tags)
    && e.tags.every((tag) => Array.isArray(tag) && tag.every((part) => typeof part === 'string'))
    && typeof e.content === 'string'
    && typeof e.sig === 'string';
}

async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(sha256(new TextEncoder().encode(text)));
}

function moderators(env: Env): Set<string> {
  return new Set((env.MODERATOR_PUBKEYS ?? '').split(',').map((value) => value.trim().toLowerCase()).filter((value) => HEX64.test(value)));
}

function randomId(): string {
  return bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
}

/** Read the request body as text, refusing anything over the size cap. */
async function readBody(request: Request): Promise<string> {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) throw json({ error: 'Request is too large.' }, 413);
  return text;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error('not an object');
    return data as Record<string, unknown>;
  } catch {
    throw json({ error: 'Invalid request body.' }, 400);
  }
}

/** Anyone signed in can file a report. */
async function createReport(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const reporter = await authenticate(request, url, bodyText);
  const body = parseJson(bodyText);
  const targetType = body.targetType;
  const targetRef = typeof body.targetRef === 'string' ? body.targetRef : '';
  const reason = body.reason;
  const details = typeof body.details === 'string' ? body.details.trim().slice(0, 1000) : '';
  if (targetType !== 'post' && targetType !== 'profile') return json({ error: 'Choose what to report.' }, 400, origin);
  if (typeof reason !== 'string' || !(REPORT_REASONS as readonly string[]).includes(reason)) return json({ error: 'Choose a reason.' }, 400, origin);

  let targetPubkey: string;
  if (targetType === 'post') {
    const match = POST_ADDRESS.exec(targetRef);
    if (!match) return json({ error: 'Invalid post.' }, 400, origin);
    targetPubkey = match[1];
  } else {
    if (!HEX64.test(targetRef)) return json({ error: 'Invalid profile.' }, 400, origin);
    targetPubkey = targetRef;
  }
  if (reporter === targetPubkey) return json({ error: 'You cannot report your own content.' }, 400, origin);

  // One open report per reporter and target, so one person cannot flood the queue.
  const existing = await env.DB.prepare('SELECT id FROM reports WHERE reporter = ? AND target_ref = ? AND status = ?')
    .bind(reporter, targetRef, 'open').first();
  if (existing) return json({ ok: true, duplicate: true }, 200, origin);

  await env.DB.prepare('INSERT INTO reports (id, reporter, target_type, target_pubkey, target_ref, reason, details, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(randomId(), reporter, targetType, targetPubkey, targetRef, reason, details, 'open', Math.floor(Date.now() / 1000))
    .run();
  return json({ ok: true }, 201, origin);
}

/** Moderator: list open reports, newest first. */
async function reportQueue(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const moderator = await authenticate(request, url, bodyText);
  if (!moderators(env).has(moderator)) return json({ error: 'Moderators only.' }, 403, origin);
  const rows = await env.DB.prepare('SELECT id, reporter, target_type, target_pubkey, target_ref, reason, details, status, created_at FROM reports WHERE status = ? ORDER BY created_at DESC LIMIT 200')
    .bind('open').all();
  return json({ reports: rows.results }, 200, origin);
}

/** Moderator: hide or unhide a post or profile, and close related reports. */
async function moderate(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const moderator = await authenticate(request, url, bodyText);
  if (!moderators(env).has(moderator)) return json({ error: 'Moderators only.' }, 403, origin);
  const body = parseJson(bodyText);
  const action = body.action;
  const targetRef = typeof body.targetRef === 'string' ? body.targetRef : '';
  const reportId = typeof body.reportId === 'string' ? body.reportId : null;
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  if (typeof action !== 'string' || !(ACTIONS as readonly string[]).includes(action)) return json({ error: 'Unknown action.' }, 400, origin);

  const isPostAction = action.endsWith('_post');
  const isDismiss = action === 'dismiss_report';
  if (isDismiss) {
    if (!reportId) return json({ error: 'Choose a report.' }, 400, origin);
  } else if (isPostAction ? !POST_ADDRESS.test(targetRef) : !HEX64.test(targetRef)) {
    return json({ error: 'Invalid target.' }, 400, origin);
  }

  // A permanently deleted post can never be restored. Refuse to unhide it.
  if (action === 'unhide_post' || action === 'unhide_profile') {
    const existing = await env.DB.prepare('SELECT deleted FROM hidden WHERE target_ref = ?').bind(targetRef).first<{ deleted: number }>();
    if (existing?.deleted) return json({ error: 'This post was permanently deleted and cannot be restored.' }, 409, origin);
  }

  const now = Math.floor(Date.now() / 1000);
  const statements: D1PreparedStatement[] = [];
  statements.push(env.DB.prepare('INSERT INTO actions (id, moderator, action, target_ref, report_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(randomId(), moderator, action, isDismiss ? (targetRef || '') : targetRef, reportId, note, now));

  if (action === 'hide_post' || action === 'hide_profile') {
    statements.push(env.DB.prepare('INSERT INTO hidden (target_ref, target_type, hidden_by, reason, created_at, deleted) VALUES (?, ?, ?, ?, ?, 0) ON CONFLICT(target_ref) DO UPDATE SET hidden_by = excluded.hidden_by, reason = excluded.reason, created_at = excluded.created_at WHERE hidden.deleted = 0')
      .bind(targetRef, isPostAction ? 'post' : 'profile', moderator, note, now));
  } else if (action === 'delete_post') {
    // Deleted posts stay hidden from every feed, and the deleted flag blocks any later unhide.
    statements.push(env.DB.prepare('INSERT INTO hidden (target_ref, target_type, hidden_by, reason, created_at, deleted) VALUES (?, ?, ?, ?, ?, 1) ON CONFLICT(target_ref) DO UPDATE SET deleted = 1, hidden_by = excluded.hidden_by, reason = excluded.reason, created_at = excluded.created_at')
      .bind(targetRef, 'post', moderator, note, now));
  } else if (action === 'unhide_post' || action === 'unhide_profile') {
    statements.push(env.DB.prepare('DELETE FROM hidden WHERE target_ref = ? AND deleted = 0').bind(targetRef));
  }

  if (reportId) {
    statements.push(env.DB.prepare('UPDATE reports SET status = ? WHERE id = ? AND status = ?')
      .bind(isDismiss ? 'dismissed' : 'actioned', reportId, 'open'));
  }
  // Closing every open report for the same target when a post or profile is hidden or deleted.
  if (action === 'hide_post' || action === 'hide_profile' || action === 'delete_post') {
    statements.push(env.DB.prepare('UPDATE reports SET status = ? WHERE target_ref = ? AND status = ?').bind('actioned', targetRef, 'open'));
  }

  await env.DB.batch(statements);
  return json({ ok: true }, 200, origin);
}

/** Signed-in: the caller's own creator application status. */
async function myApplication(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const pubkey = await authenticate(request, url, bodyText);
  const row = await env.DB.prepare('SELECT status FROM creator_applications WHERE pubkey = ?').bind(pubkey).first<{ status: string }>();
  return json({ status: row?.status ?? 'none' }, 200, origin);
}

/** Signed-in: apply to be a creator. Re-applying after a rejection puts the application back to pending. */
async function applyAsCreator(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const pubkey = await authenticate(request, url, bodyText);
  const row = await env.DB.prepare('SELECT status FROM creator_applications WHERE pubkey = ?').bind(pubkey).first<{ status: string }>();
  if (row?.status === 'approved') return json({ status: 'approved' }, 200, origin);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare('INSERT INTO creator_applications (pubkey, status, decided_by, note, updated_at) VALUES (?, ?, NULL, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET status = excluded.status, decided_by = NULL, note = \'\', updated_at = excluded.updated_at')
    .bind(pubkey, 'pending', '', now).run();
  return json({ status: 'pending' }, 201, origin);
}

/** Signed-in: withdraw your own creator approval (opt out). Stored as rejected, with a note, and logged. */
async function withdrawCreator(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const pubkey = await authenticate(request, url, bodyText);
  const row = await env.DB.prepare('SELECT status FROM creator_applications WHERE pubkey = ?').bind(pubkey).first<{ status: string }>();
  // Nothing to withdraw: the account is not approved or pending. Report the current state.
  if (!row || row.status === 'rejected') return json({ status: row?.status ?? 'none' }, 200, origin);
  const now = Math.floor(Date.now() / 1000);
  const note = 'Withdrawn by creator';
  await env.DB.batch([
    env.DB.prepare('UPDATE creator_applications SET status = ?, decided_by = NULL, note = ?, updated_at = ? WHERE pubkey = ?')
      .bind('rejected', note, now, pubkey),
    env.DB.prepare('INSERT INTO actions (id, moderator, action, target_ref, report_id, note, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)')
      .bind(randomId(), pubkey, 'reject_creator', pubkey, note, now),
  ]);
  return json({ status: 'rejected' }, 200, origin);
}

/** Moderator: pending creator applications, oldest first. */
async function applicationQueue(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const moderator = await authenticate(request, url, bodyText);
  if (!moderators(env).has(moderator)) return json({ error: 'Moderators only.' }, 403, origin);
  const rows = await env.DB.prepare('SELECT pubkey, status, updated_at FROM creator_applications WHERE status = ? ORDER BY updated_at ASC LIMIT 200')
    .bind('pending').all();
  return json({ applications: rows.results }, 200, origin);
}

/** Moderator: approve or reject a creator application. Recorded in the audit log. */
async function decideApplication(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const moderator = await authenticate(request, url, bodyText);
  if (!moderators(env).has(moderator)) return json({ error: 'Moderators only.' }, 403, origin);
  const body = parseJson(bodyText);
  const pubkey = typeof body.pubkey === 'string' ? body.pubkey : '';
  const decision = body.decision;
  if (!HEX64.test(pubkey)) return json({ error: 'Invalid creator.' }, 400, origin);
  // 'revoked' removes an existing approval. It is stored as rejected, and logged as a revocation.
  if (decision !== 'approved' && decision !== 'rejected' && decision !== 'revoked') return json({ error: 'Choose approve, reject, or revoke.' }, 400, origin);
  const status = decision === 'revoked' ? 'rejected' : decision;
  const note = decision === 'revoked' ? 'Approval revoked' : '';
  const action = decision === 'approved' ? 'approve_creator' : 'reject_creator';
  const now = Math.floor(Date.now() / 1000);
  // Upsert, so a moderator can approve or reject an account that has not applied (for example, by npub).
  await env.DB.batch([
    env.DB.prepare('INSERT INTO creator_applications (pubkey, status, decided_by, note, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(pubkey) DO UPDATE SET status = excluded.status, decided_by = excluded.decided_by, note = excluded.note, updated_at = excluded.updated_at')
      .bind(pubkey, status, moderator, note, now),
    env.DB.prepare('INSERT INTO actions (id, moderator, action, target_ref, report_id, note, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?)')
      .bind(randomId(), moderator, action, pubkey, note, now),
  ]);
  return json({ ok: true }, 200, origin);
}

/** Moderator: every hidden post and profile, most recent first, so hides can be reversed. */
async function hiddenQueue(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const moderator = await authenticate(request, url, bodyText);
  if (!moderators(env).has(moderator)) return json({ error: 'Moderators only.' }, 403, origin);
  // Permanently deleted items are excluded, since they cannot be restored.
  const rows = await env.DB.prepare('SELECT target_ref, target_type, hidden_by, reason, created_at FROM hidden WHERE deleted = 0 ORDER BY created_at DESC LIMIT 500').all();
  return json({ hidden: rows.results }, 200, origin);
}

/** Moderator: approved creators, most recently approved first, so approvals can be revoked. */
async function approvedQueue(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const moderator = await authenticate(request, url, bodyText);
  if (!moderators(env).has(moderator)) return json({ error: 'Moderators only.' }, 403, origin);
  const rows = await env.DB.prepare('SELECT pubkey, status, updated_at FROM creator_applications WHERE status = ? ORDER BY updated_at DESC LIMIT 500')
    .bind('approved').all();
  return json({ creators: rows.results }, 200, origin);
}

/** Public: approved creator pubkeys. The directory only lists these. */
async function approvedCreators(env: Env, origin: string): Promise<Response> {
  const rows = await env.DB.prepare('SELECT pubkey FROM creator_applications WHERE status = ?').bind('approved').all<{ pubkey: string }>();
  return new Response(JSON.stringify({ pubkeys: rows.results.map((row) => row.pubkey) }), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin,
      'cache-control': 'public, max-age=60',
    },
  });
}

/** Signed-in: whether the caller is a moderator. Used to show moderator-only links. */
async function moderatorStatus(request: Request, env: Env, origin: string, url: URL, bodyText: string): Promise<Response> {
  const pubkey = await authenticate(request, url, bodyText);
  return json({ moderator: moderators(env).has(pubkey) }, 200, origin);
}

/** Public: what Velvet should hide. Cached briefly at the edge. */
async function hiddenList(env: Env, origin: string): Promise<Response> {
  const rows = await env.DB.prepare('SELECT target_ref, target_type FROM hidden').all<{ target_ref: string; target_type: string }>();
  const posts = rows.results.filter((row) => row.target_type === 'post').map((row) => row.target_ref);
  const profiles = rows.results.filter((row) => row.target_type === 'profile').map((row) => row.target_ref);
  return new Response(JSON.stringify({ posts, profiles }), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin,
      'cache-control': 'public, max-age=60',
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = corsOrigin(request, env);
    if (request.method === 'OPTIONS') return json({}, 204, origin);

    try {
      // Read the body once, with a size cap, so every handler authenticates against the same bytes.
      // GET requests have no body, so their text is empty.
      const bodyText = request.method === 'GET' ? '' : await readBody(request);
      if (url.pathname === '/api/reports' && request.method === 'POST') return await createReport(request, env, origin, url, bodyText);
      if (url.pathname === '/api/moderation/queue' && request.method === 'GET') return await reportQueue(request, env, origin, url, bodyText);
      if (url.pathname === '/api/moderation/actions' && request.method === 'POST') return await moderate(request, env, origin, url, bodyText);
      if (url.pathname === '/api/hidden' && request.method === 'GET') return await hiddenList(env, origin);
      if (url.pathname === '/api/moderation/status' && request.method === 'GET') return await moderatorStatus(request, env, origin, url, bodyText);
      if (url.pathname === '/api/creators/application' && request.method === 'GET') return await myApplication(request, env, origin, url, bodyText);
      if (url.pathname === '/api/creators/application' && request.method === 'POST') return await applyAsCreator(request, env, origin, url, bodyText);
      if (url.pathname === '/api/creators/withdraw' && request.method === 'POST') return await withdrawCreator(request, env, origin, url, bodyText);
      if (url.pathname === '/api/creators/approved' && request.method === 'GET') return await approvedCreators(env, origin);
      if (url.pathname === '/api/moderation/applications' && request.method === 'GET') return await applicationQueue(request, env, origin, url, bodyText);
      if (url.pathname === '/api/moderation/applications' && request.method === 'POST') return await decideApplication(request, env, origin, url, bodyText);
      if (url.pathname === '/api/moderation/approved' && request.method === 'GET') return await approvedQueue(request, env, origin, url, bodyText);
      if (url.pathname === '/api/moderation/hidden' && request.method === 'GET') return await hiddenQueue(request, env, origin, url, bodyText);
      return json({ error: 'Not found.' }, 404, origin);
    } catch (error) {
      // A thrown Response is an intentional error (auth, validation).
      if (error instanceof Response) return error;
      console.error(error);
      return json({ error: 'Something went wrong. Try again.' }, 500, origin);
    }
  },
};
