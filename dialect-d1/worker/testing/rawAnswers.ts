export type FetchMock = (url: string, init: { method: string; body?: string }) => Promise<Response>;

interface ObjectResult {
  results: Record<string, unknown>[];
}

/** Lets a test give the rows of an answer as objects: `/raw` sends them as lists beside the names of the columns. */
export const withRawAnswers =
  (fetchMock: FetchMock): FetchMock =>
  async (url, init) => {
    const response = await fetchMock(url, init);
    if (!url.endsWith('/raw')) return response;
    const json = async () => {
      const body = (await response.json()) as { result: ObjectResult[] | null };
      const result = body.result?.map(({ results, ...rest }) => {
        const columns = Object.keys(results[0] ?? {});
        return {
          ...rest,
          results: { columns, rows: results.map(row => columns.map(c => row[c])) }
        };
      });
      return { ...body, result };
    };
    return { ok: response.ok, status: response.status, json } as Response;
  };
