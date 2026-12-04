import { Globe, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAppContext } from '@/hooks/useAppContext';
import { useRelayHealth } from '@/hooks/useRelayHealth';
import { useToast } from '@/hooks/useToast';
import { healthLabel, type RelayHealth } from '@/lib/relayHealth';
import {
  applyVelvetOverrides,
  normalizeRelayKey,
  setRelayOverride,
  type VelvetRelayMode,
} from '@/lib/velvetRelays';

/** The relays the user published on Nostr (NIP-65), as read from local config. */
interface PublishedRelay {
  url: string;
  read: boolean;
  write: boolean;
}

const MODE_LABEL: Record<VelvetRelayMode, string> = {
  both: 'Read & write',
  read: 'Read only',
  write: 'Write only',
};

/** The mode the user published for a relay, before any Velvet choice. */
function publishedMode(relay: PublishedRelay): VelvetRelayMode {
  if (relay.read && relay.write) return 'both';
  return relay.read ? 'read' : 'write';
}

/**
 * Status light for one relay. Colour is paired with a text label, so the state is
 * readable without colour. Checking shows a neutral light.
 */
function RelayLed({ health }: { health: RelayHealth | undefined }) {
  const status = health?.status ?? 'checking';
  const label = healthLabel(health);
  return (
    <span className={`velvet-relay-led velvet-relay-led-${status}${health?.provisional ? " velvet-relay-led-provisional" : ""}`}>
      <span className="velvet-relay-led-dot" aria-hidden="true" />
      <span className="velvet-relay-led-label">{label}</span>
    </span>
  );
}

/**
 * Lets the user choose which of their published relays Velvet uses on this device,
 * and whether to read, write, or both. Changes are local to Velvet. This component
 * never publishes a NIP-65 (kind 10002) event and never changes the Nostr relay list.
 */
export function VelvetRelayChooser({ published }: { published: PublishedRelay[] }) {
  const { config, updateConfig } = useAppContext();
  const { toast } = useToast();
  const overrides = config.velvetRelayOverrides ?? {};

  // Relays from the user's list that Velvet actually uses right now, after choices.
  const effective = applyVelvetOverrides(published, overrides);
  const effectiveKeys = new Set(effective.map((relay) => normalizeRelayKey(relay.url)));

  // Health is checked for every published relay, including excluded ones, so the user can see
  // whether a relay is worth including again.
  const health = useRelayHealth(published.map((relay) => relay.url));

  const update = (url: string, change: Parameters<typeof setRelayOverride>[2]) => {
    updateConfig((current) => ({
      ...current,
      velvetRelayOverrides: setRelayOverride(current.velvetRelayOverrides ?? {}, url, change),
    }));
  };

  const resetAll = () => {
    updateConfig((current) => ({ ...current, velvetRelayOverrides: {} }));
    toast({ title: 'Velvet relay choices reset', description: 'Velvet uses your published relay list again.' });
  };

  if (published.length === 0) {
    return (
      <p className="velvet-composer-note">
        You have no published relay list, so Velvet uses its default relays. Your choices here apply to Velvet only.
      </p>
    );
  }

  const hasChoices = Object.keys(overrides).length > 0;

  return (
    <div className="velvet-relay-chooser">
      <p className="velvet-composer-note">
        Choose which relays Velvet uses on this device. This does not change your relay list on Nostr, and other apps are not affected.
      </p>

      <ul className="velvet-relay-list" aria-label="Relays published on your Nostr account">
        {published.map((relay) => {
          const key = normalizeRelayKey(relay.url);
          const override = overrides[key];
          const included = !override?.excluded;
          const mode: VelvetRelayMode = override?.mode ?? publishedMode(relay);
          const inUse = effectiveKeys.has(key);
          return (
            <li key={relay.url} className={`velvet-relay-item ${included ? '' : 'velvet-relay-excluded'}`}>
              <div className="velvet-relay-main">
                <Globe size={14} aria-hidden="true" />
                <span className="velvet-relay-url">{relay.url}</span>
                <RelayLed health={health[relay.url]} />
                <span className="velvet-relay-status">{!included ? 'Excluded' : inUse ? 'In use' : 'Not in use'}</span>
              </div>
              <div className="velvet-relay-controls">
                <label className="velvet-relay-include">
                  <input
                    type="checkbox"
                    checked={included}
                    onChange={(event) => update(relay.url, { excluded: !event.target.checked })}
                  />
                  <span>Use on Velvet</span>
                </label>
                <label className="velvet-relay-mode">
                  <span className="visually-hidden">Access for {relay.url}</span>
                  <select
                    value={mode}
                    disabled={!included}
                    onChange={(event) => update(relay.url, { mode: event.target.value as VelvetRelayMode })}
                  >
                    {(Object.keys(MODE_LABEL) as VelvetRelayMode[]).map((option) => (
                      <option key={option} value={option}>{MODE_LABEL[option]}</option>
                    ))}
                  </select>
                </label>
              </div>
            </li>
          );
        })}
      </ul>

      {effective.length === 0 && (
        <p className="error-message" role="alert">Velvet has no relays selected. Include at least one relay to load posts.</p>
      )}

      {hasChoices && (
        <div className="velvet-composer-actions">
          <Button type="button" variant="outline" size="sm" onClick={resetAll}>
            <RotateCcw size={14} /> Use my published relays
          </Button>
        </div>
      )}
    </div>
  );
}
