import { useState, type MouseEvent, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';

interface PopupChoiceProps<T extends string> {
  /** What is chosen, for a screen reader: "View". */
  readonly label: string;
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly testId: string;
  readonly disabled?: boolean;
  readonly onChange: (value: T) => void;
}

/** A choice that shows only what is chosen, and the rest when it is pressed. */
export function PopupChoice<T extends string>({
  label,
  value,
  options,
  testId,
  disabled,
  onChange
}: PopupChoiceProps<T>) {
  const chosen = options.find(option => option.value === value);
  return (
    <PopupMenuButton
      label={`${label}: ${chosen?.label ?? value}`}
      testId={testId}
      disabled={disabled}
      items={() =>
        options.map(option => ({
          label: option.label,
          active: option.value === value,
          icon: option.value === value ? <Check size={12} /> : ' ',
          onClick: () => onChange(option.value)
        }))
      }
    >
      {chosen?.label ?? value}
      <ChevronDown size={12} aria-hidden="true" />
    </PopupMenuButton>
  );
}

interface PopupMenuButtonProps {
  readonly label: string;
  readonly testId: string;
  readonly disabled?: boolean;
  readonly variant?: 'ghost' | 'secondary' | 'icon';
  /** Called when the menu opens. */
  readonly items: () => MenuItem[];
  readonly children: ReactNode;
}

/** A button that opens a menu at its own edge. */
export function PopupMenuButton({
  label,
  testId,
  disabled,
  variant = 'ghost',
  items,
  children
}: PopupMenuButtonProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  const open = (event: MouseEvent<HTMLElement>) => {
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    setMenu({ x: left, y: bottom + 2, items: items() });
  };
  return (
    <>
      <Button
        variant={variant}
        size="sm"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        data-testid={testId}
        disabled={disabled}
        onClick={open}
      >
        {children}
      </Button>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(undefined)} />}
    </>
  );
}
