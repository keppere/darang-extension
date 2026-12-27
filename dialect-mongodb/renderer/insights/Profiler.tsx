import { useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, Input } from '@host/renderer/ui';
import type {
  MongoSlowOperationsResult,
  ProfilerStatus
} from '@ext/dialect-mongodb/shared/insightsOps';
import { errorMessage } from '@shared/utils/errors';
import { callMongo } from '../mongo.api';
import { percentText, Problem } from '../topology/topologyParts';
import { profilerQuestion, readThreshold, thresholdNote } from './serverChanges';

export type SlowOperationsRead = Extract<MongoSlowOperationsResult, { kind: 'read' }>;

export function profilerText({ level, slowMs }: ProfilerStatus): string {
  if (level === 2) return 'The profiler records every operation of this database.';
  if (level === 1) return `The profiler records operations of ${slowMs} ms or longer.`;
  return 'The profiler is off for this database, so MongoDB records no slow operations here.';
}

/** What the profiler records, and its settings. */
export function Profiler({
  connectionId,
  database,
  isConnected,
  result: { status, member, changeRefusal },
  onChanged
}: {
  readonly connectionId: string;
  readonly database: string;
  readonly isConnected: boolean;
  readonly result: SlowOperationsRead;
  readonly onChanged: () => void;
}) {
  // Here, since a changed threshold starts the settings again.
  const [note, setNote] = useState<string>();
  if (status.kind === 'refused') {
    return (
      <div data-testid="mongo-profiler">
        <Problem>{status.problem}</Problem>
      </div>
    );
  }
  const { level, sampleRate, hasFilter } = status.value;
  return (
    <div data-testid="mongo-profiler" className="flex flex-col gap-2">
      {member && <span className="text-text-secondary font-mono text-xs">{member}</span>}
      <p className="text-text-primary m-0 text-xs">{profilerText(status.value)}</p>
      {level > 0 && sampleRate < 1 && (
        <p className="text-text-secondary m-0 text-xs">
          It records {percentText(sampleRate)} of them, picked at random.
        </p>
      )}
      {hasFilter && (
        <p className="text-text-secondary m-0 text-xs">
          Someone set a filter that decides what is recorded, so the threshold has no effect.
        </p>
      )}
      {changeRefusal ? (
        <Problem>{changeRefusal} The profiler cannot be set from here.</Problem>
      ) : (
        <ProfilerSettings
          // Another threshold on the server is a new start for the input.
          key={status.value.slowMs}
          connectionId={connectionId}
          database={database}
          isConnected={isConnected}
          status={status.value}
          member={member}
          onChanged={changed => {
            setNote(changed);
            onChanged();
          }}
        />
      )}
      {level === 0 && note && (
        <p
          role="status"
          data-testid="mongo-profiler-note"
          className="text-text-secondary m-0 text-xs"
        >
          {note}
        </p>
      )}
    </div>
  );
}

function ProfilerSettings({
  connectionId,
  database,
  isConnected,
  status: { level, slowMs: currentMs },
  member,
  onChanged
}: {
  readonly connectionId: string;
  readonly database: string;
  readonly isConnected: boolean;
  readonly status: ProfilerStatus;
  readonly member: string | undefined;
  /** With what there is to say about it. */
  readonly onChanged: (note: string | undefined) => void;
}) {
  const [text, setText] = useState(String(currentMs));
  const [error, setError] = useState<string>();
  const [isSetting, setIsSetting] = useState(false);

  const set = async (slowMs: number | undefined) => {
    setIsSetting(true);
    setError(undefined);
    try {
      const set = await callMongo(connectionId, 'mongo.setProfiling', { database, slowMs });
      onChanged(slowMs === undefined ? thresholdNote(set) : undefined);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsSetting(false);
    }
  };
  const turnOn = async () => {
    const threshold = readThreshold(text);
    if ('problem' in threshold) return setError(threshold.problem);
    setError(undefined);
    const { slowMs } = threshold;
    const isConfirmed = await hostDialogs.confirm({
      title: level === 0 ? 'Turn On the Profiler' : 'Change the Profiler',
      message: profilerQuestion({ database, slowMs }, member),
      confirmText: level === 0 ? 'Turn On' : 'Change',
      isDangerous: true
    });
    if (isConfirmed) await set(slowMs);
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-text-secondary text-xs">Record from</span>
        <div className="w-24">
          <Input
            size="sm"
            inputMode="numeric"
            aria-label="Threshold in milliseconds"
            data-testid="mongo-profiler-threshold"
            value={text}
            onChange={event => setText(event.target.value)}
          />
        </div>
        <span className="text-text-secondary text-xs">ms</span>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-profiler-on"
          disabled={!isConnected || isSetting}
          onClick={() => void turnOn()}
        >
          {level === 0 ? 'Turn On…' : 'Change…'}
        </Button>
        {level > 0 && (
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-profiler-off"
            disabled={!isConnected || isSetting}
            onClick={() => void set(undefined)}
          >
            Turn Off
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" data-testid="mongo-profiler-error" className="text-error m-0 text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
