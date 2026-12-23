// ──────────────────────────────────────────────
// The Search tab (R11 #487): the database's Search indexes (`FT._LIST`), one index's definition and attributes
// (`FT.INFO`), and a query (`FT.SEARCH`, or `FT.AGGREGATE` where the server has it) with its rows in a grid. Each
// part shows only when its command exists (decision Q6): Valkey's bundle has no `FT.AGGREGATE`.
// ──────────────────────────────────────────────

import { useEffect, useState, type FormEvent } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { extensionInvoke } from '@host/renderer/ipc';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, Input, LogoLoader, SegmentedControl } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { tokenizeRedisDocument } from '@ext/dialect-redis/shared';
import type {
  RedisModuleFeatures,
  RedisSearchIndexInfo,
  RedisSearchQueryResult
} from '@ext/dialect-redis/shared/redisModules';
import { useRedisModuleFeatures } from '../keys/useRedisModuleFeatures';

type Mode = 'search' | 'aggregate';

/** The options typed after the query, split as the console splits a command line (quotes kept together). */
export function splitSearchOptions(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return tokenizeRedisDocument(`X ${trimmed}`)[0]?.args.slice(1) ?? [];
}

/**
 * Runs `load` whenever `key` changes or `reload` is called; null skips it. Data of the same `key` stays shown while it
 * reloads; data of another `key` does not.
 */
function useLoad<T>(load: (() => Promise<T>) | null, key: string) {
  const [version, setVersion] = useState(0);
  const want = `${key}#${version}`;
  const [state, setState] = useState<{
    key: string;
    want: string;
    data: T | null;
    error: string | null;
  }>({
    key: '',
    want: '',
    data: null,
    error: null
  });
  const enabled = load !== null;
  useEffect(() => {
    if (!load) return;
    let live = true;
    load().then(
      data => {
        if (live) setState({ key, want, data, error: null });
      },
      (err: unknown) => {
        if (live) setState({ key, want, data: null, error: errorMessage(err) });
      }
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `want` names everything `load` reads
  }, [want, enabled]);
  const sameKey = state.key === key;
  return {
    data: sameKey ? state.data : null,
    error: state.want === want ? state.error : null,
    loading: enabled && state.want !== want,
    reload: () => setVersion(v => v + 1)
  };
}

function IndexDetails({ info }: { info: RedisSearchIndexInfo }) {
  return (
    <div
      data-testid="redis-search-info"
      className="border-border-subtle flex flex-col gap-1 border-b px-3 py-2"
    >
      <div className="flex flex-wrap gap-x-4">
        <span>
          On <strong>{info.keyType}</strong> keys
          {info.prefixes.length > 0 && (
            <>
              {' '}
              starting with <span className="font-mono">{info.prefixes.join(', ')}</span>
            </>
          )}
        </span>
        <span data-testid="redis-search-docs">{info.numDocs} documents</span>
        {info.percentIndexed !== null && Number(info.percentIndexed) < 1 && (
          <span>{Math.round(Number(info.percentIndexed) * 100)}% indexed</span>
        )}
      </div>
      <div className="text-text-secondary flex flex-wrap gap-x-3">
        {info.fields.map(field => (
          <span key={field.name} className="font-mono">
            {field.alias ?? field.name}
            <span className="text-text-muted"> {field.type}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function ResultGrid({ result }: { result: RedisSearchQueryResult }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div data-testid="redis-search-total" className="text-text-secondary px-3 py-1.5">
        {result.total !== null ? `${result.total} in all` : ''} · {result.rows.length} shown
      </div>
      <table className="w-full border-collapse">
        <thead className="text-text-secondary text-left">
          <tr className="border-border-subtle border-b">
            {result.columns.map(column => (
              <th key={column} className="px-3 py-1 font-medium">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, i) => (
            <tr key={i} data-testid="redis-search-row" className="border-border-subtle border-b">
              {result.columns.map(column => (
                <td key={column} className="px-3 py-1 font-mono">
                  {row[column] ?? ''}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QueryPanel(props: { connectionId: string; index: string; features: RedisModuleFeatures }) {
  const { connectionId, index, features } = props;
  const [mode, setMode] = useState<Mode>('search');
  const [query, setQuery] = useState('*');
  const [options, setOptions] = useState('LIMIT 0 50');
  const [result, setResult] = useState<RedisSearchQueryResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResult(
        await extensionInvoke('redis:search-query', {
          connectionId,
          database: 0,
          index,
          mode,
          query: query.trim() || '*',
          args: splitSearchOptions(options)
        })
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (!features.search) {
    return <div className="text-text-secondary p-3">This server has no FT.SEARCH.</div>;
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <form
        onSubmit={run}
        className="border-border-subtle flex flex-wrap items-end gap-2 border-b px-3 py-2"
      >
        {features.aggregate && (
          <SegmentedControl
            size="sm"
            ariaLabel="Query kind"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'search' as const, label: 'Search' },
              { value: 'aggregate' as const, label: 'Aggregate' }
            ]}
          />
        )}
        <Input
          label="Query"
          size="sm"
          className="font-mono"
          data-testid="redis-search-query"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <Input
          label="Options"
          size="sm"
          className="font-mono"
          data-testid="redis-search-options"
          value={options}
          onChange={e => setOptions(e.target.value)}
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={busy}
          data-testid="redis-search-run"
        >
          <Search size={13} /> Run
        </Button>
      </form>
      {error && (
        <div data-testid="redis-search-error" className="text-status-error px-3 py-1.5">
          {error}
        </div>
      )}
      {result && <ResultGrid result={result} />}
    </div>
  );
}

export function RedisSearchTab({ payload }: TabViewProps<'redis-search'>) {
  const { connectionId, database } = payload;
  const features = useRedisModuleFeatures(connectionId);
  const [index, setIndex] = useState<string | null>(null);
  const indexes = useLoad(
    features?.searchList && database === 0
      ? () => extensionInvoke('redis:search-indexes', { connectionId, database })
      : null,
    `${connectionId}/${database}`
  );
  const info = useLoad(
    index && features?.searchInfo
      ? () => extensionInvoke('redis:search-info', { connectionId, database: 0, index })
      : null,
    `${connectionId}/${index ?? ''}`
  );

  if (!features) {
    return (
      <div className="flex h-full items-center justify-center">
        <LogoLoader size="sm" />
      </div>
    );
  }
  if (!features.searchList) {
    return (
      <div data-testid="redis-search-unavailable" className="text-text-secondary p-6 text-sm">
        This server has no Search module (FT._LIST), so it has no search indexes.
      </div>
    );
  }
  if (database !== 0) {
    return <div className="text-text-secondary p-6 text-sm">Search indexes live in db0.</div>;
  }
  return (
    <div data-testid="redis-search-tab" className="bg-bg-app flex h-full min-h-0 w-full text-xs">
      <div className="border-border-subtle flex w-56 shrink-0 flex-col border-r">
        <div className="border-border-subtle flex items-center justify-between border-b px-3 py-2">
          <span className="text-text-secondary font-semibold uppercase">Indexes</span>
          <Button
            type="button"
            variant="icon"
            size="sm"
            aria-label="Reload indexes"
            onClick={indexes.reload}
          >
            <RefreshCw size={13} className={indexes.loading ? 'animate-spin' : undefined} />
          </Button>
        </div>
        {indexes.error && <div className="text-status-error p-3">{indexes.error}</div>}
        {indexes.data?.length === 0 && <div className="text-text-secondary p-3">No indexes.</div>}
        <div className="min-h-0 flex-1 overflow-auto">
          {indexes.data?.map(name => (
            <button
              type="button"
              key={name}
              data-testid="redis-search-index"
              className={`block w-full truncate px-3 py-1 text-left font-mono ${name === index ? 'bg-bg-elevated text-text-primary' : ''}`}
              onClick={() => setIndex(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {!index && <div className="text-text-secondary p-6">Pick an index.</div>}
        {index && info.error && <div className="text-status-error p-3">{info.error}</div>}
        {index && info.data && <IndexDetails info={info.data} />}
        {index && (
          <QueryPanel key={index} connectionId={connectionId} index={index} features={features} />
        )}
      </div>
    </div>
  );
}
