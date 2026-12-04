import { useEffect, useState } from 'react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { cn } from '@/lib/utils';

/** How many times a failed picture is requested again before the initial letter stays. */
const MAX_ATTEMPTS = 4;
/** Wait before each retry, growing each time, so a briefly slow host has time to answer. */
const RETRY_DELAY_MS = 800;

/**
 * Profile picture with retries. The image is loaded by the browser first, and only shown once it has
 * loaded. If it fails, it is requested again after a short wait, with a changing query value so the
 * failed response is not reused. The letter fallback is always there until the picture is ready.
 * Only https URLs are used.
 */
export function ProfileAvatar({
  src,
  name,
  className,
  fallbackClassName,
}: {
  src?: string;
  name: string;
  className?: string;
  fallbackClassName?: string;
}) {
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const safeSrc = src?.startsWith('https://') ? src : undefined;

  // A new picture starts fresh.
  useEffect(() => {
    setAttempt(0);
    setReady(false);
    setFailed(false);
  }, [safeSrc]);

  // After a failure, wait and request the picture again, up to MAX_ATTEMPTS.
  useEffect(() => {
    if (!failed || !safeSrc || attempt >= MAX_ATTEMPTS) return;
    const timer = window.setTimeout(() => {
      setFailed(false);
      setAttempt((count) => count + 1);
    }, RETRY_DELAY_MS * (attempt + 1));
    return () => window.clearTimeout(timer);
  }, [failed, safeSrc, attempt]);

  // Load the picture ourselves, so the success and failure events are reliable.
  useEffect(() => {
    if (!safeSrc || failed) return;
    const url = attempt > 0 ? `${safeSrc}${safeSrc.includes('?') ? '&' : '?'}retry=${attempt}` : safeSrc;
    const image = new Image();
    image.referrerPolicy = 'no-referrer';
    image.onload = () => setReady(true);
    image.onerror = () => setFailed(true);
    image.src = url;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [safeSrc, attempt, failed]);

  const url = attempt > 0 && safeSrc ? `${safeSrc}${safeSrc.includes('?') ? '&' : '?'}retry=${attempt}` : safeSrc;

  return (
    <Avatar className={className}>
      {ready && url && (
        <img
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          className={cn('aspect-square size-full rounded-full object-cover')}
        />
      )}
      <AvatarFallback className={cn(ready && 'hidden', fallbackClassName)}>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}
