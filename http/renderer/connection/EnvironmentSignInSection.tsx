import { gateCredential, withCredential } from '@ext/http/shared/credentialFields';
import { SectionHeading, type SectionProps } from '@host/renderer/connectionDialog';
import { Toggle } from '@host/renderer/ui';
import { SignInFields } from '../signIn/SignInFields';
import { SignInKindSelect } from '../signIn/SignInKindSelect';
import type { EnvironmentDraft } from './environmentDraft';

/** How requests sign in that say nothing else, and whether to ask before some of them. */
export function EnvironmentSignInSection({
  draft: { auth, typedCredential, asksBeforeChanges },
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
            ...(next.kind === 'none' && { typedCredential: undefined })
          })
        }
      />
      <SignInFields
        auth={auth}
        typedCredential={typedCredential}
        onChange={next => patch({ auth: next })}
        onCredentialChange={text => {
          const { saved, held } = gateCredential(text);
          patch({ auth: withCredential(auth, saved), typedCredential: held });
        }}
        credentialNote={
          typedCredential !== undefined && (
            <span className="field__hint">It is added to Secrets when you save.</span>
          )
        }
      />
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
