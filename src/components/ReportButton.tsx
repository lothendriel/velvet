import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Flag } from 'lucide-react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { REPORT_REASON_LABELS, submitReport, type ReportReason } from '@/lib/velvetModeration';

interface ReportButtonProps {
  targetType: 'post' | 'profile';
  /** Post address (35421:<pubkey>:<d>) or the creator's pubkey. */
  targetRef: string;
  className?: string;
}

/** Lets a signed-in user report a post or profile to Velvet moderators. */
export function ReportButton({ targetType, targetRef, className }: ReportButtonProps) {
  const { user } = useCurrentUser();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<ReportReason | ''>('');
  const [details, setDetails] = useState('');
  const [done, setDone] = useState(false);

  const mutation = useMutation({
    mutationFn: () => {
      if (!user) throw new Error('Sign in to report.');
      if (!reason) throw new Error('Choose a reason.');
      return submitReport(user.signer, { targetType, targetRef, reason, details });
    },
    onSuccess: () => setDone(true),
  });

  if (!user) return null;

  const noun = targetType === 'post' ? 'post' : 'profile';

  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); if (!next) { setDone(false); mutation.reset(); } }}>
      <DialogTrigger asChild>
        <button type="button" className={className ?? 'velvet-action'} aria-label={`Report this ${noun}`}>
          <Flag size={14} /> Report
        </button>
      </DialogTrigger>
      <DialogContent>
        {done ? (
          <>
            <DialogHeader>
              <DialogTitle>Thanks, report received</DialogTitle>
              <DialogDescription>Velvet moderators will review it. We may hide content that breaks the guidelines.</DialogDescription>
            </DialogHeader>
            <DialogFooter><Button onClick={() => setOpen(false)}>Close</Button></DialogFooter>
          </>
        ) : (
          <form onSubmit={(event) => { event.preventDefault(); mutation.mutate(); }}>
            <DialogHeader>
              <DialogTitle>Report this {noun}</DialogTitle>
              <DialogDescription>Reports go to Velvet moderators. They are not shown publicly.</DialogDescription>
            </DialogHeader>
            <fieldset className="velvet-report-reasons">
              <legend>Reason</legend>
              {(Object.keys(REPORT_REASON_LABELS) as ReportReason[]).map((value) => (
                <label key={value} className="velvet-report-option">
                  <input type="radio" name="report-reason" value={value} checked={reason === value} onChange={() => setReason(value)} />
                  {REPORT_REASON_LABELS[value]}
                </label>
              ))}
            </fieldset>
            <label className="velvet-field">
              <span>Details <small>(optional)</small></span>
              <textarea value={details} maxLength={1000} rows={3} onChange={(event) => setDetails(event.target.value)} />
            </label>
            {mutation.isError && <p className="error-message" role="alert">{mutation.error.message}</p>}
            <DialogFooter>
              <Button type="submit" disabled={!reason || mutation.isPending}>{mutation.isPending ? 'Sending…' : 'Send report'}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
