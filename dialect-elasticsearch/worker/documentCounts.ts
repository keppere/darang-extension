import type { Client } from '@elastic/elasticsearch';

/** How many names one request asks about. */
const NAMES_PER_REQUEST = 500;

interface CountAnswer {
  responses: Array<{ hits?: { total?: { value?: number } } }>;
}

/**
 * How many documents each index, alias or data stream shows. The count of `_cat/indices` also has every nested object in
 * it, and none for an alias. A name that cannot be searched, as a closed index, is left out.
 */
export async function documentCounts(
  client: Client,
  names: readonly string[]
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let at = 0; at < names.length; at += NAMES_PER_REQUEST) {
    const asked = names.slice(at, at + NAMES_PER_REQUEST);
    const { responses } = await client.transport.request<CountAnswer>({
      method: 'POST',
      path: '/_msearch',
      bulkBody: asked.flatMap(index => [{ index }, { size: 0, track_total_hits: true }])
    });
    responses.forEach(({ hits }, n) => {
      if (typeof hits?.total?.value === 'number') counts.set(asked[n], hits.total.value);
    });
  }
  return counts;
}
