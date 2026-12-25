import type { MockLogEntry, MockResult } from '@ext/http/shared/mock/mock.types';
import { MAX_MOCK_LOG } from '@ext/http/shared/mock/mockLimits';
import { MethodLabel } from '../collections/MethodLabel';
import { statusColor } from '../response/replyTexts';

function resultText(result: MockResult): string {
  switch (result.kind) {
    case 'example':
      return result.name;
    case 'no-match':
      return 'no match';
    case 'preflight':
      return 'a browser asked first';
    case 'refused-host':
      return 'refused: sent to another host name';
    case 'too-large':
      return 'refused: the body is larger than 1 MB';
    case 'left':
      return 'the client left';
    default:
      return result satisfies never;
  }
}

/** The last requests, the newest first. */
export function MockLog({ log }: { log: readonly MockLogEntry[] }) {
  return (
    <section aria-label="Requests received" className="flex min-h-0 flex-1 flex-col">
      <h3 className="text-text-secondary border-border-subtle m-0 shrink-0 border-b px-3 py-2 text-xs font-semibold">
        Requests received
      </h3>
      {log.length === 0 ? (
        <p className="text-text-muted m-0 p-3 text-xs">
          None yet. The last {MAX_MOCK_LOG} are listed here, without their headers and bodies.
        </p>
      ) : (
        <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0 py-1 text-xs">
          {[...log].reverse().map(({ id, at, method, path, status, result }) => (
            <li
              key={id}
              className="flex h-7 items-center gap-2 px-3"
              data-testid="http-mock-log-entry"
            >
              <time className="text-text-muted shrink-0" dateTime={new Date(at).toISOString()}>
                {new Date(at).toLocaleTimeString()}
              </time>
              <MethodLabel method={method} />
              <span className="text-text-primary min-w-0 flex-1 truncate font-mono" title={path}>
                {path}
              </span>
              {status !== undefined && (
                <span className={`shrink-0 font-semibold ${statusColor(status)}`}>{status}</span>
              )}
              <span
                className="text-text-secondary max-w-[60%] shrink-0 truncate"
                title={resultText(result)}
              >
                {resultText(result)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
