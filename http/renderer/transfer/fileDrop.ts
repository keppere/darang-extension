import type { DragEvent } from 'react';
import { openImport, readDroppedFile } from './import.store';

/** Whether files are dragged in from outside, rather than something of the app. */
export const hasFiles = ({ dataTransfer }: DragEvent): boolean =>
  dataTransfer.types.includes('Files');

export const droppedFile = (event: DragEvent): File | undefined =>
  hasFiles(event) ? event.dataTransfer.files[0] : undefined;

/** Handlers for a collection's tab: a file dropped anywhere on it is imported. */
export const importDropHandlers = (collectionId: string) => ({
  onDragOver(event: DragEvent): void {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  },
  onDrop(event: DragEvent): void {
    const file = droppedFile(event);
    if (!file) return;
    event.preventDefault();
    event.stopPropagation();
    openImport({ collectionId });
    void readDroppedFile(file);
  }
});
