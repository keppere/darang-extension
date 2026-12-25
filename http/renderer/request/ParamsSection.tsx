import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { isCredentialName } from '@ext/http/shared/transfer/credentialNames';
import { ownQueryOf, withParamsApart } from '@ext/http/shared/urlParams';
import { hasLiteralText } from '@ext/http/shared/variables';
import { FieldTable } from './FieldTable';
import type { VariableHint } from './variableMarks';

export interface ParamsSectionProps {
  request: HttpRequestTemplate;
  onChange: (patch: Pick<HttpRequestTemplate, 'url' | 'params'>) => void;
  hintOf: VariableHint;
  problems: ReadonlyMap<string | undefined, string>;
}

export function ParamsSection({ request, onChange, hintOf, problems }: ParamsSectionProps) {
  const { url, params } = withParamsApart(request);
  const ownQuery = ownQueryOf(url);
  return (
    <div className="flex flex-col gap-2">
      {ownQuery !== undefined && (
        <p className="text-text-muted text-xs">
          The URL also has <code className="font-mono">?{ownQuery}</code>, which is sent as it is
          written there.
        </p>
      )}
      <FieldTable
        label="Parameter"
        fields={params}
        onChange={next => onChange({ url, params: next })}
        hintOf={hintOf}
        problems={problems}
        noteOf={({ name, value }) =>
          isCredentialName(name, value) &&
          hasLiteralText(value) && (
            <p className="text-warning-text pl-7 text-xs">
              This looks like a credential, and it is saved in the collection as plain text. Use an
              API key under Sign-in, or a secret.
            </p>
          )
        }
      />
    </div>
  );
}
