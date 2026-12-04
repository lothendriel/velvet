import { useEffect, useState } from 'react';
import { Copy, Check, Mail, Send, Loader2 } from 'lucide-react';
import QRCode from 'qrcode';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import { useWallet } from '@/hooks/useWallet';
import { useNWC } from '@/hooks/useNWCContext';
import { useNostr } from '@nostrify/react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { fetchCreatorLightning, payWithWebLN, prepareMessageInvoice } from '@/lib/velvetPayment';
import { useFanBlock, useMessagePrice, useSendMessage, useSetMessagePrice } from '@/hooks/useVelvetMessages';
import { MAX_MESSAGE_PRICE_SATS, MESSAGE_BLOCK_SIZE, MESSAGE_WINDOW_DAYS, isValidProof } from '@/lib/velvetMessages';
import { clearPendingPayment, readPendingPayment, writePendingPayment } from '@/lib/velvetPendingPayment';

/**
 * Message box on a creator profile. The text box is always visible. A message in a new block needs a
 * payment first: a plain Lightning invoice is paid from the wallet, which returns the preimage (the
 * proof). If no wallet returns one, the fan pastes the preimage from their wallet's payment details.
 */
export function MessageCreatorPanel({ pubkey }: { pubkey: string }) {
  const { user } = useCurrentUser();
  const price = useMessagePrice(pubkey);
  const { nostr } = useNostr();
  const { webln, activeNWC } = useWallet();
  const { sendPayment: sendNwcPayment } = useNWC();
  const send = useSendMessage();
  const { toast } = useToast();

  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // Set after a payment until the fan's block is re-read from the relays, so the button keeps
  // "Checking…" instead of falling back to the pay label while the new block is still unseen.
  const [confirmingBlock, setConfirmingBlock] = useState(false);
  const [sent, setSent] = useState(false);
  const [invoice, setInvoice] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState('');
  const [copied, setCopied] = useState(false);
  // A payment waiting for its preimage. Kept so the fan can paste it in without paying twice.
  // `preimage` is set when the wallet already paid, so a failed send can retry without paying again.
  const [pending, setPending] = useState<{ invoice: string; paymentHash: string; body: string; amount: number; preimage?: string } | undefined>();
  const [preimageText, setPreimageText] = useState('');
  const [preimageError, setPreimageError] = useState('');

  const priceSats = price.data;
  const isPaid = priceSats !== undefined;
  // Every hook runs before the early return below, so the hook count is the same on every render.
  // The block check is disabled for a logged-out viewer (it needs a user), so this costs nothing.
  const fanBlock = useFanBlock(pubkey, user?.pubkey ?? '', priceSats);

  // Restore a paid message that has not sent yet, so a reload keeps the proof and the retry option.
  // Only the fan who paid can see it, since the key is scoped to the fan's pubkey.
  const fanPubkey = user?.pubkey ?? '';
  useEffect(() => {
    if (!fanPubkey || fanPubkey === pubkey) return;
    const saved = readPendingPayment(fanPubkey, pubkey);
    if (saved) {
      setPending({ invoice: saved.invoice, paymentHash: saved.paymentHash, body: saved.body, amount: saved.amount, preimage: saved.preimage });
    }
  }, [fanPubkey, pubkey]);

  if (!user || user.pubkey === pubkey) return null;
  // Until the price and the fan's block are both known, the composer cannot decide whether a send is free.
  // Keep it disabled rather than guessing, so a click during load can never skip payment.
  // An error on the block check counts as "known": the fan then gets the pay path, never a free send.
  const stateReady = price.isSuccess && (!isPaid || fanBlock.isSuccess || fanBlock.isError) && !confirmingBlock;
  // While a payment is pending, send is blocked, so a second click cannot create a second invoice.
  const canSend = text.trim().length > 0 && !busy && !pending && stateReady;
  const remaining = fanBlock.data?.active?.remaining;

  const submit = async () => {
    if (!canSend) return;
    const body = text.trim();
    setBusy(true);
    try {
      // Free-message creators need no payment. A paid block with messages left needs none either.
      // Decide from a fresh live check, never from the saved display state, so a stale cache cannot allow a free send.
      const live = isPaid ? await fanBlock.refetch().then((result) => result.data?.active?.remaining) : undefined;
      if (!isPaid || (live !== undefined && live > 0)) {
        // A message inside an open block carries no new proof. The block is already paid.
        await send(pubkey, body);
        finish();
        return;
      }
      // A plain invoice from the creator's Lightning service. Read the address at send time, since the
      // cached profile query can be empty after a slow first load.
      const lightning = await fetchCreatorLightning(nostr, pubkey);
      const invoice = await prepareMessageInvoice({ lud16: lightning.lud16, lud06: lightning.lud06, amountSats: priceSats });

      // Pay from a wallet Velvet is connected to. Both return the preimage, which is the proof.
      // NWC first (the user's own connection), then WebLN. The NWC call checks the invoice amount itself.
      let result: { preimage?: string } | undefined;
      if (activeNWC?.connectionString && activeNWC.isConnected) {
        result = await sendNwcPayment(activeNWC, invoice.invoice, priceSats * 1000).catch((error: unknown) => {
          // Not fatal: the fan can still pay another way and paste the proof.
          console.warn('Velvet: NWC payment did not return a proof', error);
          return undefined;
        });
      }
      if (!result?.preimage && webln) {
        result = await payWithWebLN(webln, invoice.invoice).catch(() => undefined);
      }
      if (result?.preimage && isValidProof(invoice.paymentHash, result.preimage)) {
        // The money has moved. If the send fails, keep the proof so the fan can retry without paying again.
        const proof = { invoice: invoice.invoice, paymentHash: invoice.paymentHash, preimage: result.preimage };
        try {
          await send(pubkey, body, proof);
        } catch {
          // Save before showing anything, so a reload after this point still has the proof.
          const saved = { ...proof, body, amount: priceSats, savedAt: Date.now() };
          writePendingPayment(fanPubkey, pubkey, saved);
          setPending({ invoice: proof.invoice, paymentHash: proof.paymentHash, body, amount: priceSats, preimage: proof.preimage });
          toast({ title: 'Payment made, message not sent', description: 'Your payment is saved. Use "Retry sending" to send it without paying again.', variant: 'destructive' });
          return;
        }
        clearPendingPayment(fanPubkey, pubkey);
        finish();
        // The block is new, so re-read it before the button leaves "Checking…" for the pay label again.
        setConfirmingBlock(true);
        try {
          await fanBlock.refetch();
        } finally {
          setConfirmingBlock(false);
        }
        return;
      }

      // No wallet, or the wallet did not return a preimage: show the invoice and ask for the preimage.
      setInvoice(invoice.invoice);
      setQrUrl(await QRCode.toDataURL(invoice.invoice.toUpperCase(), { width: 240, margin: 1 }));
      setPending({ invoice: invoice.invoice, paymentHash: invoice.paymentHash, body, amount: priceSats });
    } catch (error) {
      toast({ title: 'Message not sent', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  /**
   * Send the saved message once the fan pastes the preimage from their wallet. The preimage must hash
   * to the invoice's payment hash. Without a matching preimage nothing is sent, and nothing is claimed.
   */
  const confirmPreimage = async () => {
    if (!pending) return;
    // A proof already held from a paid wallet is reused as is. Otherwise the fan pastes it.
    const preimage = pending.preimage ?? preimageText.trim().toLowerCase();
    if (!isValidProof(pending.paymentHash, preimage)) {
      setPreimageError("That is not the payment's proof. Copy the 'preimage' or 'payment proof' from your wallet's details for this payment.");
      return;
    }
    setBusy(true);
    try {
      await send(pubkey, pending.body, { invoice: pending.invoice, paymentHash: pending.paymentHash, preimage });
      clearPendingPayment(fanPubkey, pubkey);
      setPending(undefined);
      setPreimageText('');
      setPreimageError('');
      finish();
      setConfirmingBlock(true);
      try {
        await fanBlock.refetch();
      } finally {
        setConfirmingBlock(false);
      }
    } catch (error) {
      toast({ title: 'Message not sent', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const finish = () => {
    setText('');
    setInvoice(null);
    setQrUrl('');
    setSent(true);
    toast({ title: 'Message sent' });
  };

  const copy = async () => {
    if (!invoice) return;
    await navigator.clipboard.writeText(invoice);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="grid min-w-0 gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2 text-sm">
        <Mail size={15} />
        {isPaid
          ? <span>Messages to this creator cost <strong>{priceSats.toLocaleString()} sats</strong> for a block of {MESSAGE_BLOCK_SIZE} messages, valid for 30 days.</span>
          : <span>Send this creator a private message.</span>}
      </div>
      <Label htmlFor="velvet-message-text">Your message</Label>
      <Textarea
        id="velvet-message-text"
        value={text}
        onChange={(event) => { setText(event.target.value); setSent(false); }}
        maxLength={2000}
        rows={3}
        placeholder="Write your message…"
      />
      <div className="flex items-center justify-between gap-2">
        <Button onClick={() => void submit()} disabled={!canSend}>
          {busy ? <Loader2 className="spin" size={14} /> : <Send size={14} />}
          {!stateReady
            ? 'Checking…'
            : !isPaid || (remaining ?? 0) > 0
              ? 'Send message'
              : `Pay ${priceSats.toLocaleString()} sats for ${MESSAGE_BLOCK_SIZE} messages and send`}
        </Button>
        {sent && <span className="text-sm text-muted-foreground">Message sent.</span>}
      </div>

      {invoice && priceSats !== undefined && (
        <div className="grid min-w-0 gap-2">
          <p className="text-sm text-muted-foreground">Pay exactly {priceSats.toLocaleString()} sats with any Lightning wallet. Your message sends once payment is confirmed.</p>
          {qrUrl && <img src={qrUrl} alt="Lightning invoice QR code" className="mx-auto h-auto w-full max-w-[240px] rounded-lg" />}
          <div className="flex min-w-0 items-center gap-2">
            {/* min-w-0 lets the flex child shrink; break-all wraps the long invoice inside the card. */}
            <code className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-1 text-xs">{invoice}</code>
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => void copy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}
      {pending && (
        <div role="group" aria-label="Enter payment proof" className="grid gap-2 rounded-md border p-3 text-sm">
          {pending.preimage ? (
            <p><strong>Your payment of {pending.amount.toLocaleString()} sats went through, but the message was not sent.</strong> Retry to send it. You will not be charged again.</p>
          ) : (
            <p><strong>Enter the payment proof.</strong> Your wallet did not confirm the payment to Velvet. Find the payment in your wallet’s history, and copy its <em>preimage</em> or <em>payment proof</em> (a 64-character hex code). Paste it below. Your message of {pending.amount.toLocaleString()} sats is saved and has not been sent.</p>
          )}
          {!pending.preimage && (
            <>
              <Label htmlFor="velvet-preimage">Payment proof (preimage)</Label>
              <Input
                id="velvet-preimage"
                value={preimageText}
                onChange={(event) => { setPreimageText(event.target.value); setPreimageError(''); }}
                placeholder="64 hex characters"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={preimageError !== ''}
                aria-describedby={preimageError ? 'velvet-preimage-error' : undefined}
              />
              {preimageError && <small id="velvet-preimage-error" className="text-destructive">{preimageError}</small>}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void confirmPreimage()} disabled={busy || (!pending.preimage && preimageText.trim() === '')}>
              {busy ? <Loader2 className="spin" size={14} /> : null} {pending.preimage ? 'Retry sending' : 'Send with this proof'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => { clearPendingPayment(fanPubkey, pubkey); setPending(undefined); setPreimageText(''); setPreimageError(''); setInvoice(null); setQrUrl(''); }} disabled={busy}>
              {pending.preimage ? 'Discard message' : 'Cancel this message'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Creator-only control: set the message price. Save 0 is not allowed. Messages are paid, so a price is required. */
export function MessagePriceEditor({ pubkey }: { pubkey: string }) {
  const price = useMessagePrice(pubkey);
  const setPrice = useSetMessagePrice(pubkey);
  const { toast } = useToast();
  const [value, setValue] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const current = value === '' ? (price.data !== undefined ? String(price.data) : '') : value;
  const parsed = Number(current);
  const valid = Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_MESSAGE_PRICE_SATS;

  const save = async () => {
    setBusy(true);
    try {
      await setPrice(parsed);
      setValue('');
      toast({ title: 'Message price saved' });
    } catch (error) {
      toast({ title: 'Not saved', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-2">
      <Label htmlFor="velvet-message-price">Price per block of {MESSAGE_BLOCK_SIZE} messages, in sats</Label>
      <div className="flex gap-2">
        <Input id="velvet-message-price" type="number" inputMode="numeric" min={1} max={MAX_MESSAGE_PRICE_SATS} value={current} onChange={(event) => setValue(event.target.value)} aria-invalid={!valid} />
        <Button onClick={() => void save()} disabled={!valid || busy}>Save</Button>
      </div>
      <small className="text-muted-foreground">Fans pay this for a block of {MESSAGE_BLOCK_SIZE} messages. The block lasts {MESSAGE_WINDOW_DAYS} days from payment. Your replies are free.</small>
    </div>
  );
}

