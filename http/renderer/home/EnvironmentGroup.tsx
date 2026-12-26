import { Plus } from 'lucide-react';
import { Button, LogoLoader } from '@host/renderer/ui';
import { newConnectionOfKind } from '@host/renderer/uiState';
import type { HomeGroupProps } from '@host/renderer/documentKinds';
import { useInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { environmentMatches } from '../environmentItems';
import { useEnvironmentsStore } from '../environments.store';
import { EnvironmentTile } from './EnvironmentTile';

/** The environments of the workspace, beneath its collections and requests. */
export function EnvironmentGroup({ search, isAlone }: HomeGroupProps) {
  const environments = useEnvironmentsStore(s => s.environments);
  const hasLoaded = useEnvironmentsStore(s => s.hasLoaded);
  const isInWorkspace = useInSelectedWorkspace();
  const listed = environments.filter(
    environment => isInWorkspace(environment.projects) && environmentMatches(environment, search)
  );
  if (search !== '' && listed.length === 0) {
    return isAlone ? (
      <div className="text-text-muted flex justify-center py-12 text-[13px] italic">
        Nothing matches the search.
      </div>
    ) : null;
  }
  return (
    <section aria-label="Environments" className="flex flex-col gap-2">
      <h2 className="text-text-secondary m-0 text-xs font-semibold">Environments</h2>
      {listed.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5">
          {listed.map(environment => (
            <EnvironmentTile key={environment.id} environment={environment} />
          ))}
        </div>
      ) : hasLoaded ? (
        <div className="text-text-muted flex items-center gap-3 text-xs">
          An environment holds a base URL, variables and secrets that requests are sent with.
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus size={13} />}
            onClick={() => newConnectionOfKind('http')}
          >
            New environment
          </Button>
        </div>
      ) : (
        <LogoLoader size={18} />
      )}
    </section>
  );
}
