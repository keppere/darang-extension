import type { HttpRequestSettings } from '@ext/http/shared/collection.types';
import { Input, Toggle } from '@host/renderer/ui';

export interface SettingsSectionProps {
  settings: HttpRequestSettings | undefined;
  onChange: (settings: HttpRequestSettings) => void;
}

export function SettingsSection({ settings, onChange }: SettingsSectionProps) {
  return (
    <div className="flex max-w-sm flex-col gap-3">
      <Input
        label="Give up after (seconds)"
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
