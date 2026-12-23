// ──────────────────────────────────────────────
// The JSON viewer and editor for `ReJSON-RL` keys (R11 #487): the value at a path, pretty-printed, and, where the
// server has `JSON.SET`/`JSON.DEL` and the connection is not read-only, edit or delete that path. A save is compared
// in the worker with what this pane loaded, so a change made elsewhere fails it and the pane reloads.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PenLine, RefreshCw, Trash2 } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { extensionInvoke } from '@host/renderer/ipc';
import { Button, Dialog, Input, LogoLoader } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { REDIS_JSON_TYPE, type RedisModuleFeatures } from '@ext/dialect-redis/shared/redisModules';
import { tryPrettyJson } from './redisKeysFormat';
import { useRedisModuleFeatures } from './useRedisModuleFeatures';

interface JsonTarget {
  readonly connectionId: string;
  readonly database: number;
  /** The key's bytes, base64. */
  readonly key: string;
}

/**
 * A key whose type has no built-in viewer: a `ReJSON-RL` key gets the JSON viewer where the server has `JSON.GET`
 * (decision Q6); anything else says so.
 */
export function RedisOtherValue(props: {
  readonly redisType: string;
  readonly target: JsonTarget | undefined;
  readonly editable: boolean;
  readonly onKeyChanged: () => void;
}) {
  const { redisType, target } = props;
  if (redisType === REDIS_JSON_TYPE && target) return <JsonValue {...props} target={target} />;
  return <NoViewer redisType={redisType} />;
}

function NoViewer({ redisType }: { readonly redisType: string }) {
  return (
    <div
      data-testid="redis-value-other"
      className="text-text-secondary flex flex-1 items-center justify-center p-6 text-sm"
    >
      No viewer for type {redisType} yet.
    </div>
  );
}

function JsonValue(props: {
  readonly redisType: string;
  readonly target: JsonTarget;
  readonly editable: boolean;
  readonly onKeyChanged: () => void;
}) {
  const features = useRedisModuleFeatures(props.target.connectionId);
  if (!features) return <Loading />;
  if (!features.jsonGet) return <NoViewer redisType={props.redisType} />;
  return (
    <RedisJsonViewer
      connectionId={props.target.connectionId}
      database={props.target.database}
      keyBytes={props.target.key}
      features={features}
      editable={props.editable}
      onKeyChanged={props.onKeyChanged}
    />
  );
}

function Loading() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <LogoLoader size="sm" />
    </div>
  );
}

export interface RedisJsonViewerProps {
  readonly connectionId: string;
  readonly database: number;
  /** The key's bytes, base64. */
  readonly keyBytes: string;
  readonly features: RedisModuleFeatures;
  readonly editable: boolean;
  /** The key is gone or changed type: the key list should reload it. */
  readonly onKeyChanged: () => void;
}

type Load =
  | { status: 'loading' }
  | { status: 'ready'; json: string }
  | { status: 'missing' }
  | { status: 'error'; error: string };

export function RedisJsonViewer({
  connectionId,
  database,
  keyBytes,
  features,
  editable,
  onKeyChanged
}: RedisJsonViewerProps) {
  const [path, setPath] = useState('$');
  const [pathInput, setPathInput] = useState('$');
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const fetchValue = useCallback(
    (at: string) => {
      const mine = ++seq.current;
      extensionInvoke('redis:json-get', { connectionId, database, key: keyBytes, path: at }).then(
        value => {
          if (mine !== seq.current) return;
          setLoad(value ? { status: 'ready', json: value.json } : { status: 'missing' });
        },
        (err: unknown) => {
          if (mine === seq.current) setLoad({ status: 'error', error: errorMessage(err) });
        }
      );
    },
    [connectionId, database, keyBytes]
  );

  useEffect(() => fetchValue(path), [fetchValue, path]);

  const reload = () => {
    setLoad({ status: 'loading' });
    fetchValue(path);
  };

  const applyPath = (event: FormEvent) => {
    event.preventDefault();
    const next = pathInput.trim() || '$';
    if (next === path) {
      reload();
      return;
    }
    setLoad({ status: 'loading' });
    setPath(next);
  };

  const loaded = load.status === 'ready' ? load.json : null;
  // A `$…` path answers with the list of its matches; one match is edited as that value.
  const single = loaded !== null && path.startsWith('$') ? singleMatch(loaded) : loaded;

  const save = async (text: string) => {
    if (loaded === null) return;
    setBusy(true);
    setError(null);
    try {
      JSON.parse(text);
    } catch {
      setBusy(false);
      setError('That is not valid JSON.');
      return;
    }
    try {
      await extensionInvoke('redis:json-set', {
        connectionId,
        database,
        key: keyBytes,
        path,
        value: text,
        expected: loaded
      });
      setEditing(null);
      reload();
    } catch (err) {
      setError(errorMessage(err));
      if (/changed since it was loaded/.test(errorMessage(err))) reload();
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (loaded === null) return;
    const ok = await hostDialogs.confirm({
      title: path === '$' ? 'Delete this JSON document?' : 'Delete this path?',
      message:
        path === '$'
          ? 'Delete the whole document and its key?'
          : `Delete what ${path} matches from this document?`,
      confirmText: 'Delete',
      isDangerous: true
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await extensionInvoke('redis:json-del', {
        connectionId,
        database,
        key: keyBytes,
        path,
        expected: loaded
      });
      if (path === '$') onKeyChanged();
      else reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="redis-json-viewer" className="flex min-h-0 flex-1 flex-col">
      <form
        onSubmit={applyPath}
        className="border-border-subtle flex items-center gap-2 border-b px-3 py-1.5"
      >
        <Input
          size="sm"
          aria-label="JSON path"
          data-testid="redis-json-path"
          className="font-mono"
          value={pathInput}
          onChange={e => setPathInput(e.target.value)}
        />
        <Button type="submit" variant="secondary" size="sm">
          Read
        </Button>
        <Button
          type="button"
          variant="icon"
          size="sm"
          title="Reload"
          aria-label="Reload JSON"
          onClick={reload}
        >
          <RefreshCw size={13} className={load.status === 'loading' ? 'animate-spin' : undefined} />
        </Button>
        {editable && features.jsonSet && single !== null && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="redis-json-edit"
            disabled={busy}
            onClick={() => {
              setError(null);
              setEditing(tryPrettyJson(single) ?? single);
            }}
          >
            <PenLine size={13} /> Edit
          </Button>
        )}
        {editable && features.jsonDel && loaded !== null && (
          <Button
            type="button"
            variant="icon"
            size="sm"
            title="Delete this path"
            aria-label="Delete JSON path"
            data-testid="redis-json-delete"
            disabled={busy}
            onClick={() => void remove()}
          >
            <Trash2 size={13} />
          </Button>
        )}
      </form>
      {error && editing === null && <ErrorLine error={error} />}
      {load.status === 'loading' && <Loading />}
      {load.status === 'error' && <div className="text-status-error p-3 text-xs">{load.error}</div>}
      {load.status === 'missing' && (
        <div data-testid="redis-json-missing" className="text-text-secondary p-3 text-xs">
          Nothing at {path}.
        </div>
      )}
      {load.status === 'ready' && (
        <pre
          data-testid="redis-json-text"
          className="text-text-primary min-h-0 flex-1 overflow-auto p-3 font-mono text-xs"
        >
          {tryPrettyJson(load.json) ?? load.json}
        </pre>
      )}
      {editing !== null && (
        <JsonEditDialog
          path={path}
          initial={editing}
          busy={busy}
          error={error}
          onSave={text => void save(text)}
          onClose={() => {
            setEditing(null);
            setError(null);
          }}
        />
      )}
    </div>
  );
}

function ErrorLine({ error }: { readonly error: string }) {
  return (
    <div
      data-testid="redis-json-error"
      className="text-status-error border-border-subtle border-b px-3 py-1.5 text-xs"
    >
      {error}
    </div>
  );
}

/** `[x]` → `x` as text; null for no match or several. */
function singleMatch(json: string): string | null {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.length === 1 ? JSON.stringify(parsed[0]) : null;
  } catch {
    return null;
  }
}

function JsonEditDialog(props: {
  path: string;
  initial: string;
  busy: boolean;
  error: string | null;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(props.initial);
  return (
    <Dialog isOpen onClose={props.onClose} title={`Edit ${props.path}`} size="lg">
      <form
        className="flex min-h-0 flex-col"
        onSubmit={event => {
          event.preventDefault();
          props.onSave(text);
        }}
      >
        <Dialog.Body>
          <Input
            multiline
            rows={16}
            aria-label="JSON value"
            data-testid="redis-json-value"
            className="font-mono text-xs"
            spellCheck={false}
            value={text}
            onChange={e => setText(e.target.value)}
          />
          {props.error && (
            <div data-testid="redis-json-edit-error" className="text-status-error text-xs">
              {props.error}
            </div>
          )}
        </Dialog.Body>
        <Dialog.Footer>
          <Button type="button" variant="secondary" size="sm" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            loading={props.busy}
            data-testid="redis-json-save"
          >
            Save
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog>
  );
}
