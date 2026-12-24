import type { ValueMapping } from '@shared/types/query.types';
import { Plus, Trash2, X } from 'lucide-react';
import { Button, Combobox, Input } from '@host/renderer/ui';
import { resolveCssColorHex } from '@host/renderer/themeColors';
import { optionalNumber } from './optionalNumber';

interface ValueMappingsEditorProps {
  mappings: ValueMapping[];
  setMappings: (mappings: ValueMapping[]) => void;
}

const TYPE_OPTIONS: { value: ValueMapping['type']; label: string }[] = [
  { value: 'value', label: 'Value' },
  { value: 'range', label: 'Range' },
  { value: 'regex', label: 'Regex' },
  { value: 'special', label: 'Special' }
];

const SPECIAL_OPTIONS: { value: NonNullable<ValueMapping['match']>; label: string }[] = [
  { value: 'null', label: 'Null' },
  { value: 'empty', label: 'Empty text' },
  { value: 'nan', label: 'NaN' },
  { value: 'true', label: 'True' },
  { value: 'false', label: 'False' }
];

/**
 * Value mappings: each row matches a value (exactly, in a range, by pattern, or a special value such as
 * null) and shows other text and/or a color instead. The first row that matches wins.
 */
export function ValueMappingsEditor({ mappings, setMappings }: ValueMappingsEditorProps) {
  const update = (index: number, patch: Partial<ValueMapping>) =>
    setMappings(mappings.map((m, i) => (i === index ? { ...m, ...patch } : m)));

  const changeType = (index: number, type: ValueMapping['type']) => {
    const { text, color } = mappings[index];
    const fresh: ValueMapping =
      type === 'special' ? { type, match: 'null', text, color } : { type, text, color };
    setMappings(mappings.map((m, i) => (i === index ? fresh : m)));
  };

  return (
    <div className="flex flex-col gap-2">
      {mappings.length === 0 && (
        <p className="text-text-muted text-[11px]">
          Show other text or a color for some values, for example 0 as “Down” in red.
        </p>
      )}

      {mappings.map((m, i) => {
        const hexColor = m.color ? resolveCssColorHex(m.color) : '';
        return (
          <div
            key={i}
            className="border-border bg-bg-base flex flex-col gap-1.5 rounded border p-2"
            data-testid="value-mapping-row"
          >
            <div className="flex items-center gap-1.5">
              <div className="w-24 shrink-0">
                <Combobox
                  options={TYPE_OPTIONS}
                  value={m.type}
                  onChange={val => changeType(i, val as ValueMapping['type'])}
                />
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-1">
                {m.type === 'value' && (
                  <Input
                    size="sm"
                    aria-label="Value"
                    placeholder="Value"
                    value={m.value ?? ''}
                    onChange={e => update(i, { value: e.target.value })}
                  />
                )}
                {m.type === 'range' && (
                  <>
                    <Input
                      size="sm"
                      type="number"
                      aria-label="From"
                      placeholder="From"
                      value={m.from !== undefined ? String(m.from) : ''}
                      onChange={e => update(i, { from: optionalNumber(e.target.value) })}
                    />
                    <Input
                      size="sm"
                      type="number"
                      aria-label="To"
                      placeholder="To"
                      value={m.to !== undefined ? String(m.to) : ''}
                      onChange={e => update(i, { to: optionalNumber(e.target.value) })}
                    />
                  </>
                )}
                {m.type === 'regex' && (
                  <Input
                    size="sm"
                    aria-label="Pattern"
                    placeholder="Pattern, e.g. ^err"
                    value={m.pattern ?? ''}
                    onChange={e => update(i, { pattern: e.target.value })}
                  />
                )}
                {m.type === 'special' && (
                  <Combobox
                    options={SPECIAL_OPTIONS}
                    value={m.match ?? 'null'}
                    onChange={val => update(i, { match: val as ValueMapping['match'] })}
                  />
                )}
              </div>
              <Button
                type="button"
                variant="icon"
                size="sm"
                className="h-6! w-6! shrink-0"
                title="Remove mapping"
                aria-label="Remove mapping"
                icon={<Trash2 size={12} />}
                onClick={() => setMappings(mappings.filter((_, j) => j !== i))}
              />
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-text-muted w-24 shrink-0 text-right text-[10px]">shows as</span>
              <Input
                size="sm"
                aria-label="Display text"
                placeholder="Same text"
                value={m.text ?? ''}
                onChange={e => update(i, { text: e.target.value || undefined })}
              />
              <input
                type="color"
                aria-label="Color"
                title="Color"
                value={hexColor.startsWith('#') && hexColor.length === 7 ? hexColor : '#808080'}
                onChange={e => update(i, { color: e.target.value })}
                className={`h-6 w-7 shrink-0 cursor-pointer rounded border-none bg-transparent ${
                  m.color ? '' : 'opacity-40'
                }`}
              />
              {m.color && (
                <Button
                  type="button"
                  variant="icon"
                  size="sm"
                  className="h-6! w-6! shrink-0"
                  title="No color"
                  aria-label="Clear color"
                  icon={<X size={12} />}
                  onClick={() => update(i, { color: undefined })}
                />
              )}
            </div>
          </div>
        );
      })}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setMappings([...mappings, { type: 'value', value: '' }])}
        className="text-accent h-6! justify-start! px-1! text-[11px]!"
      >
        <Plus size={12} className="mr-1" />
        Add value mapping
      </Button>
    </div>
  );
}
