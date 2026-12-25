import { useState } from 'react';
import type { HttpRequestSettings } from '@ext/http/shared/collection.types';
import { protocolsOf } from '../live/messageEdits';
import { Input, Toggle } from '@host/renderer/ui';

interface ProtocolsFieldProps {
  value: readonly string[];
  onChange: (protocols: string[] | undefined) => void;
  problem: string | undefined;
}

function ProtocolsField({ value, onChange, problem }: ProtocolsFieldProps) {
  const saved = value.join(', ');
  const [typed, setTyped] = useState(saved);
  // What is typed has commas and spaces that are not saved. A change from elsewhere replaces it.
  const isTyped = (protocolsOf(typed) ?? []).join(', ') === saved;
  return (
    <Input
      label="Protocols, separated by commas"
      size="sm"
      className="font-mono"
      placeholder="None"
      value={isTyped ? typed : saved}
      error={problem}
      onChange={({ target }) => {
        setTyped(target.value);
        onChange(protocolsOf(target.value));
      }}
    />
  );
}

export interface SettingsSectionProps {
  settings: HttpRequestSettings | undefined;
  onChange: (settings: HttpRequestSettings) => void;
  /** Of a WebSocket. */
  protocols?: ProtocolsFieldProps;
}

export function SettingsSection({ settings, onChange, protocols }: SettingsSectionProps) {
  return (
    <div className="flex max-w-sm flex-col gap-3">
      {protocols && <ProtocolsField {...protocols} />}
      <Input
        label={protocols ? 'Give up connecting after (seconds)' : 'Give up after (seconds)'}
        size="sm"
        type="number"
        min={0}
        step="any"
        placeholder="No limit"
        value={settings?.timeoutMs === undefined ? '' : settings.timeoutMs / 1000}
        onChange={event => {
          const seconds = Number.parseFloat(event.target.value);
          onChange({
            ...settings,
            timeoutMs:
              Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds * 1000) : undefined
          });
        }}
      />
      <Toggle
        label="Follow redirects"
        checked={settings?.followRedirects !== false}
        onChange={event =>
          onChange({ ...settings, followRedirects: event.target.checked ? undefined : false })
        }
      />
    </div>
  );
}
