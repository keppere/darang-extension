import { describe, expect, it } from 'vitest';
import {
  COLLECTION_METHOD_DOCS,
  CURSOR_METHOD_DOCS,
  DATABASE_METHOD_DOCS,
  STAGE_DOCS
} from './mongoCatalog';
import { COLLECTION_METHODS, DATABASE_METHODS } from './mongoScript/methods';
import { offeredStages } from './pipelineStages';

describe('the completion catalog', () => {
  it('offers every collection and database method the parser knows, and no other', () => {
    const extra = ['explain', 'getCollection'];
    expect(
      Object.keys(COLLECTION_METHOD_DOCS)
        .filter(name => !extra.includes(name))
        .sort()
    ).toEqual([...COLLECTION_METHODS.keys()].filter(name => !extra.includes(name)).sort());
    expect(
      Object.keys(DATABASE_METHOD_DOCS)
        .filter(name => !extra.includes(name))
        .sort()
    ).toEqual([...DATABASE_METHODS.keys()].filter(name => !extra.includes(name)).sort());
  });

  it('describes every stage of the pipeline builder', () => {
    expect(offeredStages([], true).filter(stage => !(stage in STAGE_DOCS))).toEqual([]);
  });

  it('puts the cursor somewhere, or needs no argument', () => {
    const all = { ...COLLECTION_METHOD_DOCS, ...DATABASE_METHOD_DOCS, ...CURSOR_METHOD_DOCS };
    for (const { snippet } of Object.values(all)) expect(snippet).toMatch(/^\(\)$|\$\{?0/);
  });
});
