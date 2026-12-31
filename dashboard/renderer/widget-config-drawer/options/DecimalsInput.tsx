import { Input } from '@host/renderer/ui';

const MAX_DECIMALS = 10;

interface DecimalsInputProps {
  label: string;
  /** Undefined: automatic, numbers are written as they are. */
  decimals: number | undefined;
  setDecimals: (decimals: number | undefined) => void;
}

export function DecimalsInput({ label, decimals, setDecimals }: DecimalsInputProps) {
  return (
    <Input
      label={label}
      type="number"
      min="0"
      max={String(MAX_DECIMALS)}
      value={decimals === undefined ? '' : String(decimals)}
      onChange={e => {
        const typed = parseInt(e.target.value, 10);
        setDecimals(isNaN(typed) ? undefined : Math.max(0, Math.min(MAX_DECIMALS, typed)));
      }}
      placeholder="Automatic"
    />
  );
}
