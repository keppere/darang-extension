import type { HttpRequestSettings } from '@ext/http/shared/collection.types';
import { protocolsOf } from '../live/messageEdits';
import { Input, Toggle } from '@host/renderer/ui';

export interface SettingsSectionProps {
  settings: HttpRequestSettings | undefined;
  onChange: (settings: HttpRequestSettings) => void;
  /** Of a WebSocket. */
  protocols?: {
    value: readonly string[];
    onChange: (protocols: string[] | undefined) => void;
    problem: string | undefined;
  };
}

export function SettingsSection({ settings, onChange, protocols }: SettingsSectionProps) {
  return (
    <div className="flex max-w-sm flex-col gap-3">
      {protocols && (
        <Input
          label="Protocols, separated by commas"
          size="sm"
          className="font-mono"
          placeholder="None"
          defaultValue={protocols.value.join(', ')}
          error={protocols.problem}
          onBlur={event => protocols.onChange(protocolsOf(event.target.value))}
        />
      )}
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
