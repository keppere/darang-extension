import { Button, Input } from '@host/renderer/ui';

interface FontSizeOptionProps {
  label?: string;
  value: number;
  onChange: (fontSize: number) => void;
  min?: number;
  max?: number;
}

const PRESETS = [
  { label: 'S', size: 24 },
  { label: 'M', size: 32 },
  { label: 'L', size: 48 },
  { label: 'XL', size: 64 }
];

export function FontSizeOption({
  label = 'Font Size (px)',
  value,
  onChange,
  min = 14,
  max = 96
}: FontSizeOptionProps) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-text-muted text-[10px] font-medium uppercase">{label}</label>
      <div className="flex items-center gap-2">
        <Input
          type="number"
          min={min}
          max={max}
          className="w-24"
          value={String(value)}
          onChange={e => onChange(parseInt(e.target.value) || min)}
        />
        <div className="flex items-center gap-1">
          {PRESETS.map(preset => (
            <Button
              key={preset.label}
              variant={value === preset.size ? 'primary' : 'secondary'}
              size="sm"
              className="h-7! px-2! font-mono text-xs!"
              onClick={() => onChange(preset.size)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
