import { lazy, Suspense } from 'react';
import type { TextBoxProps } from '@host/renderer/textEditor';

const TextBox = lazy(async () => ({
  default: (await import('@host/renderer/textEditor')).TextBox
}));

/** The text editor, loaded when the first one is shown. */
export function LazyTextBox(props: TextBoxProps) {
  return (
    <div className="border-border min-h-32 flex-1 overflow-hidden rounded-md border">
      <Suspense fallback={<p className="text-text-muted p-2 text-xs">Loading the editor…</p>}>
        <TextBox {...props} />
      </Suspense>
    </div>
  );
}
