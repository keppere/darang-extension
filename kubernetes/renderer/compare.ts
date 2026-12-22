import { parse, stringify } from 'yaml';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
/** What differs between two clusters for reasons that are not the configuration: ids, counters, times. */
const METADATA_NOISE = [
  'uid',
  'resourceVersion',
  'creationTimestamp',
  'generation',
  'selfLink',
  'managedFields',
  'deletionTimestamp'
];
const ANNOTATION_NOISE = [
  'kubectl.kubernetes.io/last-applied-configuration',
  'deployment.kubernetes.io/revision'
];
/** Addresses a cluster hands out. */
const SPEC_NOISE = ['clusterIP', 'clusterIPs'];

/**
 * An object's YAML with the parts that are different in every cluster taken out, so a comparison shows what was
 * configured differently. Secrets are already masked by the worker; the mask is what is compared.
 */
export function normalizeForCompare(yamlText: string): string {
  let doc: unknown;
  try {
    doc = parse(yamlText);
  } catch {
    return yamlText;
  }
  if (!isRecord(doc)) return yamlText;
  const copy: Obj = { ...doc };
  delete copy.status;
  if (isRecord(copy.metadata)) {
    const metadata = { ...copy.metadata };
    for (const key of METADATA_NOISE) delete metadata[key];
    if (isRecord(metadata.annotations)) {
      const annotations = { ...metadata.annotations };
      for (const key of ANNOTATION_NOISE) delete annotations[key];
      if (Object.keys(annotations).length === 0) delete metadata.annotations;
      else metadata.annotations = annotations;
    }
    copy.metadata = metadata;
  }
  if (isRecord(copy.spec)) {
    const spec = { ...copy.spec };
    for (const key of SPEC_NOISE) delete spec[key];
    // The pod template's own `creationTimestamp: null` is the API's way of saying nothing.
    if (isRecord(spec.template) && isRecord(spec.template.metadata)) {
      const metadata = { ...spec.template.metadata };
      if (metadata.creationTimestamp === null) delete metadata.creationTimestamp;
      spec.template = { ...spec.template, metadata };
    }
    copy.spec = spec;
  }
  return stringify(copy, { lineWidth: 0 });
}

/**
 * What a create would make, as the server answers a dry run (one or more `---` documents), without the fields it
 * sets itself on an object that does not exist yet (a uid, a creation time, a generation) and its empty status.
 */
export function withoutServerFields(yamlText: string): string {
  const parts = yamlText.split(/^---\s*$/m).filter(part => part.trim());
  if (parts.length === 0) return '';
  return `${parts.map(part => normalizeForCompare(part).trimEnd()).join('\n---\n')}\n`;
}
