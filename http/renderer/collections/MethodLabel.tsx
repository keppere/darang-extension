const METHOD_COLORS: Record<string, string> = {
  GET: 'text-status-success',
  POST: 'text-status-warning',
  PUT: 'text-status-running',
  PATCH: 'text-ai',
  DELETE: 'text-status-error',
  WS: 'text-ai'
};

/** The colour goes with the word, never instead of it. */
export const methodColor = (method: string): string =>
  METHOD_COLORS[method.toUpperCase()] ?? 'text-text-secondary';

export function MethodLabel({ method }: { method: string }) {
  return (
    <span
      className={`w-11 shrink-0 truncate text-left font-mono text-[10px] font-semibold ${methodColor(method)}`}
    >
      {method.toUpperCase()}
    </span>
  );
}
