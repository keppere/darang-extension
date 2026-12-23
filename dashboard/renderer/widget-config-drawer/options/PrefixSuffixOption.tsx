import { Input } from '@host/renderer/ui';

interface PrefixSuffixOptionProps {
  prefix: string;
  suffix: string;
  onPrefixChange: (prefix: string) => void;
  onSuffixChange: (suffix: string) => void;
}

export function PrefixSuffixOption({
  prefix,
  suffix,
  onPrefixChange,
  onSuffixChange
}: PrefixSuffixOptionProps) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <Input
        label="Prefix"
        placeholder="e.g. $ or #"
        value={prefix || ''}
        onChange={e => onPrefixChange(e.target.value)}
      />
      <Input
        label="Suffix / Unit"
        placeholder="e.g. ms or % or Meters"
        value={suffix || ''}
        onChange={e => onSuffixChange(e.target.value)}
      />
    </div>
  );
}
