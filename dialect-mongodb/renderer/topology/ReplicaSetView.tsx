// ──────────────────────────────────────────────
// ReplicaSetView.tsx: the members of a replica set, its last election and what its oplog covers.
// ──────────────────────────────────────────────

import type { ReactNode } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import { Badge } from '@host/renderer/ui';
import {
  durationText,
  type OplogWindow,
  type ReplicaElection,
  type ReplicaMember,
  type ReplicaSetTopology
} from '@ext/dialect-mongodb/shared/topologyOps';
import { Notice } from '../documents/DocumentsNotices';
import {
  CELL_CLASS,
  DataTable,
  LongName,
  Problem,
  ROW_CLASS,
  Section,
  StateLabel,
  timeText,
  UNKNOWN,
  type StateTone
} from './topologyParts';

const HEADINGS = [
  'Member',
  'State',
  'Health',
  'Uptime',
  'Behind the primary',
  'Priority',
  'Votes',
  'Copies from'
];

const STATES: ReadonlyMap<string, { readonly text: string; readonly tone: StateTone }> = new Map([
  ['PRIMARY', { text: 'Primary', tone: 'good' }],
  ['SECONDARY', { text: 'Secondary', tone: 'good' }],
  ['ARBITER', { text: 'Arbiter', tone: 'good' }],
  ['STARTUP', { text: 'Starting', tone: 'attention' }],
  ['STARTUP2', { text: 'Copying the data', tone: 'attention' }],
  ['RECOVERING', { text: 'Recovering', tone: 'attention' }],
  ['ROLLBACK', { text: 'Rolling back', tone: 'attention' }],
  ['REMOVED', { text: 'Removed', tone: 'attention' }],
  ['DOWN', { text: 'Down', tone: 'bad' }]
]);

const ELECTION_REASONS: ReadonlyMap<string, string> = new Map([
  ['electionTimeout', 'the members had not heard from a primary'],
  ['priorityTakeover', 'a member with a higher priority took over'],
  ['catchupTakeover', 'a member with newer data took over'],
  ['stepUpRequest', 'the member was asked to take over'],
  ['stepUpRequestSkipDryRun', 'the primary stepped down and handed over'],
  ['singleNodePromptElection', 'it is the only member that can be the primary']
]);

export function ReplicaSetView({ topology }: { readonly topology: ReplicaSetTopology }) {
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
        <DataTable headings={HEADINGS}>
          {members.map(member => (
            <MemberRow key={member.host} member={member} hasStatus={!statusProblem} />
          ))}
        </DataTable>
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

function MemberRow({
  member,
  hasStatus
}: {
  readonly member: ReplicaMember;
  readonly hasStatus: boolean;
}) {
  const { host, state, isReachable, problem, isSelf, isHidden, delaySecs } = member;
  const known = state === undefined ? undefined : STATES.get(state);
  const { text, tone } = known ?? { text: state ?? 'Not known', tone: 'unknown' };
  return (
    <tr data-testid="mongo-topology-member" data-host={host} className={ROW_CLASS}>
      <th scope="row" className={`${CELL_CLASS} text-text-primary font-normal`}>
        <span className="flex flex-wrap items-center gap-1.5">
          <LongName>{host}</LongName>
          {isSelf && <Badge title="The member that gave these answers">answered</Badge>}
          {isHidden && <Badge title="Programs do not see this member">hidden</Badge>}
          {delaySecs !== undefined && (
            <Badge title="It is kept behind the primary on purpose">
              delayed by {durationText(delaySecs)}
            </Badge>
          )}
        </span>
        {problem && <span className="text-text-secondary mt-1 block wrap-anywhere">{problem}</span>}
      </th>
      <td className={CELL_CLASS}>
        <StateLabel tone={tone}>{text}</StateLabel>
      </td>
      <td className={`${CELL_CLASS} text-text-secondary whitespace-nowrap`}>
        <Health hasStatus={hasStatus} isReachable={isReachable} />
      </td>
      <NumberCell>{member.uptimeSecs !== undefined && durationText(member.uptimeSecs)}</NumberCell>
      <NumberCell>{member.lagSecs !== undefined && durationText(member.lagSecs)}</NumberCell>
      <NumberCell>{member.priority !== undefined && String(member.priority)}</NumberCell>
      <NumberCell>{member.votes !== undefined && String(member.votes)}</NumberCell>
      <td className={`${CELL_CLASS} text-text-secondary`}>
        {member.syncSource ? <LongName>{member.syncSource}</LongName> : UNKNOWN}
      </td>
    </tr>
  );
}

function Health({
  hasStatus,
  isReachable
}: {
  readonly hasStatus: boolean;
  readonly isReachable: boolean;
}) {
  if (!hasStatus) return UNKNOWN;
  return isReachable ? 'Reachable' : <span className="text-error">Not reachable</span>;
}

function NumberCell({ children }: { readonly children: string | false }) {
  return (
    <td className={`${CELL_CLASS} text-text-secondary whitespace-nowrap tabular-nums`}>
      {children || UNKNOWN}
    </td>
  );
}
