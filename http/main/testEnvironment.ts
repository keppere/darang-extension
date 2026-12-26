import type { ConnectionTestResult } from '@shared/types/connectionTest.types';
import type { HttpEnvironment } from '../shared/environment';
import { certificateProblems } from '../shared/fileGrants';
import { fillProblemText } from '../shared/fillProblemText';
import { prepareRequest } from '../shared/prepareRequest';
import { createVariableScope } from '../shared/variables';
import type { Turn } from './conversations';
import type { EngineClient } from './engineClient';
import type { SendThroughEngine } from './exchange';

const TEST_TIMEOUT_MS = 15_000;
/** A test looks at the status only. */
const MAX_TEST_BYTES = 64 * 1024;

const NOBODY_TO_ASK: Turn = {
  signal: new AbortController().signal,
  ask: async () => ({ isAllowed: false })
};

/** Whether anything answers at an environment's base URL. */
export async function testEnvironment(
  environment: HttpEnvironment,
  grantedFiles: readonly string[],
  {
    engine,
    sendThroughEngine
  }: { engine: Pick<EngineClient, 'discard'>; sendThroughEngine: SendThroughEngine }
): Promise<ConnectionTestResult> {
  const template = { method: 'GET', url: '{{baseUrl}}', params: [], headers: [] };
  if (environment.baseUrl === '') return { success: false, error: 'Enter a base URL to test.' };
  const prepared = prepareRequest(template, createVariableScope({ environment }));
  const [problem] = prepared.ok
    ? certificateProblems(environment.network, grantedFiles)
    : prepared.problems;
  if (problem) return { success: false, error: fillProblemText(problem) };
  if (!prepared.ok) return { success: false, error: 'This environment cannot be tested.' };
  const outcome = await sendThroughEngine(
    {
      request: prepared.request,
      settings: { timeoutMs: TEST_TIMEOUT_MS, followRedirects: false },
      opened: { id: '', environment },
      usesCookies: false,
      maxBodyBytes: MAX_TEST_BYTES
    },
    NOBODY_TO_ASK
  );
  if (outcome.kind === 'failed') return { success: false, error: outcome.message };
  if (outcome.kind !== 'reply') return { success: false, error: 'The test did not finish.' };
  const { replyId, status, statusText, timings } = outcome.reply;
  engine.discard([replyId]);
  return {
    success: true,
    latencyMs: Math.round(timings.total),
    note: `The server answered ${`${status} ${statusText}`.trim()}.`
  };
}
