import { useState } from 'react';
import { Heart, Loader2, Copy, Check } from 'lucide-react';
import QRCode from 'qrcode';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useWallet } from '@/hooks/useWallet';
import { useToast } from '@/hooks/useToast';
import { useNostr } from '@nostrify/react';
import { prepareProfileInvoice, payWithWebLN } from '@/lib/velvetPayment';
import { fetchCreatorLightning } from '@/lib/velvetPayment';
import { useAppContext } from '@/hooks/useAppContext';
import { applyVelvetOverrides } from '@/lib/velvetRelays';
import { MAX_TIP_SATS } from '@/lib/velvetMessages';

/**
 * Tip a creator. A plain NIP-57 zap to the creator's profile. It has no post
 * reference, so it never unlocks a locked post and never opens a message thread.
 */
export function TipButton({ pubkey, className }: { pubkey: string; className?: string }) {
  const { user } = useCurrentUser();
  const { data: author } = useAuthor(pubkey);
  if (!user || user.pubkey === pubkey) return null;
  if (!author?.metadata?.lud16 && !author?.metadata?.lud06) return null;

  return (
    <ProfilePaymentDialog
      recipientPubkey={pubkey}
      lud16={author?.metadata?.lud16}
      lud06={author?.metadata?.lud06}
      title="Tip this creator"
      description="Send sats straight to the creator. A tip does not unlock posts or open messages."
      defaultAmount={1000}
      purpose={undefined}
      triggerLabel="Tip creator"
      triggerClassName={className}
    />
  );
}


interface PaymentDialogProps {
  recipientPubkey: string;
  lud16?: string;
  lud06?: string;
  title: string;
  description: string;
  defaultAmount: number;
  /** Velvet purpose tag for the zap request, or undefined for a tip. */
  purpose?: string;
  /** Fixed amount, shown read-only. Used for the message fee. */
  fixedAmount?: number;
  triggerLabel: string;
  triggerClassName?: string;
  /** Called after the payment is sent. The caller decides what happens next. */
  onPaid?: () => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children?: React.ReactNode;
}

/** Shared dialog: enter an amount, create a zap invoice, pay it or scan it. */
export function ProfilePaymentDialog({
  recipientPubkey, lud16, lud06, title, description, defaultAmount, purpose, fixedAmount,
  triggerLabel, triggerClassName, onPaid, open: controlledOpen, onOpenChange, children,
}: PaymentDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (value: boolean) => {
    onOpenChange?.(value);
    if (controlledOpen === undefined) setInternalOpen(value);
  };
  const { user } = useCurrentUser();
  const { nostr } = useNostr();
  const { webln, activeNWC } = useWallet();
  const { config } = useAppContext();
  const { toast } = useToast();
  const [amountText, setAmountText] = useState(String(fixedAmount ?? defaultAmount));
  const [busy, setBusy] = useState(false);
  const [invoice, setInvoice] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const amount = fixedAmount ?? Number(amountText);
  const amountValid = Number.isInteger(amount) && amount > 0 && amount <= MAX_TIP_SATS;

  const reset = () => {
    setInvoice(null);
    setQrUrl('');
    setBusy(false);
  };

  const create = async () => {
    if (!user) return;
    setBusy(true);
    try {
      const relays = applyVelvetOverrides(config.relayMetadata.relays, config.velvetRelayOverrides ?? {})
        .filter((relay) => relay.write)
        .map((relay) => relay.url);
      // Read the creator's Lightning address at send time, not from the cached profile.
      const lightning = await fetchCreatorLightning(nostr, recipientPubkey);
      const prepared = await prepareProfileInvoice(user.signer, {
        recipientPubkey, lud16: lightning.lud16, lud06: lightning.lud06, amountSats: amount,
        comment: purpose ? 'Velvet message' : 'Velvet tip', purpose, relays,
      });
      setInvoice(prepared.invoice);
      const url = await QRCode.toDataURL(prepared.invoice.toUpperCase(), { width: 240, margin: 1 });
      setQrUrl(url);
      // Pay straight from a connected wallet when one is available.
      if (activeNWC || webln) {
        // payWithWebLN resolves to the wallet's result, or rejects if the wallet declined.
        const paid = await payWithWebLN(webln, prepared.invoice).then(() => true, () => false);
        if (paid) {
          toast({ title: 'Payment sent', description: `You sent ${amount.toLocaleString()} sats.` });
          onPaid?.();
          setOpen(false);
          reset();
        }
      }
    } catch (error) {
      toast({ title: 'Payment failed', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
      reset();
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!invoice) return;
    await navigator.clipboard.writeText(invoice);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  if (!user) return null;

  return (
    <Dialog open={open} onOpenChange={(value) => { setOpen(value); if (!value) reset(); }}>
      <DialogTrigger asChild>
        {children ?? (
          <button type="button" className={triggerClassName ?? 'secondary-button'}>
            <Heart size={15} /> {triggerLabel}
          </button>
        )}
      </DialogTrigger>
      <DialogContent className="min-w-0 max-w-[calc(100vw-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {!invoice ? (
          <div className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="velvet-payment-amount">Amount in sats</Label>
              <Input
                id="velvet-payment-amount"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_TIP_SATS}
                step={1}
                value={amountText}
                readOnly={fixedAmount !== undefined}
                onChange={(event) => setAmountText(event.target.value)}
                aria-invalid={!amountValid}
              />
              {!amountValid && <small className="text-destructive">Enter a whole number from 1 to {MAX_TIP_SATS.toLocaleString()}.</small>}
            </div>
            <Button onClick={() => void create()} disabled={!amountValid || busy}>
              {busy && <Loader2 className="spin" size={14} />} {busy ? 'Creating invoice…' : `Pay ${amountValid ? amount.toLocaleString() : ''} sats`}
            </Button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3">
            <p className="text-sm text-muted-foreground">Pay exactly {amount.toLocaleString()} sats with any Lightning wallet.</p>
            {qrUrl && <img src={qrUrl} alt="Lightning invoice QR code" className="mx-auto h-auto w-full max-w-[240px] rounded-lg" />}
            <div className="flex min-w-0 items-center gap-2">
              {/* min-w-0 lets the box shrink, and break-all wraps the invoice inside the dialog. */}
              <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs">{invoice}</code>
              <Button variant="outline" size="sm" className="shrink-0" onClick={() => void copy()}>
                {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
