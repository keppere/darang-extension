// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEmptyScene } from '@ext/whiteboard/shared/format';

const showSaveDialogMock = vi.fn();
const fileWriteMock = vi.fn();
const renderPngMock = vi.fn();

vi.mock('@host/renderer/files', () => ({
  showSaveFileDialog: (req: unknown) => showSaveDialogMock(req),
  writeLocalFile: (filePath: string, content: Uint8Array) => fileWriteMock({ filePath, content })
}));

vi.mock('@ext/whiteboard/renderer/render/exportPng', () => ({
  renderSceneToPngBlob: (scene: unknown, opts: unknown) => renderPngMock(scene, opts)
}));

const { WhiteboardExportDialog } = await import('./WhiteboardExportDialog');

describe('WhiteboardExportDialog', () => {
  const sampleScene = {
    ...createEmptyScene(),
    elements: [
      {
        id: 'el-1',
        type: 'rectangle' as const,
        x: 0,
        y: 0,
        width: 100,
        height: 60,
        angle: 0,
        seed: 1,
        style: {
          strokeColor: 'default' as const,
          backgroundColor: 'transparent' as const,
          fillStyle: 'solid' as const,
          strokeWidth: 2,
          strokeStyle: 'solid' as const,
          roughness: 1,
          opacity: 100,
          cornerStyle: 'round' as const
        }
      }
    ]
  };
  const fakeElements = {} as never;

  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.dataset.theme = 'light';
    renderPngMock.mockResolvedValue(
      new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
    );
  });

  afterEach(cleanup);

  it('defaults to light background and 1x scale, maps Dark to dark-dimmed, and saves PNG bytes', async () => {
    const onClose = vi.fn();
    showSaveDialogMock.mockResolvedValueOnce('/tmp/architecture.png');
    fileWriteMock.mockResolvedValueOnce(undefined);

    render(
      <WhiteboardExportDialog
        isOpen
        onClose={onClose}
        title="System Diagram"
        scene={sampleScene}
        elements={fakeElements}
      />
    );

    const saveBtn = screen.getByTestId('whiteboard-export-save-btn');
    fireEvent.click(saveBtn);
    await vi.waitFor(() => expect(fileWriteMock).toHaveBeenCalledTimes(1));

    expect(renderPngMock).toHaveBeenCalledWith(
      sampleScene,
      expect.objectContaining({ theme: 'light', transparent: false, scale: 1 })
    );
    expect(fileWriteMock).toHaveBeenCalledWith({
      filePath: '/tmp/architecture.png',
      content: new Uint8Array([137, 80, 78, 71])
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Switch to Dark and 2x scale
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    fireEvent.click(screen.getByRole('radio', { name: '2x' }));

    showSaveDialogMock.mockResolvedValueOnce('/tmp/dark-2x.png');
    fireEvent.click(screen.getByTestId('whiteboard-export-save-btn'));
    await vi.waitFor(() => expect(fileWriteMock).toHaveBeenCalledTimes(2));

    expect(renderPngMock).toHaveBeenLastCalledWith(
      sampleScene,
      expect.objectContaining({ theme: 'dark-dimmed', transparent: false, scale: 2 })
    );
  });

  it('copies PNG blob to clipboard using ClipboardItem and handles transparent background', async () => {
    const writeMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: writeMock }
    });
    class MockClipboardItem {
      constructor(public readonly items: Record<string, Blob>) {}
    }
    vi.stubGlobal('ClipboardItem', MockClipboardItem);

    render(
      <WhiteboardExportDialog
        isOpen
        onClose={vi.fn()}
        title="System Diagram"
        scene={sampleScene}
        elements={fakeElements}
      />
    );

    document.documentElement.dataset.theme = 'dark-dimmed';
    fireEvent.click(screen.getByRole('radio', { name: 'Transparent' }));
    fireEvent.click(screen.getByTestId('whiteboard-export-copy-btn'));

    await vi.waitFor(() => expect(writeMock).toHaveBeenCalledTimes(1));
    expect(renderPngMock).toHaveBeenCalledWith(
      sampleScene,
      expect.objectContaining({ theme: 'light', transparent: true })
    );
    expect(screen.getByTestId('whiteboard-export-status').textContent).toContain(
      'Copied PNG to clipboard'
    );

    vi.unstubAllGlobals();
  });
});
