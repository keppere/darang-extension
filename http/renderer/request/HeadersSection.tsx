import type { HttpField } from '@ext/http/shared/collection.types';
import { headerField } from '@ext/http/shared/credentialFields';
import { cookieIn, holdsLiteralCredential } from '@ext/http/shared/headers';
import { HEADER_NAMES, headerValuesOf } from '@ext/http/shared/headerSuggestions';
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
      nameSuggestions={HEADER_NAMES}
      valueSuggestionsOf={headerValuesOf}
      isHidden={header => heldIds.has(header.id) || holdsLiteralCredential(header)}
      replacedIn={cookieIn}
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
