import { useMemo, type ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { Badge, Button } from '@host/renderer/ui';
import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import { missingInCollectionText } from '@ext/http/shared/itemEnvironment';
import { historyTemplate, historyUrl } from '@ext/http/shared/historyTemplate';
import { requestDetail } from '@ext/http/shared/requestDetail';
import { inheritsSignIn } from '@ext/http/shared/signIn';
import { methodLabelOf, socketUrl } from '@ext/http/shared/socketRequest';
import { shownUrl } from '@ext/http/shared/urlParams';
import { useEnvironmentsStore } from '../environments.store';
import { useCaptured } from '../request/checks/useCaptured';
import { isProduction } from '../request/confirmChange';
import { heldFieldIds, useHeldCredentials } from '../request/heldCredentials.store';
import { problemsIn } from '../request/problemPlaces';
import { usePreview } from '../request/usePreview';
import { inheritedSignIn } from '../signIn/inheritedSignIn';
import { SIGN_IN_LABELS } from '../signIn/signInKinds';
import { openRequestTab } from './collectionTabs';
import { sourceText, useIsMissing, useItemEnvironment } from './itemEnvironments';
import { MethodLabel } from './MethodLabel';
import { RequestDetail } from './RequestDetail';

export interface RequestPreviewProps {
  collectionId: string;
  collection: HttpCollection;
  item: HttpRequestItem;
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="text-text-muted w-24 shrink-0">{label}</dt>
      <dd className="text-text-primary min-w-0 flex-1 break-words">{children}</dd>
    </div>
  );
}

/** What a request is, and what it would be sent with. Nothing is changed or sent from here. */
export function RequestPreview({ collectionId, collection, item }: RequestPreviewProps) {
  const { request } = item;
  const chosen = useItemEnvironment(collectionId, item.id);
  const { environmentId, source } = chosen;
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const isMissing = useIsMissing(environmentId);
  const captured = useCaptured(environmentId);
  const preview = usePreview({ collectionId, requestId: item.id }, collection, chosen, captured);
  const held = useHeldCredentials({ collectionId, itemId: item.id });
  const parts = useMemo(() => requestDetail(item, heldFieldIds(item, held)), [item, held]);
  // Main masks what comes from a secret; this masks what was typed.
  const typed = useMemo(() => historyTemplate({ ...request, body: undefined }), [request]);
  const filledUrl = preview?.ok
    ? historyUrl(preview.url, request, typed.hidden)
    : shownUrl(typed.template);
  const url = request.socket ? socketUrl(filledUrl) : filledUrl;
  const urlProblem =
    request.url !== '' && preview?.ok === false
      ? problemsIn(preview.problems, 'url').get(undefined)
      : undefined;
  const signIn = inheritsSignIn(request.auth)
    ? inheritedSignIn(collection, item.id, environment).label
    : SIGN_IN_LABELS[request.auth?.kind ?? 'none'];
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4 text-xs"
      data-testid="http-request-details"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-text-primary min-w-0 truncate text-sm font-semibold">{item.name}</h2>
        <Button
          variant="primary"
          size="sm"
          icon={<ExternalLink size={13} />}
          onClick={() => openRequestTab(collectionId, item.id)}
        >
          Open
        </Button>
      </div>
      <div>
        <p className="flex items-baseline gap-2">
          <MethodLabel method={methodLabelOf(request)} />
          <span
            className="text-text-primary min-w-0 flex-1 font-mono break-all"
            data-testid="http-details-url"
          >
            {url || 'No URL yet'}
          </span>
        </p>
        {urlProblem !== undefined && <p className="text-error mt-1">{urlProblem}</p>}
      </div>
      <dl className="flex flex-col gap-2">
        <Line label="Environment">
          {isMissing ? (
            <span className="text-error">{missingInCollectionText(source)}</span>
          ) : (
            <span className="inline-flex flex-wrap items-center gap-2">
              {environment?.name ?? 'None'}
              {isProduction(environment) && <Badge variant="error">Production</Badge>}
              {environment && <span className="text-text-muted">as {sourceText(source)} says</span>}
            </span>
          )}
        </Line>
        <Line label="Sign-in">{signIn}</Line>
      </dl>
      <RequestDetail parts={parts} />
      {item.docs?.markdown && (
        <section aria-label="Notes" className="border-border-subtle border-t pt-3">
          <p className="text-text-secondary whitespace-pre-wrap">{item.docs.markdown}</p>
        </section>
      )}
    </div>
  );
}
