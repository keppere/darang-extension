/** Shows what a database holds now, everywhere in the app. */
export async function refreshDatabase(connectionId: string, database: string): Promise<void> {
  const { refreshSchema } = await import('@host/renderer/schemaObjects');
  await refreshSchema({ connectionId, database });
}
