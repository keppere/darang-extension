import { Code, Download, Terminal, Upload } from 'lucide-react';
import type { MenuItem } from '@host/renderer/ui';
import { collectionFolderItems } from '../folder/folderMenu';
import { openExport } from './export.store';
import { copyAsCurl } from './exportRequest';
import { openImport } from './import.store';
import { openRequestCode } from './requestCode.store';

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
  },
  { divider: true },
  ...collectionFolderItems(collectionId)
];

export const requestCopyItems = (collectionId: string, requestId: string): MenuItem[] => [
  {
    label: 'Copy as cURL',
    icon: <Terminal size={13} />,
    onClick: () => void copyAsCurl({ collectionId, requestId })
  },
  {
    label: 'Copy as cURL with Secret Values',
    icon: <Terminal size={13} />,
    onClick: () => void copyAsCurl({ collectionId, requestId }, { withValues: true })
  },
  {
    label: 'Copy as Code…',
    icon: <Code size={13} />,
    onClick: () => openRequestCode({ collectionId, requestId })
  }
];
