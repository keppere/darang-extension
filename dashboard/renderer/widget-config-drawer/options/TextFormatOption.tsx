import { AlignLeft, AlignCenter, AlignRight } from 'lucide-react';
import { Button } from '@host/renderer/ui';

interface TextFormatOptionProps {
  label?: string;
  bold?: boolean;
  italic?: boolean;
  alignment?: 'left' | 'center' | 'right';
  onToggleBold: () => void;
  onToggleItalic: () => void;
  onAlignmentChange: (alignment: 'left' | 'center' | 'right') => void;
}

export function TextFormatOption({
  label = 'Value Format & Alignment',
  bold = true,
  italic = false,
  alignment = 'left',
  onToggleBold,
  onToggleItalic,
  onAlignmentChange
}: TextFormatOptionProps) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-text-muted text-[10px] font-medium uppercase">{label}</label>
      <div className="flex items-center gap-2">
        {/* Bold & Italic */}
        <div className="border-border bg-bg-surface-low flex items-center gap-0.5 rounded border p-0.5">
          <Button
            variant={bold ? 'primary' : 'ghost'}
            size="sm"
            className="h-7! w-7! p-0! font-bold"
            title="Bold"
            onClick={onToggleBold}
          >
            B
          </Button>
          <Button
            variant={italic ? 'primary' : 'ghost'}
            size="sm"
            className="h-7! w-7! p-0! font-serif italic"
            title="Italic"
            onClick={onToggleItalic}
          >
            I
          </Button>
        </div>

        {/* Text Alignment */}
        <div className="border-border bg-bg-surface-low flex flex-1 items-center gap-1 rounded border p-0.5">
          <Button
            variant={alignment === 'left' ? 'primary' : 'ghost'}
            size="sm"
            className="h-7! flex-1 px-2!"
            title="Align Left"
            icon={<AlignLeft size={13} />}
            onClick={() => onAlignmentChange('left')}
          />
          <Button
            variant={alignment === 'center' ? 'primary' : 'ghost'}
            size="sm"
            className="h-7! flex-1 px-2!"
            title="Align Center"
            icon={<AlignCenter size={13} />}
            onClick={() => onAlignmentChange('center')}
          />
          <Button
            variant={alignment === 'right' ? 'primary' : 'ghost'}
            size="sm"
            className="h-7! flex-1 px-2!"
            title="Align Right"
            icon={<AlignRight size={13} />}
            onClick={() => onAlignmentChange('right')}
          />
        </div>
      </div>
    </div>
  );
}
