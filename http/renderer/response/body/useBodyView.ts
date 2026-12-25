import { useEffect, useState } from 'react';
import type { HttpBodyView, HttpOpenedBodyView } from '@ext/http/shared/send.types';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';

const TYPING_PAUSE_MS = 300;

export type OpenedView =
  /** `isPending`: another view was asked for, and this is the last one there is. */
  | { kind: 'ready'; bodyId: string; count?: number; isPending: boolean }
  | { kind: 'loading' }
  | { kind: 'failed'; message: string };

const failureOf = (opened: Extract<HttpOpenedBodyView, { ok: false }>): string => {
  switch (opened.reason) {
    case 'bad-filter':
      return opened.message;
    case 'too-large':
      return 'This body is too long to format.';
    case 'not-formattable':
      return 'This body could not be formatted. Its type and its content do not match.';
    default:
      return opened satisfies never;
  }
};

/** A reply's body shown another way, or as it came without a `view`. */
export function useBodyView(replyId: string, view: HttpBodyView | undefined): OpenedView {
  const wanted = JSON.stringify([replyId, view]);
  const [opened, setOpened] = useState<{ wanted: string; replyId: string; result: OpenedView }>();
  useEffect(() => {
    const [, asked] = JSON.parse(wanted) as [string, HttpBodyView | null];
    if (!asked) return;
    let isCurrent = true;
    const open = async (): Promise<OpenedView> => {
      try {
        const result = await httpApi.openBodyView(replyId, asked);
        return result.ok
          ? { kind: 'ready', bodyId: result.viewId, count: result.count, isPending: false }
          : { kind: 'failed', message: failureOf(result) };
      } catch (err) {
        return { kind: 'failed', message: errorMessage(err) };
      }
    };
    const timer = setTimeout(
      () => {
        void open().then(result => {
          if (isCurrent) setOpened({ wanted, replyId, result });
        });
      },
      asked.kind === 'filter' ? TYPING_PAUSE_MS : 0
    );
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [replyId, wanted]);
  if (!view) return { kind: 'ready', bodyId: replyId, isPending: false };
  if (opened?.wanted === wanted) return opened.result;
  if (opened?.replyId === replyId && opened.result.kind === 'ready') {
    return { ...opened.result, isPending: true };
  }
  return { kind: 'loading' };
}
