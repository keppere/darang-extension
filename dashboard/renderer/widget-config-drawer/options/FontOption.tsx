import { Combobox } from '@host/renderer/ui';

interface FontOptionProps {
  label?: string;
  value: string;
  onChange: (fontFamily: string) => void;
}

const FONT_OPTIONS = [
  { value: 'default', label: 'Theme Default' },
  { value: 'Inter, sans-serif', label: 'Inter' },
  { value: 'Roboto, sans-serif', label: 'Roboto' },
  { value: 'Arial, sans-serif', label: 'Arial' },
  { value: 'Georgia, serif', label: 'Georgia' },
  { value: 'Courier New, monospace', label: 'Monospace' }
];

export function FontOption({ label = 'Value Font', value, onChange }: FontOptionProps) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-text-muted text-[10px] font-medium uppercase">{label}</label>
      <Combobox
        options={FONT_OPTIONS}
        value={value || 'default'}
        onChange={val => onChange(val === 'default' ? '' : val)}
      />
    </div>
  );
}
