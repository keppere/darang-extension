import type { HttpCollection, HttpField } from '@ext/http/shared/collection.types';
import { valueField } from '@ext/http/shared/credentialFields';
import { holdsLiteralValue, secretNamesOf } from '@ext/http/shared/valueRules';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { baseUrlNames } from '@ext/http/shared/variables';
import { ItemEnvironmentPicker } from '../collections/ItemEnvironmentPicker';
import { CredentialNote, ForgottenNote } from './CredentialNote';
import { FieldTable } from './FieldTable';
import {
  changeValues,
  heldValue,
  shownValues,
  useForgottenFields,
  useHeldCredentials
} from './heldCredentials.store';
import type { RequestRef } from './sends.store';
import type { VariableHint } from './variableMarks';

export interface EnvironmentSectionProps {
  requestRef: RequestRef;
  collection: HttpCollection;
  values: readonly HttpField[];
  /** The one the request uses. */
  environment: HttpEnvironmentSummary | undefined;
  hintOf: VariableHint;
  problems: ReadonlyMap<string | undefined, string>;
}

/** Which environment a request uses, and what of it is different for this request. */
export function EnvironmentSection({
  requestRef: { collectionId, requestId },
  collection,
  values,
  environment,
  hintOf,
  problems
}: EnvironmentSectionProps) {
  const place = { collectionId, itemId: requestId };
  const held = useHeldCredentials(place);
  const forgotten = useForgottenFields(place);
  const secretNames = secretNamesOf(environment);
  const namesOfBaseUrl = baseUrlNames({ environment, collection, values });
  const names = [
    'baseUrl',
    ...[...(environment?.variables ?? []), ...collection.variables].map(({ name }) => name.trim())
  ];
  return (
    <div className="flex flex-col gap-3">
      <div className="max-w-xl">
        <ItemEnvironmentPicker
          collectionId={collectionId}
          collection={collection}
          itemId={requestId}
        />
      </div>
      <h3 className="text-text-secondary m-0 text-xs font-semibold">Customise values</h3>
      <p className="text-text-muted m-0 text-xs">
        Variables that have another value for this request only, {'{{baseUrl}}'} too. They are saved
        in the collection. The addresses that secrets may go to stay those of the environment.
      </p>
      <FieldTable
        label="Value"
        fields={shownValues(values, held)}
        onChange={next => changeValues(collectionId, requestId, next)}
        hintOf={hintOf}
        problems={problems}
        hasDescriptions={false}
        definesVariables
        refusesSecrets={({ name }) => namesOfBaseUrl.has(name.trim())}
        nameSuggestions={[...new Set(names)].filter(name => name !== '')}
        isHidden={value =>
          held[valueField(value.id)] !== undefined || holdsLiteralValue(value, secretNames)
        }
        noteOf={value => {
          const field = valueField(value.id);
          const saved = values.find(({ id }) => id === value.id);
          const isHeld = saved !== undefined && heldValue(held, saved) !== undefined;
          const isForgotten = !isHeld && value.value === '' && forgotten.includes(field);
          if (!isHeld && !isForgotten && !holdsLiteralValue(value, secretNames)) return false;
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
    </div>
  );
}
