import { useEnvironmentsStore } from '../environments.store';
import { activeWorkspaceProjects } from '@host/renderer/workspaceScope';

/** Saves an environment whose base URL is a mock server, and answers with what to tell the user. */
export async function makeEnvironment(collectionName: string, baseUrl: string): Promise<string> {
  const { environments, save } = useEnvironmentsStore.getState();
  const base = `${collectionName} (mock)`;
  const same = environments.find(
    environment => environment.baseUrl === baseUrl && environment.name.startsWith(base)
  );
  if (same) return `The environment "${same.name}" has this address already.`;
  const taken = new Set(environments.map(({ name }) => name));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base} ${n}`;
  await save({
    name,
    environment: 'development',
    projects: activeWorkspaceProjects(),
    baseUrl,
    variables: [],
    allowedOrigins: [],
    secrets: [],
    removedSecretIds: [],
    asksBeforeChanges: true,
    network: { verifiesCertificates: true, allowsInsecureRedirect: false }
  });
  return `Saved the environment "${name}". Choose it in the collection to send its requests here.`;
}
