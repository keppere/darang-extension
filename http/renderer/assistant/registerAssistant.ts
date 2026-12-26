import type { RendererContext } from '@host/renderer/lifecycle';
import { SCRIPT_PHASE_LABELS } from '@ext/http/shared/scripts/scriptTexts';
import { DraftHost } from './DraftHost';
import { oneAtATime } from './oneAtATime';

const count = (entries: readonly unknown[] | undefined, one: string): string[] =>
  entries && entries.length > 0
    ? [`${entries.length} ${one}${entries.length === 1 ? '' : 's'}`]
    : [];

/** What the assistant can do in the window. Each imports its module when it runs: it reaches host stores, which do not load in plain Node. */
export function registerAssistant(ctx: RendererContext): void {
  ctx.appEffects.register(DraftHost);
  ctx.aiActions.register('draft_http_request', {
    describe: ({ name, method, url }) =>
      `Write the request "${name}": ${method?.toUpperCase() ?? 'GET'} ${url}`,
    run: action =>
      oneAtATime(async () => (await import('../httpAiActions')).runDraftHttpRequest(action))
  });
  ctx.aiActions.register('open_http_request', {
    describe: ({ requestId }) => (requestId ? 'Open an HTTP request' : 'Open a collection'),
    run: action =>
      oneAtATime(async () => (await import('../httpAiActions')).runOpenHttpRequest(action))
  });
  ctx.aiActions.register('draft_http_checks', {
    describe: ({ checks, captures }) =>
      `Propose ${[...count(checks, 'check'), ...count(captures, 'captured value')].join(' and ')} for an HTTP request`,
    run: action =>
      oneAtATime(async () => (await import('./draftActions')).runDraftHttpChecks(action))
  });
  ctx.aiActions.register('draft_http_script', {
    describe: ({ phase }) =>
      `Propose a script for an HTTP request: ${SCRIPT_PHASE_LABELS[phase].toLowerCase()}`,
    run: action =>
      oneAtATime(async () => (await import('./draftActions')).runDraftHttpScript(action))
  });
  ctx.aiActions.register('http_mock_server', {
    describe: ({ state }) =>
      `${state === 'start' ? 'Start' : 'Stop'} the mock server of a collection`,
    run: action => oneAtATime(async () => (await import('./mockAction')).runHttpMockServer(action))
  });
}
