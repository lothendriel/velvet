import { useEffect, useRef, useState } from 'react';
import { Copy, Check, Lock, Mail, Send, Loader2 } from 'lucide-react';
import QRCode from 'qrcode';
import { useQueryClient } from '@tanstack/react-query';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useToast } from '@/hooks/useToast';
import { useWallet } from '@/hooks/useWallet';
import { useNostr } from '@nostrify/react';
import { useAppContext } from '@/hooks/useAppContext';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { applyVelvetOverrides } from '@/lib/velvetRelays';
import { prepareProfileInvoice, payWithWebLN } from '@/lib/velvetPayment';
import { useMessagePrice, useSendMessage, useVelvetInbox, useSetMessagePrice } from '@/hooks/useVelvetMessages';
import { authorServicePubkey } from '@/components/VelvetUnlock';
import { MAX_MESSAGE_PRICE_SATS, VELVET_PURPOSE_MESSAGE, receiptPaysMessageFee } from '@/lib/velvetMessages';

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
  const { data: author } = useAuthor(pubkey);
  const { nostr } = useNostr();
  const { config } = useAppContext();
  const { webln, activeNWC } = useWallet();
  const send = useSendMessage();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [invoice, setInvoice] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState('');
  const [copied, setCopied] = useState(false);
  const [waitingForPayment, setWaitingForPayment] = useState(false);
  const cancelRef = useRef(false);

  useEffect(() => () => { cancelRef.current = true; }, []);

  if (!user || user.pubkey === pubkey) return null;

  const priceSats = price.data;
  const isPaid = priceSats !== undefined;
  const canSend = text.trim().length > 0 && !busy;

  /** Wait for a fee receipt from this fan to this creator. Returns its id, or undefined on timeout. */
  const waitForReceipt = async (zapRequestId: string): Promise<string | undefined> => {
    const deadline = Date.now() + RECEIPT_WAIT_MS;
    while (Date.now() < deadline && !cancelRef.current) {
      const access = await queryClient.fetchQuery({
        queryKey: ['velvet-message-receipt', pubkey, user.pubkey, zapRequestId],
        queryFn: () => findReceipt(nostr, pubkey, user.pubkey, priceSats ?? 0, zapRequestId),
        staleTime: 0,
      });
      if (access) return access;
      await new Promise((resolve) => setTimeout(resolve, RECEIPT_POLL_MS));
    }
    return undefined;
  };

  const submit = async () => {
    if (!canSend) return;
    const body = text.trim();
    setBusy(true);
    try {
      // Free-message creators need no payment.
      if (!isPaid) {
        await send(pubkey, body, '');
        finish();
        return;
      }
      const relays = applyVelvetOverrides(config.relayMetadata.relays, config.velvetRelayOverrides ?? {})
        .filter((relay) => relay.write)
        .map((relay) => relay.url);
      const prepared = await prepareProfileInvoice(user.signer, {
        recipientPubkey: pubkey,
        lud16: author?.metadata?.lud16,
        lud06: author?.metadata?.lud06,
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

      const receiptId = await waitForReceipt(prepared.zapRequest.id);
      if (!receiptId) {
        throw new Error('Payment not detected yet. Your message was not sent. Try again once you have paid.');
      }
      await send(pubkey, body, receiptId);
      finish();
    } catch (error) {
      toast({ title: 'Message not sent', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
      setWaitingForPayment(false);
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
    <div className="grid gap-3 rounded-lg border p-4">
      <div className="flex items-center gap-2 text-sm">
        <Mail size={15} />
        {isPaid
          ? <span>Messages to this creator cost <strong>{priceSats.toLocaleString()} sats</strong> each.</span>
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
          {isPaid ? `Pay ${priceSats.toLocaleString()} sats and send` : 'Send message'}
        </Button>
        {sent && <span className="text-sm text-muted-foreground">Message sent.</span>}
      </div>

      {invoice && (
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">Pay exactly {priceSats.toLocaleString()} sats with any Lightning wallet. Your message sends once payment is confirmed.</p>
          {qrUrl && <img src={qrUrl} alt="Lightning invoice QR code" className="mx-auto rounded-lg" />}
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded bg-muted px-2 py-1 text-xs">{invoice}</code>
            <Button variant="outline" size="sm" onClick={() => void copy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>
      )}
      {waitingForPayment && !invoice && (
        <p className="text-sm text-muted-foreground"><Loader2 className="spin" size={13} /> Waiting for your payment to confirm…</p>
      )}
    </div>
  );
}

/** Find a fee receipt for this exact message zap request. Returns the receipt id, or undefined. */
async function findReceipt(
  nostr: ReturnType<typeof useNostr>['nostr'],
  creator: string,
  fan: string,
  priceSats: number,
  zapRequestId: string,
): Promise<string | undefined> {
  const receipts = await nostr.query([{ kinds: [9735], '#p': [creator], limit: 100 }]);
  const serviceKey = await authorServicePubkey(nostr, creator);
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
      <Label htmlFor="velvet-message-price">Message price in sats</Label>
      <div className="flex gap-2">
        <Input id="velvet-message-price" type="number" inputMode="numeric" min={1} max={MAX_MESSAGE_PRICE_SATS} value={current} onChange={(event) => setValue(event.target.value)} aria-invalid={!valid} />
        <Button onClick={() => void save()} disabled={!valid || busy}>Save</Button>
      </div>
      <small className="text-muted-foreground">Fans pay this for each message they send you.</small>
    </div>
  );
}

/** The signed-in creator's inbox. Only messages with a paid receipt are shown. */
export function MessageInbox() {
  const { user } = useCurrentUser();
  const inbox = useVelvetInbox();
  if (!user) return null;
  if (inbox.isPending) return <div className="profile-card-skeleton" />;
  const threads = inbox.data ?? [];
  if (threads.length === 0) {
    return (
      <div className="profile-empty"><Lock size={20} /><strong>No paid messages yet</strong><span>Messages from fans appear here once they have paid to message you.</span></div>
    );
  }
  return (
    <ul className="grid gap-3">
      {threads.map((thread) => (
        <li key={thread.peer} className="rounded-lg border p-4">
          <div className="text-xs text-muted-foreground">{thread.peer.slice(0, 8)}…</div>
          {thread.messages.map((message) => (
            <p key={message.id} className="mt-2 text-sm whitespace-pre-wrap">{message.content}</p>
          ))}
        </li>
      ))}
    </ul>
  );
}
