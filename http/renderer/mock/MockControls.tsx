import { useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { Button, Checkbox, Input } from '@host/renderer/ui';
import type { MockState } from '@ext/http/shared/mock/mock.types';
import { errorMessage } from '@shared/utils/errors';
import { changeMockView, type MockView } from '../collections/collectionViews.store';
import { CopyButton } from '../response/CopyButton';
import { useIsMounted } from '../response/useIsMounted';
import { makeEnvironment } from './makeEnvironment';
import { mockInputs, startMock, stopMock } from './mocks.store';

interface MockControlsProps {
  collectionId: string;
  collectionName: string;
  state: MockState;
  view: MockView;
  updateProblem?: string;
}

/** Starts and stops the server, and says where it is. */
export function MockControls({
  collectionId,
  collectionName,
  state,
  view,
  updateProblem
}: MockControlsProps) {
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [remark, setRemark] = useState<string>();
  const isMounted = useIsMounted();
  const latestAttempt = useRef(0);
  const { portProblem, delayProblem } = mockInputs(view);
  const isRunning = state.kind === 'running';
  const isOn = isRunning || state.kind === 'starting';
  const address = isRunning ? `http://127.0.0.1:${state.port}` : undefined;
  const problem = error ?? (state.kind === 'ended' ? state.message : undefined);

  /** Only the last one has a say: a stop while it starts makes the start fail, as the user wants. */
  const attempt = async (work: () => Promise<void>) => {
    latestAttempt.current += 1;
    const own = latestAttempt.current;
    const isLatest = () => isMounted() && latestAttempt.current === own;
    setIsBusy(true);
    setError(undefined);
    setRemark(undefined);
    try {
      await work();
    } catch (err) {
      if (isLatest()) setError(errorMessage(err));
    } finally {
      if (isLatest()) setIsBusy(false);
    }
  };
  const saveEnvironment = (baseUrl: string) =>
    attempt(async () => {
      const said = await makeEnvironment(collectionName, baseUrl);
      if (isMounted()) setRemark(said);
    });

  return (
    <div className="flex shrink-0 flex-col gap-3 p-4">
      {isOn ? (
        <Button
          icon={<Square size={13} />}
          disabled={isBusy && isRunning}
          data-testid="http-mock-stop"
          onClick={() => void attempt(() => stopMock(collectionId))}
        >
          Stop
        </Button>
      ) : (
        <Button
          variant="primary"
          icon={<Play size={13} />}
          disabled={isBusy || portProblem !== undefined || delayProblem !== undefined}
          data-testid="http-mock-start"
          onClick={() => void attempt(() => startMock(collectionId))}
        >
          Start
        </Button>
      )}
      <div role="status" className="text-text-secondary flex flex-col gap-2 text-xs">
        {address === undefined ? (
          <span>{isOn ? 'Starting…' : 'Not running. Only this computer can reach it.'}</span>
        ) : (
          <div className="flex items-center gap-1">
            <span>Running at</span>
            <code className="text-text-primary select-text" data-testid="http-mock-address">
              {address}
            </code>
            <CopyButton label="Copy address" read={() => address} />
          </div>
        )}
        {remark !== undefined && <span>{remark}</span>}
      </div>
      {address !== undefined && (
        <Button size="sm" disabled={isBusy} onClick={() => void saveEnvironment(address)}>
          Make an environment
        </Button>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-status-error m-0 text-xs">
          {problem}
        </p>
      )}
      {isRunning && updateProblem !== undefined && (
        <p role="alert" className="text-status-error m-0 text-xs">
          The server still answers as before the last change. {updateProblem}
        </p>
      )}
      <div className="flex gap-3">
        <Input
          size="sm"
          label="Port"
          inputMode="numeric"
          placeholder="Any free one"
          value={view.port}
          error={portProblem}
          disabled={isOn}
          onChange={event => changeMockView(collectionId, { port: event.target.value })}
        />
        <Input
          size="sm"
          label="Delay (ms)"
          inputMode="numeric"
          placeholder="0"
          value={view.delay}
          error={delayProblem}
          onChange={event => changeMockView(collectionId, { delay: event.target.value })}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Checkbox
          label="Let web pages use it"
          checked={view.allowsWebPages}
          onChange={event => changeMockView(collectionId, { allowsWebPages: event.target.checked })}
        />
        <span className="text-text-muted text-xs">
          Any page open in a browser on this computer can then read these examples.
        </span>
      </div>
    </div>
  );
}
