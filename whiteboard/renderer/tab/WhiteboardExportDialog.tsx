import { useState } from 'react';
import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { Button, Dialog, SegmentedControl, type SegmentOption } from '@host/renderer/ui';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { renderSceneToPngBlob } from '@ext/whiteboard/renderer/render/exportPng';
import type { WhiteboardThemeId } from '@ext/whiteboard/renderer/render/theme';
import type { WhiteboardScene } from '@ext/whiteboard/shared/format';
import { errorMessage } from '@shared/utils/errors';

export type ExportBackgroundChoice = 'light' | 'dark' | 'transparent';
type ScaleChoice = '1' | '2';

export interface WhiteboardExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  scene: WhiteboardScene;
  elements: ElementRegistry;
  measureEnv?: MeasureEnv;
}

const BACKGROUND_OPTIONS: SegmentOption<ExportBackgroundChoice>[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'transparent', label: 'Transparent' }
];

const SCALE_OPTIONS: SegmentOption<ScaleChoice>[] = [
  { value: '1', label: '1x' },
  { value: '2', label: '2x' }
];

function resolveExportTheme(choice: ExportBackgroundChoice): {
  theme: WhiteboardThemeId;
  transparent: boolean;
} {
  switch (choice) {
    case 'light':
      return { theme: 'light', transparent: false };
    case 'dark':
      return { theme: 'dark-dimmed', transparent: false };
    case 'transparent':
      // Dark ink reads on the light pages a transparent image is usually pasted onto.
      return { theme: 'light', transparent: true };
  }
}

function sanitizeFileName(name: string): string {
  const cleaned = name.trim().replace(/[<>:"/\\|?*]+/g, '-');
  return cleaned || 'whiteboard';
}

export function WhiteboardExportDialog(props: WhiteboardExportDialogProps) {
  if (!props.isOpen) return null;
  return <WhiteboardExportDialogBody {...props} />;
}

function WhiteboardExportDialogBody({
  isOpen,
  onClose,
  title,
  scene,
  elements,
  measureEnv
}: WhiteboardExportDialogProps) {
  const [background, setBackground] = useState<ExportBackgroundChoice>('light');
  const [scale, setScale] = useState<ScaleChoice>('1');
  const [busy, setBusy] = useState<'save' | 'copy' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const isEmpty = scene.elements.length === 0;

  const renderBlob = async (): Promise<Blob> => {
    const { theme, transparent } = resolveExportTheme(background);
    const numericScale: 1 | 2 = scale === '2' ? 2 : 1;
    const blob = await renderSceneToPngBlob(scene, {
      theme,
      transparent,
      scale: numericScale,
      elements,
      measureEnv
    });
    if (!blob) {
      throw new Error('The whiteboard has no visible content to export.');
    }
    return blob;
  };

  const handleSaveToFile = async () => {
    setError(null);
    setStatusMessage(null);
    setBusy('save');
    try {
      const blob = await renderBlob();
      const filePath = await showSaveFileDialog({
        defaultPath: `${sanitizeFileName(title)}.png`,
        filters: [{ name: 'PNG Image', extensions: ['png'] }]
      });
      if (!filePath) return;
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await writeLocalFile(filePath, bytes);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleCopyToClipboard = async () => {
    setError(null);
    setStatusMessage(null);
    setBusy('copy');
    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) {
        throw new Error('Image clipboard copy is not available in this environment.');
      }
      const blob = await renderBlob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setStatusMessage('Copied PNG to clipboard.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={onClose} title="Export Whiteboard as PNG" size="sm">
      <Dialog.Body>
        <SegmentedControl
          label="Background"
          value={background}
          onChange={setBackground}
          options={BACKGROUND_OPTIONS}
          disabled={busy !== null}
        />

        <SegmentedControl
          label="Scale"
          value={scale}
          onChange={setScale}
          options={SCALE_OPTIONS}
          disabled={busy !== null}
        />

        {isEmpty && (
          <p className="text-text-muted m-0 text-xs">
            Add at least one shape or note to the whiteboard before exporting.
          </p>
        )}

        {error && (
          <p data-testid="whiteboard-export-error" className="text-error m-0 text-xs">
            {error}
          </p>
        )}

        {statusMessage && (
          <p data-testid="whiteboard-export-status" className="text-success m-0 text-xs">
            {statusMessage}
          </p>
        )}
      </Dialog.Body>

      <Dialog.Footer>
        <Button
          variant="secondary"
          disabled={isEmpty || busy !== null}
          loading={busy === 'copy'}
          onClick={() => void handleCopyToClipboard()}
          data-testid="whiteboard-export-copy-btn"
        >
          Copy to clipboard
        </Button>
        <Button
          variant="primary"
          disabled={isEmpty || busy !== null}
          loading={busy === 'save'}
          onClick={() => void handleSaveToFile()}
          data-testid="whiteboard-export-save-btn"
        >
          Save to file…
        </Button>
      </Dialog.Footer>
    </Dialog>
  );
}
