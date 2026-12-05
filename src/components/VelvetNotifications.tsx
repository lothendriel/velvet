import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { Link } from 'react-router-dom';
import { nip19 } from 'nostr-tools';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCurrentUser } from '@/hooks/useCurrentUser';
import {
  listedNotifications,
  notificationClearedKey,
  notificationSeenKey,
  readNotificationClearedAt,
  readNotificationSeenAt,
  unreadNotificationCount,
  useVelvetNotifications,
} from '@/hooks/useVelvetNotifications';

/**
 * Bell in the top bar. Lists new Velvet posts and content from favorited creators.
 * Opening it marks everything read for this account on this device.
 */
export function VelvetNotifications() {
  const { user } = useCurrentUser();
  const pubkey = user?.pubkey ?? '';
  const { notifications } = useVelvetNotifications();
  const [open, setOpen] = useState(false);
  // Re-read the saved times on each render, so reading or clearing updates the list and badge at once.
  const seenAt = readNotificationSeenAt(pubkey);
  const clearedAt = readNotificationClearedAt(pubkey);
  const listed = listedNotifications(notifications, clearedAt);
  const unread = unreadNotificationCount(listed, seenAt);

  const saveTime = (key: string) => {
    if (!pubkey) return;
    try {
      localStorage.setItem(key, JSON.stringify(Math.floor(Date.now() / 1000)));
    } catch {
      // Storage can be unavailable. The change will not persist.
    }
  };
  const markRead = () => saveTime(notificationSeenKey(pubkey));

  // Clearing hides the listed notifications. Anything newer still appears.
  const clearList = () => {
    saveTime(notificationClearedKey(pubkey));
    markRead();
  };

  // Opening the bell counts as reading it. Closing it leaves the list as it was.
  useEffect(() => {
    if (open) markRead();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pubkey]);

  if (!user) {
    return (
      <button type="button" className="icon-button" aria-label="Notifications" disabled>
        <Bell size={19} />
      </button>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className="icon-button relative" aria-label={unread > 0 ? `Notifications, ${unread} new` : 'Notifications'}>
          <Bell size={19} />
          {unread > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex min-w-4 h-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground ring-2 ring-background" aria-hidden="true">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
          <span className="text-sm font-semibold">Notifications</span>
          {listed.length > 0 && (
            <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={clearList}>
              Clear all
            </button>
          )}
        </div>
        {listed.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            No new posts from creators you favorite yet.
          </p>
        ) : (
          <ul className="max-h-96 divide-y overflow-y-auto" aria-label="Notifications">
            {listed.slice(0, 50).map((item) => {
              const isNew = item.createdAt > seenAt;
              return (
                <li key={item.id}>
                  <Link
                    to={`/${nip19.npubEncode(item.pubkey)}`}
                    onClick={() => setOpen(false)}
                    className="flex flex-col gap-0.5 px-4 py-3 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <span className="flex items-center gap-2">
                      {isNew && <span className="size-1.5 rounded-full bg-primary" aria-label="New" />}
                      <span className="truncate font-medium">{item.title}</span>
                    </span>
                    <span className="text-xs text-muted-foreground">
                      New {item.post.section === 'photos' ? 'photo' : item.post.section === 'videos' ? 'video' : 'post'} · {new Date(item.createdAt * 1000).toLocaleString()}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
