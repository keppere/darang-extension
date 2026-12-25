import { formatBytesKB } from '@host/renderer/platform';
import { InsightsChart } from '@host/renderer/ui';
import type {
  ServerHistory,
  ServerRates,
  ServerSample,
  TicketUse
} from '@ext/dialect-mongodb/shared/insightsOps';
import { durationText } from '@ext/dialect-mongodb/shared/topologyOps';
import { countText, percentText, Problem, Section } from '../topology/topologyParts';
import { Figure, Figures, rateText } from './insightsParts';

const OPERATION_SERIES = [
  {
    key: 'mongo-reads',
    label: 'Queries',
    color: 'var(--color-chart-1)',
    // Each further batch of a query counts as a `getmore`.
    of: ({ query, getmore }: ServerRates['operations']) => query + getmore
  },
  {
    key: 'mongo-inserts',
    label: 'Inserts',
    color: 'var(--color-chart-2)',
    of: ({ insert }: ServerRates['operations']) => insert
  },
  {
    key: 'mongo-updates',
    label: 'Updates',
    color: 'var(--color-chart-3)',
    of: ({ update }: ServerRates['operations']) => update
  },
  {
    key: 'mongo-deletes',
    label: 'Deletes',
    color: 'var(--color-chart-4)',
    of: (operations: ServerRates['operations']) => operations.delete
  },
  {
    key: 'mongo-commands',
    label: 'Other commands',
    color: 'var(--color-chart-5)',
    of: ({ command }: ServerRates['operations']) => command
  }
];

export function ServerSection({ history }: { readonly history: ServerHistory }) {
  const { latest, points, problem } = history;
  const [sample] = latest;
  if (!sample) {
    return <Section testId="mongo-insights-server" title="Server" problem={problem} />;
  }
  return (
    <Section
      testId="mongo-insights-server"
      title="Server"
      note={
        <>
          <span className="font-mono">{sample.host}</span>, up{' '}
          {durationText(sample.uptimeMs / 1000)}
        </>
      }
    >
      {problem && <Problem>{problem} The figures are from before.</Problem>}
      <p data-testid="mongo-insights-scope" className="text-text-secondary m-0 text-xs">
        {scopeText(sample, latest.length)}
      </p>
      <ServerFigures sample={sample} rates={points.at(-1)?.rates} />
      <OperationsChart history={history} />
    </Section>
  );
}

function scopeText({ isRouter }: ServerSample, servers: number): string {
  if (!isRouter) {
    return 'The figures are of this one server. Other members of a replica set have their own.';
  }
  const several = servers > 1 ? ` ${servers} routers have answered in turn.` : '';
  return (
    `This is a router: it passes operations on to the shards.${several} It stores no data, so it has no cache, no locks ` +
    'and no queues to show. For those of a shard, connect to one of its members.'
  );
}

function ServerFigures({
  sample: { connections, cache, queues, residentBytes, asserts, network },
  rates
}: {
  readonly sample: ServerSample;
  readonly rates: ServerRates | undefined;
}) {
  const { active, refused, current, available } = connections;
  return (
    <Figures>
      <Figure
        testId="mongo-insights-connections"
        label="Connections"
        value={countText(current)}
        note={[
          active !== undefined && `${countText(active)} at work`,
          `${countText(available)} more possible`,
          refused ? `${countText(refused)} refused since the start` : false
        ]
          .filter(Boolean)
          .join(', ')}
      />
      {residentBytes !== undefined && (
        <Figure
          testId="mongo-insights-memory"
          label="Memory in use"
          value={formatBytesKB(residentBytes)}
          note="of the server's process"
        />
      )}
      {cache && (
        <Figure
          testId="mongo-insights-cache"
          label="Cache"
          value={cache.maxBytes > 0 ? percentText(cache.usedBytes / cache.maxBytes) : '0%'}
          note={cacheNote(cache, rates)}
        />
      )}
      <Figure
        testId="mongo-insights-network"
        label="Network"
        value={
          rates
            ? `${formatBytesKB(Math.round(rates.bytesIn + rates.bytesOut))}/s`
            : formatBytesKB(network.bytesIn + network.bytesOut)
        }
        note={
          rates
            ? `${formatBytesKB(Math.round(rates.bytesIn))}/s in, ${formatBytesKB(Math.round(rates.bytesOut))}/s out, ${rateText(rates.requests)} requests/s`
            : 'in and out since the start'
        }
      />
      {queues && (
        <Figure
          testId="mongo-insights-queues"
          label="Waiting for a lock"
          value={countText(queues.readers + queues.writers)}
          note={[
            `${countText(queues.readers)} reads, ${countText(queues.writers)} writes`,
            ticketText('read', queues.readTickets),
            ticketText('write', queues.writeTickets)
          ]
            .filter(Boolean)
            .join('; ')}
        />
      )}
      <Figure
        testId="mongo-insights-asserts"
        label="Errors since the start"
        value={countText(asserts.user + asserts.warning + asserts.server)}
        note={assertsNote(asserts, rates)}
      />
    </Figures>
  );
}

function cacheNote(cache: NonNullable<ServerSample['cache']>, rates: ServerRates | undefined) {
  const missShare = rates?.cacheMissShare;
  return [
    `${formatBytesKB(cache.usedBytes)} of ${formatBytesKB(cache.maxBytes)}`,
    `${formatBytesKB(cache.dirtyBytes)} not written yet`,
    missShare !== undefined && `${percentText(missShare)} of pages read from disk`
  ]
    .filter(Boolean)
    .join(', ');
}

const ticketText = (what: string, tickets: TicketUse | undefined) =>
  tickets && `${countText(tickets.used)} of ${countText(tickets.total)} ${what} tickets in use`;

function assertsNote(
  { user, warning, server }: ServerSample['asserts'],
  rates: ServerRates | undefined
): string {
  const counts = `${countText(user)} from requests, ${countText(warning)} warnings, ${countText(server)} of the server`;
  const added = rates && Object.values(rates.newAsserts).reduce((sum, count) => sum + count, 0);
  return added ? `${counts}; ${countText(added)} new` : counts;
}

function OperationsChart({ history: { points } }: { readonly history: ServerHistory }) {
  const last = points.at(-1);
  if (!last) {
    return (
      <p data-testid="mongo-insights-no-rates" className="text-text-secondary m-0 text-xs">
        Operations per second show after the second reading.
      </p>
    );
  }
  const data = points.map(({ atMs, rates }) => ({
    timestamp: atMs,
    ...Object.fromEntries(OPERATION_SERIES.map(({ key, of }) => [key, of(rates.operations)]))
  }));
  return (
    <div
      data-testid="mongo-insights-operations"
      className="bg-bg-surface border-border flex flex-col gap-2 rounded-md border p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
        <span className="text-text-secondary">Operations per second</span>
        {OPERATION_SERIES.map(({ key, label, color, of }) => (
          <span key={key} className="text-text-primary inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="inline-block h-2 w-2 rounded-full"
              style={{ background: color }}
            />
            {label}
            <span className="font-semibold tabular-nums">
              {rateText(of(last.rates.operations))}
            </span>
          </span>
        ))}
      </div>
      {data.length > 1 && (
        <InsightsChart data={data} series={OPERATION_SERIES} formatValue={rateText} />
      )}
    </div>
  );
}
