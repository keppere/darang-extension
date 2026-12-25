import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { Checkbox } from '@host/renderer/ui';
import { AccordionSection } from '../AccordionSection';
import { resolveCssColorHex } from '@host/renderer/themeColors';

interface CandlestickOptionsSectionProps {
  isOpen: boolean;
  onToggle: () => void;
  options: DashboardWidgetOptions;
  setOptions: (opts: DashboardWidgetOptions) => void;
}

export function CandlestickOptionsSection({
  isOpen,
  onToggle,
  options,
  setOptions
}: CandlestickOptionsSectionProps) {
  const opt = <K extends keyof DashboardWidgetOptions>(key: K, val: DashboardWidgetOptions[K]) =>
    setOptions({ ...options, [key]: val });

  return (
    <AccordionSection title="Candlestick" isOpen={isOpen} onToggle={onToggle}>
      <div className="flex flex-col gap-3">
        <Checkbox
          checked={!!options.candleShowVolume}
          onChange={e => opt('candleShowVolume', e.target.checked)}
          label="Show volume under the candles"
        />
        <span className="text-text-muted -mt-2 text-[10px]">
          Pick the volume column under Setup › Data Mappings if its name doesn't say volume
        </span>
        <div className="flex items-center gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-text-muted text-[10px] uppercase">Bull (up) color</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={options.candleUpColor || resolveCssColorHex('var(--color-success)')}
                onChange={e => opt('candleUpColor', e.target.value)}
                className="h-7 w-10 cursor-pointer rounded border-none bg-transparent"
              />
              <span className="text-text-muted font-mono text-[10px]">
                {options.candleUpColor || resolveCssColorHex('var(--color-success)')}
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Bear (down) color</label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              value={options.candleDownColor || resolveCssColorHex('var(--color-error)')}
              onChange={e => opt('candleDownColor', e.target.value)}
              className="h-7 w-10 cursor-pointer rounded border-none bg-transparent"
            />
            <span className="text-text-muted font-mono text-[10px]">
              {options.candleDownColor || resolveCssColorHex('var(--color-error)')}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-text-muted text-[10px] uppercase">Wick color</label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              value={options.candleWickColor || resolveCssColorHex('var(--color-text-secondary)')}
              onChange={e => opt('candleWickColor', e.target.value)}
              className="h-7 w-10 cursor-pointer rounded border-none bg-transparent"
            />
            <span className="text-text-muted font-mono text-[10px]">
              {options.candleWickColor || resolveCssColorHex('var(--color-text-secondary)')}
            </span>
          </div>
        </div>
      </div>
    </AccordionSection>
  );
}
