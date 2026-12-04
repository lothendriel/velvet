import { useEffect, useState } from 'react';

const STORAGE_KEY = 'velvet-age-confirmed';
const EVENT_NAME = 'velvet-age-confirmed-change';

/** Reads whether the visitor has confirmed the 18+ notice for this session. */
export function isAgeConfirmed(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === 'yes';
  } catch {
    return false;
  }
}

/** Records the 18+ confirmation and notifies any mounted components. */
export function confirmAge(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, 'yes');
  } catch {
    // Session storage may be unavailable; the gate will show again on reload.
  }
  window.dispatchEvent(new Event(EVENT_NAME));
}

/** Tracks the age confirmation and updates when it changes. */
export function useAgeConfirmed(): boolean {
  const [confirmed, setConfirmed] = useState(isAgeConfirmed);
  useEffect(() => {
    const update = () => setConfirmed(isAgeConfirmed());
    window.addEventListener(EVENT_NAME, update);
    return () => window.removeEventListener(EVENT_NAME, update);
  }, []);
  return confirmed;
}
