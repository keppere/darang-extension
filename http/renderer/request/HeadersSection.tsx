import type { HttpField } from '@ext/http/shared/collection.types';
import { headerField } from '@ext/http/shared/credentialFields';
import { holdsLiteralCredential, isCredentialHeader } from '@ext/http/shared/headers';
import { CredentialNote } from './CredentialNote';
import { FieldTable } from './FieldTable';
import { changeHeaders, shownHeaders, useHeldCredentials } from './heldCredentials.store';
import type { RequestRef } from './sends.store';
import type { VariableHint } from './variableMarks';

const COMMON_HEADERS = [
  'Accept',
  'Accept-Language',
  'Authorization',
  'Cache-Control',
  'Content-Type',
  'Cookie',
  'If-Match',
  'If-None-Match',
  'Idempotency-Key',
  'Origin',
  'Referer',
  'User-Agent',
  'X-Api-Key',
  'X-Request-Id'
];

export interface HeadersSectionProps {
  requestRef: RequestRef;
  headers: readonly HttpField[];
  hintOf: VariableHint;
  problems: ReadonlyMap<string | undefined, string>;
}

export function HeadersSection({
  requestRef: { collectionId, requestId },
  headers,
  hintOf,
  problems
}: HeadersSectionProps) {
  const place = { collectionId, itemId: requestId };
  const held = useHeldCredentials(place);
  return (
    <FieldTable
      label="Header"
      fields={shownHeaders(headers, held)}
      onChange={next => changeHeaders(collectionId, requestId, next)}
      hintOf={hintOf}
      problems={problems}
      nameSuggestions={COMMON_HEADERS}
      isHidden={({ name }) => isCredentialHeader(name)}
      noteOf={header =>
        holdsLiteralCredential(header) && (
          <div className="pl-7">
            <CredentialNote
              place={place}
              isInCollection={held[headerField(header.id)] === undefined}
            />
          </div>
        )
      }
    />
  );
}
