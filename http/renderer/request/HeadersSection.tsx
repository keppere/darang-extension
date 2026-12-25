import type { HttpField } from '@ext/http/shared/collection.types';
import { headerField } from '@ext/http/shared/credentialFields';
import { holdsLiteralCredential, isCredentialHeader } from '@ext/http/shared/headers';
import { hasLiteralText } from '@ext/http/shared/variables';
import { CredentialNote } from './CredentialNote';
import { FieldTable } from './FieldTable';
import {
  changeHeaders,
  heldHeader,
  shownHeaders,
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
      isHidden={header =>
        heldIds.has(header.id) || (isCredentialHeader(header.name) && hasLiteralText(header.value))
      }
      noteOf={header =>
        (heldIds.has(header.id) || holdsLiteralCredential(header)) && (
          <div className="pl-7">
            <CredentialNote
              place={place}
              field={headerField(header.id)}
              isInCollection={!heldIds.has(header.id)}
            />
          </div>
        )
      }
    />
  );
}
