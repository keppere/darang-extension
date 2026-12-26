/**
 * A saved request, as a notebook's block or a dashboard's widget names it. Those documents sync and are given to others:
 * they hold ids and nothing of the request, whose collection is the one place it is edited.
 */
export interface RequestReference {
  collectionId?: string;
  requestId?: string;
  environmentId?: string;
}

type Config = Readonly<Record<string, unknown>>;

const idIn = (config: Config, key: string): string | undefined => {
  const id = config[key];
  return typeof id === 'string' && id !== '' ? id : undefined;
};

export const referenceIn = (config: Config): RequestReference => ({
  collectionId: idIn(config, 'collectionId'),
  requestId: idIn(config, 'requestId'),
  environmentId: idIn(config, 'environmentId')
});

/** The list of the reply that a widget takes. Without one, the first that the reply's own table shows. */
export const listPathIn = (config: Config): string | undefined => idIn(config, 'path');

/** The config with a new reference. What a newer version keeps beside it stays. */
export const withReference = (config: Config, reference: RequestReference): Config =>
  withoutUndefined({ ...config, ...reference });

export const withListPath = (config: Config, path: string | undefined): Config =>
  withoutUndefined({ ...config, path });

const withoutUndefined = (config: Config): Config =>
  Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined));
