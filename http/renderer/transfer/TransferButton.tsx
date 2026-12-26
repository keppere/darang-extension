import { useState, type ReactNode } from 'react';
import { ArrowDownUp } from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';

interface TransferButtonProps {
  label: string;
  icon?: ReactNode;
  items: () => MenuItem[];
}

/** A button that opens a menu below it. */
export function TransferButton({
  label,
  icon = <ArrowDownUp size={14} />,
  items
}: TransferButtonProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  return (
    <>
      <Button
        variant="icon"
        size="sm"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu !== undefined}
        onClick={event => {
          const { left, bottom } = event.currentTarget.getBoundingClientRect();
          setMenu({ x: left, y: bottom + 2, items: items() });
        }}
      >
        {icon}
      </Button>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(undefined)} />
      )}
    </>
  );
}
