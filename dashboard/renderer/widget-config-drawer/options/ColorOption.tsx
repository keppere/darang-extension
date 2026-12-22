import { ColorPicker } from '@host/renderer/ui';
import { useThemeSwatches } from '../CustomizeTab';

interface ColorOptionProps {
  label: string;
  value: string;
  onChange: (color: string) => void;
  allowNone?: boolean;
  noneValue?: string;
}

export function ColorOption({
  label,
  value,
  onChange,
  allowNone = true,
  noneValue = ''
}: ColorOptionProps) {
  const themeSwatches = useThemeSwatches();

  return (
    <div className="flex flex-col gap-1">
      <label className="text-text-muted text-[10px] font-medium uppercase">{label}</label>
      <ColorPicker
        allowNone={allowNone}
        noneValue={noneValue}
        themeSwatches={themeSwatches}
        themeLabel="DARANG"
        value={value}
        onChange={onChange}
      />
    </div>
  );
}
