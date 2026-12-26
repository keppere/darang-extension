import type { HttpReply } from '@ext/http/shared/send.types';
import { bodyFormatOf } from '@ext/http/shared/bodyFormat';

export type PreviewKind = 'html' | 'svg' | 'image';

/** How a body can be looked at, if at all. */
export function previewKindOf({
  isText,
  contentType,
  firstPart
}: HttpReply['body']): PreviewKind | undefined {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  if (type === 'image/svg+xml') return isText ? 'svg' : undefined;
  if (!isText) return /^image\/[a-z0-9.+-]+$/.test(type) ? 'image' : undefined;
  return bodyFormatOf(contentType, firstPart?.text ?? '') === 'html' ? 'html' : undefined;
}
