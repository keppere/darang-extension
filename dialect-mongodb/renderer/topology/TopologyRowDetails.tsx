import { durationText, type ReplicaMember } from '@ext/dialect-mongodb/shared/topologyOps';
import { DetailList, type Detail } from '../table/DetailList';
import { ShardSpread } from './ShardSpread';
import { countText, Problem, timeText } from './topologyParts';
import {
  collectionNotes,
  memberHealth,
  memberState,
  routerState,
  shardKeyText,
  shardState,
  type MemberRow,
  type TopologyRow
} from './topologyRows';

const NOT_KNOWN = 'Not known';

const lines = (texts: readonly string[]) =>
  texts.length === 0 ? 'None' : texts.map(text => <div key={text}>{text}</div>);

export function TopologyRowDetails({ row }: { readonly row: TopologyRow }) {
  return (
    <div data-testid="mongo-topology-details" className="min-h-0 flex-1 overflow-y-auto">
      <DetailList details={detailsOf(row)} />
      {row.kind === 'collection' && (
        <div className="flex flex-col gap-2 p-3">
          <h3 className="text-text-secondary m-0 text-xs font-normal">
            Chunks and data on each shard
          </h3>
          <ShardSpread shares={row.shares} isMeasuring={row.isMeasuring} />
          {row.dataProblem && <Problem>{row.dataProblem}</Problem>}
        </div>
      )}
    </div>
  );
}

function detailsOf(row: TopologyRow): readonly Detail[] {
  switch (row.kind) {
    case 'member':
      return memberDetails(row);
    case 'shard':
      return [
        { label: 'State', value: shardState(row) },
        { label: 'Replica set', value: row.replicaSet ?? NOT_KNOWN },
        { label: 'Members', value: lines(row.hosts) },
        { label: 'Zones', value: lines(row.zones) }
      ];
    case 'collection':
      return [
        { label: 'Shard key', value: <code className="font-mono">{shardKeyText(row)}</code> },
        { label: 'Notes', value: collectionNotes(row) },
        {
          label: 'Balancer',
          value: row.isBalancingOff && 'The balancer leaves this collection alone'
        }
      ];
    case 'zone':
      return [
        { label: 'Shards', value: lines(row.shards) },
        {
          label: 'Ranges',
          value: lines(
            row.ranges.map(({ namespace, count }) => `${namespace}: ${countText(count)}`)
          )
        }
      ];
    case 'databases':
      return [{ label: 'Databases', value: lines(row.names) }];
    case 'router':
      return [
        { label: 'State', value: routerState(row) },
        { label: 'Version', value: row.version ?? NOT_KNOWN },
        {
          label: 'Uptime',
          value: row.uptimeSecs === undefined ? NOT_KNOWN : durationText(row.uptimeSecs)
        },
        {
          label: 'Last report',
          value: row.lastSeenMs === undefined ? NOT_KNOWN : timeText(row.lastSeenMs)
        }
      ];
    default:
      return row satisfies never;
  }
}

function memberDetails(member: MemberRow): readonly Detail[] {
  const span = (seconds: number | undefined) =>
    seconds === undefined ? NOT_KNOWN : durationText(seconds);
  const { problem, isSelf, uptimeSecs, lagSecs, priority, votes, syncSource } = member;
  return [
    { label: 'State', value: memberState(member) },
    { label: 'Health', value: memberHealth(member) ?? NOT_KNOWN },
    { label: 'Problem', value: problem },
    { label: 'Uptime', value: span(uptimeSecs) },
    { label: 'Behind the primary', value: lagSecs !== undefined && durationText(lagSecs) },
    { label: 'Priority', value: priority === undefined ? NOT_KNOWN : String(priority) },
    { label: 'Votes', value: votes === undefined ? NOT_KNOWN : String(votes) },
    { label: 'Copies from', value: syncSource },
    { label: 'Notes', value: memberNotes(member, isSelf) }
  ];
}

function memberNotes({ isHidden, delaySecs }: ReplicaMember, isSelf: boolean) {
  const notes = [
    ...(isSelf ? ['This member gave these answers'] : []),
    ...(isHidden ? ['Hidden: programs do not see this member'] : []),
    ...(delaySecs === undefined
      ? []
      : [`Kept ${durationText(delaySecs)} behind the primary on purpose`])
  ];
  return notes.length > 0 && lines(notes);
}
