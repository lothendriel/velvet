import { useEffect, useRef, useState } from 'react';
import { Copy, Check, Mail, Send, Loader2 } from 'lucide-react';
import QRCode from 'qrcode';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useToast } from '@/hooks/useToast';
import { useWallet } from '@/hooks/useWallet';
import { useNostr } from '@nostrify/react';
import { useAppContext } from '@/hooks/useAppContext';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { applyVelvetOverrides } from '@/lib/velvetRelays';
import { prepareProfileInvoice, payWithWebLN, invoiceSettled, RECEIPT_RELAYS } from '@/lib/velvetPayment';
import { useFanBlock, useMessagePrice, useSendMessage, useSetMessagePrice } from '@/hooks/useVelvetMessages';
import { authorServicePubkey } from '@/components/VelvetUnlock';
import { MAX_MESSAGE_PRICE_SATS, MESSAGE_BLOCK_SIZE, MESSAGE_WINDOW_DAYS, VELVET_PURPOSE_MESSAGE, receiptPaysMessageFee } from '@/lib/velvetMessages';

/** How long to wait for the fee receipt after an invoice is shown. */
const RECEIPT_WAIT_MS = 3 * 60 * 1000;
const RECEIPT_POLL_MS = 3000;

/**
 * Message box on a creator profile. The text box is always visible. Sending a message
 * from a creator with a price first asks the fan to pay the fee. The message goes out
 * after the receipt for that fee arrives, and it names the receipt.
 */
export function MessageCreatorPanel({ pubkey }: { pubkey: string }) {
  const { user } = useCurrentUser();
  const price = useMessagePrice(pubkey);
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { webln, activeNWC } = useWallet();
  const send = useSendMessage();
  const { toast } = useToast();

  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [invoice, setInvoice] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [waitingForPayment, setWaitingForPayment] = useState(false);
  // A payment whose receipt has not been found yet. Kept so the fan can check again without paying twice.
  const [pending, setPending] = useState<{ paymentHash: string; verifyUrl?: string; zapRequestId: string; body: string; amount: number } | undefined>();
  const [waitingExpired, setWaitingExpired] = useState(false);
  const cancelRef = useRef(false);

  useEffect(() => () => { cancelRef.current = true; }, []);

  if (!user || user.pubkey === pubkey) return null;

  const priceSats = price.data;
  const isPaid = priceSats !== undefined;
  // While a payment is pending, send is blocked, so a second click cannot create a second invoice.
  const canSend = text.trim().length > 0 && !busy && !pending;
  const fanBlock = useFanBlock(pubkey, user.pubkey, priceSats);
  const remaining = fanBlock.data?.active?.remaining;
  const activeBlockId = fanBlock.data?.active?.id;

  /**
   * Wait until this payment is settled. Asks the Lightning service directly (LUD-21 verify) when it
   * offers a verify URL, which does not depend on relays. Falls back to the receipt search otherwise.
   * Returns an identifier for the payment, or undefined when the wait ends.
   */
  const waitForPayment = async (payment: { paymentHash: string; verifyUrl?: string; zapRequestId: string }): Promise<string | undefined> => {
    const deadline = Date.now() + RECEIPT_WAIT_MS;
    while (Date.now() < deadline && !cancelRef.current) {
      if (payment.verifyUrl) {
        // Trust the service's answer about this invoice. A failed check is retried, not treated as unpaid.
        const settled = await invoiceSettled(payment.verifyUrl).catch(() => false);
        if (settled) return payment.paymentHash;
      } else {
        const found = await findReceipt(nostr, pubkey, user.pubkey, priceSats ?? 0, payment.zapRequestId)
          .catch((error: unknown) => {
            console.warn('Velvet: receipt lookup failed, will retry', error);
            return undefined;
          });
        if (found) return found;
      }
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_POLL_MS));
    }
    return undefined;
  };

  const submit = async () => {
    if (!canSend) return;
    const body = text.trim();
    setBusy(true);
    try {
      // Free-message creators need no payment. A paid block with messages left needs none either.
      if (!isPaid || (remaining !== undefined && remaining > 0)) {
        await send(pubkey, body, activeBlockId);
        finish();
        return;
      }
      // The receipt is published to the relays in the zap request. Include Velvet's defaults as well as
      // the fan's, so the Lightning service has a relay it can reach.
      // Keep the list short: the zap request travels in a URL, so every relay adds length.
      const relays = Array.from(new Set([
        ...applyVelvetOverrides(config.relayMetadata.relays, config.velvetRelayOverrides ?? {})
          .filter((relay) => relay.write)
          .map((relay) => relay.url),
        ...RECEIPT_RELAYS,
      ])).slice(0, 4);
      // Read the creator's Lightning address at send time. The cached author query can be empty
      // when relays were slow on the first load, so fetch the profile again with a longer wait.
      const lightning = await fetchLightningAddress(nostr, pubkey);
      const prepared = await prepareProfileInvoice(user.signer, {
        recipientPubkey: pubkey,
        lud16: lightning.lud16,
        lud06: lightning.lud06,
        amountSats: priceSats,
        comment: 'Velvet message',
        purpose: VELVET_PURPOSE_MESSAGE,
        relays,
      });

      // Pay straight from a connected wallet when one is available. Otherwise show the invoice.
      const paidByWallet = (activeNWC || webln) ? await payWithWebLN(webln, prepared.invoice).catch(() => false) : false;
      if (!paidByWallet) {
        setInvoice(prepared.invoice);
        setQrUrl(await QRCode.toDataURL(prepared.invoice.toUpperCase(), { width: 240, margin: 1 }));
      }
      setWaitingForPayment(true);
      // Keep this payment so a paid invoice can be checked again without creating a new one.
      const payment = { paymentHash: prepared.paymentHash, verifyUrl: prepared.verifyUrl, zapRequestId: prepared.zapRequest.id };
      setPending({ ...payment, body, amount: priceSats });

      const paidRef = await waitForPayment(payment);
      if (!paidRef) {
        // The message is not lost. The fan can check again with the same payment, and should not pay again.
        setWaitingExpired(true);
        return;
      }
      await send(pubkey, body, paidRef);
      setPending(undefined);
      finish();
    } catch (error) {
      toast({ title: 'Message not sent', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
      setWaitingForPayment(false);
    }
  };

  /** Look again for the receipt of a payment already made. Sends the saved message if it is found. */
  const checkPendingPayment = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      // Check the same payment again. The service's answer counts, not the relays.
      const settled = pending.verifyUrl
        ? await invoiceSettled(pending.verifyUrl).catch(() => false)
        : (await findReceipt(nostr, pubkey, user.pubkey, pending.amount, pending.zapRequestId).catch(() => undefined)) !== undefined;
      if (!settled) {
        toast({ title: 'Payment not found yet', description: 'Your payment is not visible to Velvet yet. Wait a minute and check again. Do not pay a second time.' });
        return;
      }
      await send(pubkey, pending.body, pending.paymentHash);
      setPending(undefined);
      setWaitingExpired(false);
      setWaitingForPayment(false);
      finish();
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
          {!isPaid || (remaining ?? 0) > 0
            ? 'Send message'
            : `Pay ${priceSats.toLocaleString()} sats for ${MESSAGE_BLOCK_SIZE} messages and send`}
        </Button>
        {sent && <span className="text-sm text-muted-foreground">Message sent.</span>}
      </div>

      {invoice && (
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
      {waitingForPayment && !invoice && !waitingExpired && (
        <p role="status" className="text-sm text-muted-foreground"><Loader2 className="spin" size={13} /> Waiting for your payment to confirm. This can take a minute.</p>
      )}
      {waitingExpired && pending && (
        <div role="status" className="grid gap-2 rounded-md border p-3 text-sm">
          <p><strong>We have not found your payment yet.</strong> Your message of {pending.amount.toLocaleString()} sats is saved and has not been sent.</p>
          <p className="text-muted-foreground">If your wallet says the payment went through, the creator's Lightning service may still be publishing the receipt. Check again in a minute. Do not pay a second time.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void checkPendingPayment()} disabled={busy}>
              {busy ? <Loader2 className="spin" size={14} /> : null} I’ve paid, check again
            </Button>
            <Button variant="ghost" size="sm" onClick={() => { setPending(undefined); setWaitingExpired(false); setWaitingForPayment(false); setInvoice(null); setQrUrl(''); }} disabled={busy}>
              Cancel this message
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The creator's Lightning address from their kind 0 profile, fetched at send time.
 * Uses a longer wait than the cached author query, and throws only when the profile
 * really has no Lightning address.
 */
export async function fetchLightningAddress(
  nostr: ReturnType<typeof useNostr>['nostr'],
  creator: string,
): Promise<{ lud16?: string; lud06?: string }> {
  const events = await nostr.query([{ kinds: [0], authors: [creator], limit: 1 }], { signal: AbortSignal.timeout(8000) });
  const event = events[0];
  if (!event) throw new Error("Could not load this creator's profile. Check your relay connection and try again.");
  let metadata: { lud16?: unknown; lud06?: unknown };
  try {
    metadata = JSON.parse(event.content) as { lud16?: unknown; lud06?: unknown };
  } catch {
    throw new Error("This creator's profile could not be read.");
  }
  const lud16 = typeof metadata.lud16 === 'string' && metadata.lud16.trim() ? metadata.lud16.trim() : undefined;
  const lud06 = typeof metadata.lud06 === 'string' && metadata.lud06.trim() ? metadata.lud06.trim() : undefined;
  if (!lud16 && !lud06) throw new Error("This creator has no Lightning address on their profile.");
  return { lud16, lud06 };
}

/** Find a fee receipt for this exact message zap request. Returns the receipt id, or undefined. */
async function findReceipt(
  nostr: ReturnType<typeof useNostr>['nostr'],
  creator: string,
  fan: string,
  priceSats: number,
  zapRequestId: string,
): Promise<string | undefined> {
  const signal = AbortSignal.timeout(8000);
  // Read from the fan's relays and Velvet's defaults, so a receipt is found even if one relay is down.
  // Search both the receipt relays and the app's default pool, and merge by id. A receipt published
  // to any relay we read is then visible.
  const filter = [{ kinds: [9735], '#p': [creator], limit: 500 }];
  const [fromGroup, fromPool] = await Promise.all([
    nostr.group(RECEIPT_RELAYS).query(filter, { signal }).catch(() => []),
    nostr.query(filter, { signal }).catch(() => []),
  ]);
  const byId = new Map([...fromGroup, ...fromPool].map((receipt) => [receipt.id, receipt]));
  const receipts = Array.from(byId.values());
  const serviceKey = await authorServicePubkey(nostr, creator, signal);
  console.info(`Velvet: found ${receipts.length} receipt(s) for creator; service key ${serviceKey ? serviceKey.slice(0, 8) + '…' : 'MISSING'}`);
  if (!serviceKey) return undefined;
  const match = receipts.find((receipt) => {
    if (!receiptPaysMessageFee(receipt, { creatorPubkey: creator, fanPubkey: fan, priceSats, nostrServicePubkey: serviceKey })) return false;
    // The receipt must come from this exact zap request, not any earlier one.
    const description = receipt.tags.find(([n]) => n === 'description')?.[1];
    try {
      return (JSON.parse(description ?? '') as { id?: string }).id === zapRequestId;
    } catch {
      return false;
    }
  });
  if (!match) {
    console.info(`Velvet: no receipt matches zap request ${zapRequestId.slice(0, 8)}… for ${priceSats} sats`);
  }
  return match?.id;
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

