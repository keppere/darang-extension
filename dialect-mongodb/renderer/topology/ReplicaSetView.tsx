// ──────────────────────────────────────────────
// ReplicaSetView.tsx: the members of a replica set, its last election and what its oplog covers.
// ──────────────────────────────────────────────

import type { ReactNode } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import {
  durationText,
  type OplogWindow,
  type ReplicaElection,
  type ReplicaSetTopology
} from '@ext/dialect-mongodb/shared/topologyOps';
import { Notice } from '../documents/DocumentsNotices';
import { MongoTable } from '../table/MongoTable';
import { Problem, Section, timeText } from './topologyParts';
import { MEMBER_COLUMNS, topologyRowId, type MemberRow, type TopologyRow } from './topologyRows';

const ELECTION_REASONS: ReadonlyMap<string, string> = new Map([
  ['electionTimeout', 'the members had not heard from a primary'],
  ['priorityTakeover', 'a member with a higher priority took over'],
  ['catchupTakeover', 'a member with newer data took over'],
  ['stepUpRequest', 'the member was asked to take over'],
  ['stepUpRequestSkipDryRun', 'the primary stepped down and handed over'],
  ['singleNodePromptElection', 'it is the only member that can be the primary']
]);

export function ReplicaSetView({
  topology,
  rows,
  filter,
  onOpen,
  onSelect
}: {
  readonly topology: ReplicaSetTopology;
  readonly rows: readonly MemberRow[];
  readonly filter: string;
  readonly onOpen: (row: TopologyRow) => void;
  readonly onSelect: (row: TopologyRow) => void;
}) {
  const { members, hasPrimary, election, statusProblem, configProblem, oplog } = topology;
  const down = members.filter(({ isReachable }) => !isReachable).length;
  return (
    <div data-testid="mongo-topology-replica-set" className="flex flex-col gap-6">
      {!hasPrimary && (
        <Notice testId="mongo-topology-no-primary" tone="warning">
          No primary is known, so this set takes no writes now.
        </Notice>
      )}
      <Section
        testId="mongo-topology-members"
        title="Members"
        note={`${members.length}${down > 0 ? `, ${down} not reachable` : ''}`}
      >
        <MongoTable
          tableKey="mongo-topology-members"
          testId="mongo-topology-member-list"
          rows={rows}
          rowId={topologyRowId}
          columns={MEMBER_COLUMNS}
          filter={filter}
          isEmbedded
          onOpen={onOpen}
          onSelect={onSelect}
          emptyText="No member is known."
        />
        {statusProblem && (
          <Problem>
            {statusProblem} Without it, health, uptime and lag are not known
            {configProblem ? ', and hidden members are missing.' : '.'}
          </Problem>
        )}
        {configProblem && (
          <Problem>{configProblem} Without it, priority, votes and delay are not known.</Problem>
        )}
      </Section>
      {!statusProblem && (
        <Section testId="mongo-topology-election" title="Last election">
          <Fact>
            {election ? (
              <Election election={election} />
            ) : (
              `Not known${hasPrimary ? '' : ' without a primary'}.`
            )}
          </Fact>
        </Section>
      )}
      <Section
        testId="mongo-topology-oplog"
        title="Oplog"
        problem={oplog.kind === 'refused' ? oplog.problem : undefined}
      >
        <Fact>
          {oplog.kind === 'read' && oplog.value ? (
            <Oplog window={oplog.value} />
          ) : (
            'It holds nothing yet.'
          )}
        </Fact>
      </Section>
    </div>
  );
}

function Fact({ children }: { readonly children: ReactNode }) {
  return <p className="text-text-secondary m-0 text-xs">{children}</p>;
}

function Election({ election: { atMs, reason } }: { readonly election: ReplicaElection }) {
  const why = reason && (ELECTION_REASONS.get(reason) ?? reason);
  return (
    <>
      <span className="text-text-primary">{timeText(atMs)}</span>
      {why && `, because ${why}`}
    </>
  );
}

function Oplog({ window: { firstMs, lastMs, usedBytes, maxBytes } }: { window: OplogWindow }) {
  return (
    <>
      Covers{' '}
      <strong className="text-text-primary font-semibold">
        {durationText((lastMs - firstMs) / 1000)}
      </strong>
      , from {timeText(firstMs)} to {timeText(lastMs)}. A member that is away for longer has to copy
      all the data again.
      {usedBytes !== undefined &&
        maxBytes !== undefined &&
        ` ${formatBytesKB(usedBytes)} of ${formatBytesKB(maxBytes)} used.`}
    </>
  );
}
