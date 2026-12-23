import type { SshHostConfig } from '@ext/ssh/shared/types';
import { environmentWords, includesQuery } from '@host/renderer/homeSearch';

/**
 * Free-text search over an SSH host: name, address, user, environment, or the word "ssh" (so typing "s", "ss" or
 * "ssh" lists every host, as it lists every connection of a type once its name is typed).
 */
export function hostMatchesQuery(host: SshHostConfig, rawQuery: string): boolean {
  const query = rawQuery.toLowerCase().trim();
  if (!query) return true;
  return (
    includesQuery(
      [
        host.name,
        host.host,
        host.user,
        host.port ? String(host.port) : undefined,
        ...environmentWords(host.environment)
      ],
      query
    ) || 'ssh'.startsWith(query)
  );
}
