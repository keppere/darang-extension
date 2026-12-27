// ──────────────────────────────────────────────
// One key: its name, expiry and value, all edited in place and written by one Save. The drawer and the key's own tab
// both show it.
// ──────────────────────────────────────────────

import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { Button, LogoLoader } from '@host/renderer/ui';
import { writeHostClipboardText } from '@host/renderer/uiState';
import { confirmAndDeleteKeys } from '../deleteKeys';
import { KeyDetailHeader } from './KeyDetailHeader';
import { KeyFactFields } from './KeyFactFields';
import { KeySaveBar } from './KeySaveBar';
import { useDraftRecord, type RedisKeyTarget } from './redisDrafts.store';
import { withExpiry, withName } from './redisKeyDraft';
import { JSON_ROOT, RedisKeyValueView } from './RedisKeyValueView';
import { useRedisKeyDetail } from './useRedisKeyDetail';

function Notice({ children, testId }: { children: ReactNode; testId: string }) {
  return (
    <div
      role="alert"
      data-testid={testId}
      className="border-error bg-error-muted text-error flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs"
    >
      {children}
    </div>
  );
}

/** One key's: give it a `key` where it can go to another, so that nothing of the last one stays. */
export interface RedisKeyDetailProps {
  readonly target: RedisKeyTarget;
  readonly isReadOnly: boolean;
  /** The tab it is in: Ctrl+S comes with its id. */
  readonly tabId: string;
  /** Absent in the key's own tab, like `onClose`. */
  readonly onOpenInTab?: () => void;
  readonly onClose?: () => void;
}

export function RedisKeyDetail({
  target,
  isReadOnly,
  tabId,
  onOpenInTab,
  onClose
}: RedisKeyDetailProps) {
  // A change at a path is shown with that path, wherever and whenever the key is opened again.
  const draftPath = useDraftRecord(target)?.draft.text?.json?.path;
  const [pickedPath, setPickedPath] = useState(draftPath ?? JSON_ROOT);
  const jsonPath = draftPath ?? pickedPath;
  const [deleteError, setDeleteError] = useState<string>();
  const detail = useRedisKeyDetail(target, jsonPath);
  const { value, draft, problem, isSaving, failure, change, save } = detail;
  const { loaded } = value;
  const type = loaded?.info.type ?? 'none';
  const isEditable = !isReadOnly && !isSaving;

  const saveFromMenu = useEffectEvent((event: Event) => {
    if ((event as CustomEvent<{ tabId?: string }>).detail?.tabId !== tabId) return;
    // An open cell hands over what was typed when it loses the focus.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    void save();
  });
  useEffect(() => {
    const listener = (event: Event) => saveFromMenu(event);
    window.addEventListener('editor-save', listener);
    return () => window.removeEventListener('editor-save', listener);
  }, []);

  const deleteKey = async () => {
    const { connectionId, database, key } = target;
    setDeleteError(await confirmAndDeleteKeys({ connectionId, database }, [key]));
  };

  const isConflict = failure?.code === 'REDIS_CONFLICT';
  return (
    <div data-testid="redis-key-detail" className="bg-bg-panel flex h-full min-h-0 flex-col">
      <KeyDetailHeader
        info={loaded && type !== 'none' ? loaded.info : null}
        onDelete={isReadOnly || type === 'none' ? undefined : () => void deleteKey()}
        onCopyName={() => void writeHostClipboardText(target.key.display)}
        onReload={() => void value.reload()}
        onOpenInTab={onOpenInTab}
        onClose={onClose}
      />
      {(value.error || deleteError) && (
        <Notice testId="redis-key-error">
          <span className="min-w-0 flex-1 break-words">{value.error ?? deleteError}</span>
        </Notice>
      )}
      {failure && (
        <Notice testId="redis-key-save-error">
          <span className="min-w-0 flex-1 break-words">
            {isConflict
              ? 'This key changed on the server since it was loaded, so nothing was saved.'
              : failure.message}
          </span>
          {isConflict && (
            <Button
              size="sm"
              variant="secondary"
              data-testid="redis-key-reload-discard"
              onClick={detail.discardAndReload}
            >
              Reload and discard my changes
            </Button>
          )}
        </Notice>
      )}
      {!loaded && !value.error && (
        <div className="flex flex-1 items-center justify-center">
          <LogoLoader />
        </div>
      )}
      {loaded && type === 'none' && (
        <p className="text-text-secondary flex-1 px-3 py-3 text-xs" data-testid="redis-key-missing">
          This key no longer exists.
        </p>
      )}
      {loaded && type !== 'none' && (
        <>
          <KeyFactFields
            target={target}
            loaded={loaded}
            draft={draft}
            isEditable={isEditable}
            onName={name => change(withName(draft, target.key, name))}
            onExpiry={typed => change(withExpiry(draft, loaded.info.ttlMs, typed))}
          />
          <div className="flex min-h-0 flex-1 flex-col">
            <RedisKeyValueView
              target={target}
              loaded={loaded}
              detail={detail}
              isReadOnly={isReadOnly}
              jsonPath={jsonPath}
              onJsonPath={setPickedPath}
            />
          </div>
          {!isReadOnly && (
            <KeySaveBar
              draft={draft}
              problem={problem}
              isSaving={isSaving}
              onDiscard={detail.discard}
              onSave={() => void save()}
            />
          )}
        </>
      )}
    </div>
  );
}
