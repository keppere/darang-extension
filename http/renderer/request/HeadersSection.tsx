import type { HttpField } from '@ext/http/shared/collection.types';
import { headerField } from '@ext/http/shared/credentialFields';
import { holdsLiteralCredential } from '@ext/http/shared/headers';
import { CredentialNote, ForgottenNote } from './CredentialNote';
import { FieldTable } from './FieldTable';
import {
  changeHeaders,
  heldHeader,
  shownHeaders,
  useForgottenFields,
  useHeldCredentials
} from './heldCredentials.store';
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
  const forgotten = useForgottenFields(place);
  const heldIds = new Set(
    headers.filter(header => heldHeader(held, header) !== undefined).map(({ id }) => id)
  );
  return (
    <FieldTable
      label="Header"
      fields={shownHeaders(headers, held)}
      onChange={next => changeHeaders(collectionId, requestId, next)}
      hintOf={hintOf}
      problems={problems}
      nameSuggestions={COMMON_HEADERS}
      isHidden={header => heldIds.has(header.id) || holdsLiteralCredential(header)}
      noteOf={header => {
        const field = headerField(header.id);
        const isHeld = heldIds.has(header.id);
        const isForgotten = !isHeld && header.value === '' && forgotten.includes(field);
        if (!isHeld && !isForgotten && !holdsLiteralCredential(header)) return false;
        return (
          <div className="pl-7">
            {isForgotten ? (
              <ForgottenNote />
            ) : (
              <CredentialNote place={place} field={field} isInCollection={!isHeld} />
            )}
          </div>
        );
      }}
    />
  );
}
