import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, EyeOff, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useSeoMeta } from '@unhead/react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useVelvetHidden } from '@/hooks/useVelvetHidden';
import { Button } from '@/components/ui/button';
import {
  REPORT_REASON_LABELS,
  fetchReportQueue,
  takeModerationAction,
  type ModerationAction,
  type ModerationReport,
} from '@/lib/velvetModeration';

/** Moderator queue. The Worker enforces access. This page only shows the queue to a logged-in user. */
export function ModerationPage() {
  useSeoMeta({ title: 'Moderation — Velvet' });
  const { user } = useCurrentUser();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');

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
      setMessage(input.action === 'dismiss_report' ? 'Report dismissed.' : 'Saved.');
      await queryClient.invalidateQueries({ queryKey: ['velvet-moderation-queue'] });
      await queryClient.invalidateQueries({ queryKey: ['velvet-hidden'] });
    },
    onError: (error) => setMessage(error.message),
  });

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
          <Button variant="outline" disabled={act.isPending} onClick={() => act.mutate({ action: 'dismiss_report', reportId: report.id })}>Dismiss report</Button>
        </div>
      </li>
    );
  };

  return (
    <main className="profile-page velvet-app">
      <header className="profile-topbar">
        <Link className="profile-back" to="/"><ArrowLeft size={17} /> Velvet</Link>
        <span className="profile-top-brand">Moderation</span>
        <div className="profile-top-actions"><Link className="profile-home" to="/">Home</Link></div>
      </header>
      <div className="profile-content">
        <section className="profile-hero guidelines-hero">
          <span className="eyebrow"><ShieldCheck size={13} /> MODERATORS ONLY</span>
          <h1>Report queue</h1>
          <p>Open reports, newest first. Hiding removes a post or profile from Velvet’s feeds and directory. The original Nostr events are not deleted.</p>
        </section>
        {message && <p className="profile-action-error" role="status">{message}</p>}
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
