import { Braces, KeyRound, Link, LogIn, Network } from 'lucide-react';
import type { ConnectionKind, SectionErrors } from '@host/renderer/connectionDialog';
import { baseOriginOf } from '@ext/http/shared/origins';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { EnvironmentIcon } from '../icons';
import {
  changeFromDraft,
  draftProblems,
  emptyEnvironmentDraft,
  type EnvironmentDraft
} from './environmentDraft';
import { EnvironmentNetworkSection } from './EnvironmentNetworkSection';
import { EnvironmentSignInSection } from './EnvironmentSignInSection';
import { SIGN_IN_LABELS } from '../signIn/signInKinds';
import { changedSettings } from './networkDraft';
import {
  EnvironmentAddressSection,
  EnvironmentSecretsSection,
  EnvironmentVariablesSection
} from './environmentSections';

const SECTION_OF = {
  baseUrl: 'address',
  allowedOrigins: 'address',
  variables: 'variables',
  secrets: 'secrets',
  proxyUrl: 'network',
  route: 'network',
  routeNamespace: 'network',
  routeName: 'network',
  routePort: 'network'
} as const;

export function validateEnvironmentDraft(draft: EnvironmentDraft): SectionErrors {
  const errors: SectionErrors = {};
  for (const { field, entryId, entryPart, message } of draftProblems(draft)) {
    const section = (errors[SECTION_OF[field]] ??= {});
    section[entryPart ? `${entryId}:${entryPart}` : (entryId ?? field)] ??= message;
  }
  return errors;
}

const count = (entries: readonly unknown[]): string | undefined =>
  entries.length > 0 ? String(entries.length) : undefined;

export const HTTP_ENVIRONMENT_KIND: ConnectionKind<EnvironmentDraft> & { id: 'http' } = {
  id: 'http',
  family: 'remote',
  label: 'API environment',
  noun: 'environment',
  blurb: 'Base URL, variables & secrets',
  icon: size => <EnvironmentIcon size={size} />,
  primaryLabel: 'Save',
  productionHint: 'Production: Darang asks before it sends a request that can change data.',
  empty: emptyEnvironmentDraft,
  emptyIdentity: () => ({ name: '', environment: 'development', color: '' }),
  sections: [
    { id: 'address', label: 'Address', icon: Link, Component: EnvironmentAddressSection },
    {
      id: 'variables',
      label: 'Variables',
      icon: Braces,
      Component: EnvironmentVariablesSection,
      summary: draft => count(draft.variables)
    },
    {
      id: 'secrets',
      label: 'Secrets',
      icon: KeyRound,
      Component: EnvironmentSecretsSection,
      summary: draft => count(draft.secrets)
    },
    {
      id: 'sign-in',
      label: 'Sign-in',
      icon: LogIn,
      Component: EnvironmentSignInSection,
      summary: ({ auth }) => (auth.kind === 'none' ? undefined : SIGN_IN_LABELS[auth.kind])
    },
    {
      id: 'network',
      label: 'Network',
      icon: Network,
      Component: EnvironmentNetworkSection,
      summary: draft => changedSettings(draft.network)
    }
  ],
  validate: validateEnvironmentDraft,
  sectionForStep: () => 'address',
  test: (draft, identity, ctx) =>
    httpApi.testEnvironment(
      changeFromDraft(draft, identity, ctx.configId ? { id: ctx.configId } : {})
    ),
  save: (draft, identity, ctx) =>
    useEnvironmentsStore
      .getState()
      .save(
        changeFromDraft(
          draft,
          identity,
          ctx.configId ? { id: ctx.configId } : { projects: ctx.initialProjects }
        )
      ),
  suggestName: ({ baseUrl, variables }) => {
    const origin = baseOriginOf({ baseUrl, variables, secrets: [] });
    return origin ? new URL(origin).host : 'New environment';
  }
};
