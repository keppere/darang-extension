import { Braces, Globe, KeyRound, Link } from 'lucide-react';
import type { ConnectionKind, SectionErrors } from '@host/renderer/connectionDialog';
import { useEnvironmentsStore } from '../environments.store';
import {
  changeFromDraft,
  draftProblems,
  emptyEnvironmentDraft,
  type EnvironmentDraft
} from './environmentDraft';
import {
  EnvironmentAddressSection,
  EnvironmentSecretsSection,
  EnvironmentVariablesSection
} from './environmentSections';

const SECTION_OF = {
  baseUrl: 'address',
  allowedOrigins: 'address',
  variables: 'variables',
  secrets: 'secrets'
} as const;

export function validateEnvironmentDraft(draft: EnvironmentDraft): SectionErrors {
  const errors: SectionErrors = {};
  for (const { field, entryId, message } of draftProblems(draft)) {
    const section = (errors[SECTION_OF[field]] ??= {});
    section[entryId ?? field] ??= message;
  }
  return errors;
}

const count = (entries: readonly unknown[]): string | undefined =>
  entries.length > 0 ? String(entries.length) : undefined;

export const HTTP_ENVIRONMENT_KIND: ConnectionKind<EnvironmentDraft> & { id: 'http' } = {
  id: 'http',
  family: 'remote',
  label: 'HTTP environment',
  blurb: 'Base URL, variables & secrets',
  icon: size => <Globe size={size} />,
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
    }
  ],
  validate: validateEnvironmentDraft,
  sectionForStep: () => 'address',
  test: async () => ({
    success: false,
    error: 'This build cannot send requests yet, so there is nothing to test.'
  }),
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
  suggestName: draft =>
    URL.canParse(draft.baseUrl) ? new URL(draft.baseUrl).host : 'New environment',
  afterSave: () => {}
};
