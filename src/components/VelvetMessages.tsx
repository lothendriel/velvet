import { useState } from 'react';
import { Lock, Mail, Send, Loader2 } from 'lucide-react';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import { useAuthor } from '@/hooks/useAuthor';
import { useToast } from '@/hooks/useToast';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ProfilePaymentDialog } from '@/components/VelvetTips';
import { useMessageAccess, useMessagePrice, useSendMessage, useVelvetInbox, useSetMessagePrice } from '@/hooks/useVelvetMessages';
import { MAX_MESSAGE_PRICE_SATS } from '@/lib/velvetMessages';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * On a creator profile. Shows the creator's message price. A fan who has not paid gets
 * the fee dialog. A fan who has paid gets a composer for one message.
 */
export function MessageCreatorPanel({ pubkey }: { pubkey: string }) {
  const { user } = useCurrentUser();
  const price = useMessagePrice(pubkey);
  const access = useMessageAccess(pubkey, price.data);
  const { data: author } = useAuthor(pubkey);
  const [sent, setSent] = useState(false);
  const isMe = user?.pubkey === pubkey;

  if (!user || isMe) return null;
  // Creators who set no price accept messages for free. Show the composer directly.
  const priceSats = price.data;
  if (priceSats === undefined) {
    return <MessageComposer recipient={pubkey} receiptId={undefined} label="Send a message" />;
  }

  const paid = access.data?.paid === true;
  return (
    <div className="grid gap-2 rounded-lg border p-4">
      <div className="flex items-center gap-2 text-sm">
        <Mail size={15} />
        <span>Messages cost <strong>{priceSats.toLocaleString()} sats</strong> per message to this creator.</span>
      </div>
      {paid && access.data?.receiptId ? (
        <MessageComposer recipient={pubkey} receiptId={access.data.receiptId} label="Send your message" onSent={() => setSent(true)} />
      ) : sent ? (
        <p className="text-sm text-muted-foreground">Message sent.</p>
      ) : (
        <ProfilePaymentDialog
          recipientPubkey={pubkey}
          lud16={author?.metadata?.lud16}
          lud06={author?.metadata?.lud06}
          title="Pay to message"
          description="Your payment opens a private message thread with this creator. The creator is paid in full."
          defaultAmount={priceSats}
          fixedAmount={priceSats}
          purpose="message"
          triggerLabel={`Pay ${priceSats.toLocaleString()} sats to message`}
          triggerClassName="primary-button"
          onPaid={() => void access.refetch()}
        />
      )}
    </div>
  );
}

/** A single message composer. Sends a NIP-17 message that names the receipt that paid for it. */
function MessageComposer({ recipient, receiptId, label, onSent }: { recipient: string; receiptId: string | undefined; label: string; onSent?: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const send = useSendMessage();
  const { toast } = useToast();

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await send(recipient, text.trim(), receiptId ?? '');
      setText('');
      toast({ title: 'Message sent' });
      onSent?.();
    } catch (error) {
      toast({ title: 'Message not sent', description: error instanceof Error ? error.message : 'Unknown error', variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-2">
      <Label htmlFor="velvet-message-text">{label}</Label>
      <Textarea id="velvet-message-text" value={text} onChange={(event) => setText(event.target.value)} maxLength={2000} rows={3} />
      <Button onClick={() => void submit()} disabled={busy || !text.trim()}>
        {busy ? <Loader2 className="spin" size={14} /> : <Send size={14} />} Send
      </Button>
    </div>
  );
}

/** Creator-only control: set the message price, or 0 to accept messages for free. */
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
      <small className="text-muted-foreground">Fans pay this to open a message thread with you. Each message is paid separately.</small>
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
