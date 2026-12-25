import { useRequestSend, type RequestRef } from '../request/sends.store';

/** What the last send of a request brought. */
export function ResponsePane(ref: RequestRef) {
  const { ended } = useRequestSend(ref);
  if (!ended) return null;
  const { result } = ended;
  switch (result.kind) {
    case 'reply':
      return (
        <div data-testid="http-response">
          {result.reply.status} {result.reply.statusText}
          <pre className="overflow-auto text-xs">{result.reply.body.firstPart?.text}</pre>
        </div>
      );
    case 'failed':
      return <div role="alert">{result.message}</div>;
    case 'problems':
      return null;
    default:
      return result satisfies never;
  }
}
