import { useState } from 'react';
import { ArrowDownUp } from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';

interface TransferButtonProps {
  label: string;
  items: () => MenuItem[];
}

/** A button that opens a menu below it. */
export function TransferButton({ label, items }: TransferButtonProps) {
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
        <ArrowDownUp size={14} />
      </Button>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(undefined)} />
      )}
    </>
  );
}
