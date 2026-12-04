import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, ShieldCheck, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useVelvetHidden } from '@/hooks/useVelvetHidden';
import { Button } from '@/components/ui/button';
import { nip19 } from 'nostr-tools';
import {
  REPORT_REASON_LABELS,
  decideApplication,
  fetchApplicationQueue,
  fetchApprovedQueue,
  fetchHiddenQueue,
  type CreatorDecision,
  type HiddenItem,
  fetchReportQueue,
  takeModerationAction,
  type ModerationAction,
  type ModerationReport,
} from '@/lib/velvetModeration';

/** Decode an npub to a 64-char hex pubkey. Returns undefined for anything else. */
function parseNpub(value: string): string | undefined {
  try {
    const decoded = nip19.decode(value.trim());
    return decoded.type === 'npub' ? decoded.data : undefined;
  } catch {
    return undefined;
  }
}

/** Moderator queue. The Worker enforces access. This page only shows the queue to a logged-in user. */
export function ModerationPage() {
  useSeoMeta({ title: 'Moderation — Velvet' });
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');
  const [npubInput, setNpubInput] = useState('');

  const queueQuery = useQuery({
    queryKey: ['velvet-moderation-queue', user?.pubkey ?? ''],
    queryFn: () => {
      if (!user) throw new Error('Sign in to moderate.');
      return fetchReportQueue(user.signer);
    },
    enabled: Boolean(user),
    retry: false,
  });
  const hidden = useVelvetHidden();

  const act = useMutation({
    mutationFn: (input: { action: ModerationAction; targetRef?: string; reportId?: string }) => {
      if (!user) throw new Error('Sign in to moderate.');
      return takeModerationAction(user.signer, input);
    },
    onSuccess: async (_data, input) => {
      setMessage(input.action === 'dismiss_report' ? 'Report dismissed.' : input.action === 'delete_post' ? 'Post removed from Velvet. It cannot be restored here. The Nostr event is still on relays.' : input.action.startsWith('unhide') ? 'Restored.' : 'Saved.');
      await queryClient.invalidateQueries({ queryKey: ['velvet-moderation-queue'] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-moderation-hidden'] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-hidden'] });
    },
    onError: (error) => setMessage(error.message),
  });

  const applicationsQuery = useQuery({
    queryKey: ['velvet-moderation-applications', user?.pubkey ?? ''],
    queryFn: () => {
      if (!user) throw new Error('Sign in to moderate.');
      return fetchApplicationQueue(user.signer);
    },
    enabled: Boolean(user),
    retry: false,
  });

  const approvedQuery = useQuery({
    queryKey: ['velvet-moderation-approved', user?.pubkey ?? ''],
    queryFn: () => {
      if (!user) throw new Error('Sign in to moderate.');
      return fetchApprovedQueue(user.signer);
    },
    enabled: Boolean(user),
    retry: false,
  });

  const hiddenQuery = useQuery({
    queryKey: ['velvet-moderation-hidden', user?.pubkey ?? ''],
    queryFn: () => {
      if (!user) throw new Error('Sign in to moderate.');
      return fetchHiddenQueue(user.signer);
    },
    enabled: Boolean(user),
    retry: false,
  });

  const decide = useMutation({
    mutationFn: (input: { pubkey: string; decision: CreatorDecision }) => {
      if (!user) throw new Error('Sign in to moderate.');
      return decideApplication(user.signer, input);
    },
    onSuccess: async (_data, input) => {
      setMessage(input.decision === 'approved' ? 'Creator approved.' : input.decision === 'revoked' ? 'Approval revoked.' : 'Application rejected.');
      await queryClient.invalidateQueries({ queryKey: ['velvet-moderation-applications'] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-moderation-approved'] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-approved-creators'] });
    },
    onError: (error) => setMessage(error.message),
  });

  // Removing from Velvet cannot be undone here, so it always asks first. Velvet cannot delete the
  // Nostr event itself: it stays on relays and in other apps.
  const confirmDelete = (targetRef: string, reportId?: string) => {
    if (!window.confirm('Remove this post from Velvet? It will stay hidden from Velvet and cannot be restored from here. The Nostr event itself is not deleted and remains on relays and in other apps.')) return;
    act.mutate({ action: 'delete_post', targetRef, reportId });
  };

  const isHiddenPost = (ref: string) => hidden.data?.posts.has(ref) ?? false;
  const isHiddenProfile = (pubkey: string) => hidden.data?.profiles.has(pubkey) ?? false;

  const renderReport = (report: ModerationReport) => {
    const isPost = report.target_type === 'post';
    const targetHidden = isPost ? isHiddenPost(report.target_ref) : isHiddenProfile(report.target_pubkey);
    const hideAction: ModerationAction = isPost ? 'hide_post' : 'hide_profile';
    const unhideAction: ModerationAction = isPost ? 'unhide_post' : 'unhide_profile';
    return (
      <li key={report.id} className="moderation-item">
        <div className="moderation-item-head">
          <span className="velvet-post-badge">{isPost ? 'Post' : 'Profile'}</span>
          <strong>{REPORT_REASON_LABELS[report.reason]}</strong>
          <span className="eyebrow">{new Date(report.created_at * 1000).toLocaleString()}</span>
        </div>
        <p className="moderation-target">{report.target_ref}</p>
        {report.details && <p className="moderation-details">“{report.details}”</p>}
        <div className="moderation-actions">
          {targetHidden ? (
            <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ action: unhideAction, targetRef: report.target_ref, reportId: report.id })}>Unhide and close report</Button>
          ) : (
            <Button disabled={act.isPending} onClick={() => act.mutate({ action: hideAction, targetRef: report.target_ref, reportId: report.id })}><EyeOff size={14} /> Hide {isPost ? 'post' : 'profile'}</Button>
          )}
          {isPost && (
            <Button variant="destructive" disabled={act.isPending} onClick={() => confirmDelete(report.target_ref, report.id)}><Trash2 size={14} /> Remove from Velvet</Button>
          )}
          <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ action: 'dismiss_report', reportId: report.id })}>Dismiss report</Button>
        </div>
      </li>
    );
  };

  return (
    <main className="profile-page">
      <div className="profile-content">
        <section className="profile-hero guidelines-hero">
          <span className="eyebrow"><ShieldCheck size={13} /> MODERATORS ONLY</span>
          <h1>Report queue</h1>
          <p>Open reports, newest first. Hiding removes a post or profile from Velvet’s feeds and directory. Velvet cannot delete Nostr events: the original events stay on relays and in other apps.</p>
        </section>
        {message && <p className="profile-action-error" role="status">{message}</p>}
        <section className="profile-hero guidelines-hero moderation-section" aria-labelledby="hidden-items-title">
          <span className="eyebrow">HIDDEN ITEMS</span>
          <h2 id="hidden-items-title">Hidden posts and profiles</h2>
          <p>Everything currently hidden from Velvet, including items whose reports were already closed. Restoring an item brings it back to the feeds and directory.</p>
        </section>
        {!user ? null : hiddenQuery.isPending ? (
          <div className="profile-card-skeleton" />
        ) : hiddenQuery.isError ? (
          <div className="profile-empty"><strong>Couldn’t load hidden items</strong><span>{hiddenQuery.error.message}</span></div>
        ) : hiddenQuery.data.hidden.length === 0 ? (
          <div className="profile-empty"><strong>Nothing is hidden</strong><span>Hidden posts and profiles appear here.</span></div>
        ) : (
          <ul className="moderation-list">
            {hiddenQuery.data.hidden.map((item: HiddenItem) => {
              const isPost = item.target_type === 'post';
              const unhideAction: ModerationAction = isPost ? 'unhide_post' : 'unhide_profile';
              return (
                <li key={`${item.target_type}:${item.target_ref}`} className="moderation-item">
                  <div className="moderation-item-head">
                    <strong>{isPost ? 'Hidden post' : 'Hidden profile'}</strong>
                    <span className="eyebrow">{new Date(item.created_at * 1000).toLocaleString()}</span>
                  </div>
                  <p className="moderation-target">{item.target_ref}</p>
                  {item.reason && <p className="moderation-details">{item.reason}</p>}
                  <div className="moderation-actions">
                    <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ action: unhideAction, targetRef: item.target_ref })}>Unhide</Button>
                    {isPost && <Button variant="destructive" disabled={act.isPending} onClick={() => confirmDelete(item.target_ref)}><Trash2 size={14} /> Remove from Velvet</Button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <section className="profile-hero guidelines-hero moderation-section">
          <span className="eyebrow">CREATOR APPLICATIONS</span>
          <h2>Pending creators</h2>
          <p>Approve only accounts you have reviewed. Approved creators get the creator layout and appear in the directory.</p>
        </section>
        <form
          className="velvet-npub-form"
          onSubmit={(event) => {
            event.preventDefault();
            const pubkey = parseNpub(npubInput);
            if (!pubkey) {
              setMessage('Enter a valid npub (starts with npub1).');
              return;
            }
            setMessage('');
            decide.mutate({ pubkey, decision: 'approved' }, { onSuccess: () => setNpubInput('') });
          }}
        >
          <label className="velvet-field">
            <span>Approve or reject by npub</span>
            <input
              value={npubInput}
              onChange={(event) => setNpubInput(event.target.value.trim())}
              placeholder="npub1…"
              aria-invalid={Boolean(npubInput) && !parseNpub(npubInput)}
              aria-describedby="npub-help"
              autoComplete="off"
            />
            <small id="npub-help">Use this for an account that has not applied. The creator layout appears on its profile after a page refresh.</small>
          </label>
          <div className="moderation-actions">
            <Button type="submit" disabled={!npubInput || decide.isPending}>Approve</Button>
            <Button
              type="button"
              variant="outline"
              disabled={!npubInput || decide.isPending}
              onClick={() => {
                const pubkey = parseNpub(npubInput);
                if (!pubkey) {
                  setMessage('Enter a valid npub (starts with npub1).');
                  return;
                }
                setMessage('');
                decide.mutate({ pubkey, decision: 'rejected' }, { onSuccess: () => setNpubInput('') });
              }}
            >
              Reject
            </Button>
          </div>
        </form>
        {!user ? null : applicationsQuery.isPending ? (
          <div className="profile-card-skeleton" />
        ) : applicationsQuery.isError ? (
          <div className="profile-empty"><strong>Could not load applications</strong><span>{applicationsQuery.error.message}</span></div>
        ) : applicationsQuery.data.applications.length === 0 ? (
          <div className="profile-empty"><strong>No pending applications</strong><span>New creator applications will appear here.</span></div>
        ) : (
          <ul className="moderation-list">
            {applicationsQuery.data.applications.map((application) => (
              <li key={application.pubkey} className="moderation-item">
                <div className="moderation-item-head">
                  <span className="velvet-post-badge">Creator</span>
                  <span className="eyebrow">Applied {new Date(application.updated_at * 1000).toLocaleString()}</span>
                </div>
                <p className="moderation-target">{nip19.npubEncode(application.pubkey)}</p>
                <div className="moderation-actions">
                  <Link className="secondary-button" to={`/${nip19.npubEncode(application.pubkey)}`}>View profile</Link>
                  <Button disabled={decide.isPending} onClick={() => decide.mutate({ pubkey: application.pubkey, decision: 'approved' })}>Approve</Button>
                  <Button variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ pubkey: application.pubkey, decision: 'rejected' })}>Reject</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <section className="profile-hero guidelines-hero moderation-section">
          <span className="eyebrow">APPROVED CREATORS</span>
          <h2>Current creators</h2>
          <p>Revoking removes the creator layout and directory listing. The creator can apply again later.</p>
        </section>
        {!user ? null : approvedQuery.isPending ? (
          <div className="profile-card-skeleton" />
        ) : approvedQuery.isError ? (
          <div className="profile-empty"><strong>Could not load approved creators</strong><span>{approvedQuery.error.message}</span></div>
        ) : approvedQuery.data.creators.length === 0 ? (
          <div className="profile-empty"><strong>No approved creators</strong><span>Approved creators will appear here.</span></div>
        ) : (
          <ul className="moderation-list">
            {approvedQuery.data.creators.map((creator) => (
              <li key={creator.pubkey} className="moderation-item">
                <div className="moderation-item-head">
                  <span className="velvet-post-badge">Approved</span>
                  <span className="eyebrow">Since {new Date(creator.updated_at * 1000).toLocaleString()}</span>
                </div>
                <p className="moderation-target">{nip19.npubEncode(creator.pubkey)}</p>
                <div className="moderation-actions">
                  <Link className="secondary-button" to={`/${nip19.npubEncode(creator.pubkey)}`}>View profile</Link>
                  <Button variant="outline" disabled={decide.isPending} onClick={() => { if (window.confirm('Revoke approval for this creator? Their creator layout and directory listing will be removed.')) decide.mutate({ pubkey: creator.pubkey, decision: 'revoked' }); }}>Revoke approval</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {!user ? (
          <div className="profile-empty"><strong>Sign in to view the queue.</strong></div>
        ) : queueQuery.isPending ? (
          <div className="profile-card-skeleton" />
        ) : queueQuery.isError ? (
          <div className="profile-empty"><strong>Moderators only</strong><span>{queueQuery.error.message}</span></div>
        ) : queueQuery.data.reports.length === 0 ? (
          <div className="profile-empty"><strong>No open reports</strong><span>New reports will appear here.</span></div>
        ) : (
          <ul className="moderation-list">{queueQuery.data.reports.map(renderReport)}</ul>
        )}
      </div>
    </main>
  );
}
