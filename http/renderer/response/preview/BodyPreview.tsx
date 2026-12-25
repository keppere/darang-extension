import { useEffect, useState } from 'react';
import type { HttpReply } from '@ext/http/shared/send.types';
import { formatBytesKB } from '@host/renderer/platform';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';
import { previewDocument } from './previewDocument';
import type { PreviewKind } from './previewKind';

/** Laying out a longer page would hold up the window. */
const MAX_PAGE_BYTES = 2 * 1024 * 1024;

function toDataUrl(content: BlobPart, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('This image could not be read.'));
    reader.readAsDataURL(new Blob([content], { type }));
  });
}

/** The page's HTML, or the image's URL. */
async function loadPreview({ replyId, body }: HttpReply, kind: PreviewKind): Promise<string> {
  if (kind === 'image') {
    // A copy, since the bytes that crossed the bridge can be a view of shared memory for the types.
    const bytes = new Uint8Array(await httpApi.readImage(replyId));
    return toDataUrl(bytes, (body.contentType ?? '').split(';')[0].trim());
  }
  if (body.size > MAX_PAGE_BYTES) {
    throw new Error(`Only bodies up to ${formatBytesKB(MAX_PAGE_BYTES)} have a preview.`);
  }
  const { text } = await httpApi.readBody(replyId, 0, body.size);
  return kind === 'html' ? previewDocument(text) : toDataUrl(text, 'image/svg+xml');
}

interface BodyPreviewProps {
  /** For another reply, mount anew. */
  reply: HttpReply;
  kind: PreviewKind;
}

export function BodyPreview({ reply, kind }: BodyPreviewProps) {
  const [preview, setPreview] = useState<{ content: string } | { error: string }>();
  useEffect(() => {
    let isCurrent = true;
    loadPreview(reply, kind).then(
      content => isCurrent && setPreview({ content }),
      (err: unknown) => isCurrent && setPreview({ error: errorMessage(err) })
    );
    return () => {
      isCurrent = false;
    };
  }, [reply, kind]);

  if (!preview) return <div className="text-text-muted p-4 text-xs">Loading the preview…</div>;
  if ('error' in preview) {
    return (
      <div role="alert" className="text-text-secondary p-4 text-xs">
        {preview.error}
      </div>
    );
  }
  if (kind !== 'html') {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        <img
          src={preview.content}
          alt="The body of the reply"
          data-testid="http-body-image"
          className="max-h-full max-w-full object-contain"
          onError={() => setPreview({ error: 'This image cannot be shown. Save it to open it.' })}
        />
      </div>
    );
  }
  return (
    <>
      <p className="text-text-muted shrink-0 px-3 py-1.5 text-xs">
        Images, styles and scripts from other addresses are not loaded, and links lead nowhere.
      </p>
      {/* The page brings its own colours, made for a white sheet. */}
      <iframe
        sandbox=""
        srcDoc={preview.content}
        title="Preview of the reply"
        data-testid="http-body-preview"
        referrerPolicy="no-referrer"
        className="min-h-0 w-full flex-1 border-0 bg-[Canvas] [color-scheme:light]"
      />
    </>
  );
}
