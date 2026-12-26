import {
  credentialOf,
  gateCredential,
  SIGN_IN_CREDENTIALS,
  withCredential
} from '@ext/http/shared/credentialFields';
import { SectionHeading, type SectionProps } from '@host/renderer/connectionDialog';
import { Toggle } from '@host/renderer/ui';
import { SignInFields } from '../signIn/SignInFields';
import { SignInKindSelect } from '../signIn/SignInKindSelect';
import { VariablesOffered } from '../request/VariableInput';
import type { EnvironmentDraft } from './environmentDraft';

/** How requests sign in that say nothing else, and whether to ask before some of them. */
export function EnvironmentSignInSection({
  draft: { auth, typedCredentials, asksBeforeChanges, baseUrl, variables, secrets },
  patch,
  identity
}: SectionProps<EnvironmentDraft>) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHeading title="Sign-in" />
      <SignInKindSelect
        auth={auth}
        onChange={next =>
          patch({
            auth: next,
            typedCredentials: Object.fromEntries(
              SIGN_IN_CREDENTIALS.filter(field => credentialOf(next, field) !== undefined).map(
                field => [field, typedCredentials[field]]
              )
            )
          })
        }
      />
      <VariablesOffered
        places={{
          environment: { baseUrl, variables, secrets },
          collectionVariables: [],
          captured: [],
          values: undefined,
          held: {}
        }}
        toCapture={[]}
        emptyNote="Add secrets and variables under Secrets and Variables."
      >
        <SignInFields
          auth={auth}
          typed={typedCredentials}
          onChange={next => patch({ auth: next })}
          onCredentialChange={(field, text) => {
            const { saved, held } = gateCredential(text);
            patch({
              auth: withCredential(auth, saved, field),
              typedCredentials: { ...typedCredentials, [field]: held }
            });
          }}
          credentialNote={field =>
            typedCredentials[field] !== undefined && (
              <span className="field__hint">It is added to Secrets when you save.</span>
            )
          }
        />
      </VariablesOffered>
      <span className="field__hint">
        For requests that have no sign-in of their own, nor one from their folder or collection.
      </span>
      {identity.environment === 'production' && (
        <>
          <SectionHeading title="Production" />
          <Toggle
            label="Ask before a request that can change data"
            checked={asksBeforeChanges}
            onChange={event => patch({ asksBeforeChanges: event.target.checked })}
          />
        </>
      )}
    </div>
  );
}
