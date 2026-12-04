import type { RelayMetadata } from '@/contexts/AppContext';

/**
 * Velvet-only relay preferences.
 *
 * These change which relays Velvet uses on this device. They never publish a
 * NIP-65 (kind 10002) event and never change the relay list the user has on
 * Nostr. The user's published list is the starting point; these preferences
 * then exclude relays or narrow them to read-only or write-only.
 */
export type VelvetRelayMode = 'read' | 'write' | 'both';

export interface VelvetRelayOverride {
  /** Exclude the relay from Velvet entirely. */
  excluded?: boolean;
  /** Restrict the relay to read or write, or keep both. Defaults to the published mode. */
  mode?: VelvetRelayMode;
}

/** Map from normalized relay URL to its Velvet override. */
export type VelvetRelayOverrides = Record<string, VelvetRelayOverride>;

/** Normalize a relay URL so overrides match regardless of trailing slash or case. */
export function normalizeRelayKey(url: string): string {
  try {
    return new URL(url).toString().toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * Apply Velvet overrides to a relay list. Excluded relays are dropped. Mode
 * overrides change read/write flags. Relays with no override keep their published flags.
 */
export function applyVelvetOverrides(
  relays: RelayMetadata['relays'],
  overrides: VelvetRelayOverrides,
): RelayMetadata['relays'] {
  const result: RelayMetadata['relays'] = [];
  for (const relay of relays) {
    const override = overrides[normalizeRelayKey(relay.url)];
    if (override?.excluded) continue;
    if (!override?.mode) {
      result.push(relay);
      continue;
    }
    result.push({
      url: relay.url,
      read: override.mode === 'read' || override.mode === 'both',
      write: override.mode === 'write' || override.mode === 'both',
    });
  }
  return result.filter((relay) => relay.read || relay.write);
}

/** Set one relay's override. Setting mode to both with no exclusion clears the override. */
export function setRelayOverride(
  overrides: VelvetRelayOverrides,
  url: string,
  change: VelvetRelayOverride,
): VelvetRelayOverrides {
  const key = normalizeRelayKey(url);
  const current = overrides[key] ?? {};
  const merged: VelvetRelayOverride = { ...current, ...change };
  const result = { ...overrides };
  if (!merged.excluded && (!merged.mode || merged.mode === 'both')) {
    delete result[key];
  } else {
    result[key] = merged;
  }
  return result;
}
