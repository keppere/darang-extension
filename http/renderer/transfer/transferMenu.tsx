import { useState } from 'react';
import { ArrowDownUp, Download, Terminal, Upload } from 'lucide-react';
import { Button, ContextMenu, type MenuItem } from '@host/renderer/ui';
import { openExport } from './export.store';
import { copyAsCurl } from './exportRequest';
import { openImport } from './import.store';

export const collectionTransferItems = (collectionId: string): MenuItem[] => [
  {
    label: 'Import…',
    icon: <Download size={13} />,
    onClick: () => openImport({ collectionId })
  },
  {
    label: 'Export Collection…',
    icon: <Upload size={13} />,
    onClick: () => void openExport(collectionId)
  }
];

export const curlItems = (collectionId: string, requestId: string): MenuItem[] => [
  {
    label: 'Copy as cURL',
    icon: <Terminal size={13} />,
    onClick: () => void copyAsCurl({ collectionId, requestId })
  },
  {
    label: 'Copy as cURL with Secret Values',
    icon: <Terminal size={13} />,
    onClick: () => void copyAsCurl({ collectionId, requestId }, { withValues: true })
  }
];

/** A button that opens a menu below it. */
export function TransferButton({ label, items }: { label: string; items: () => MenuItem[] }) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] }>();
  return (
    <>
      <Button
        variant="icon"
        size="sm"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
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
