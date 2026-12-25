import { describe, expect, it } from 'vitest';
import { createDocBodyBudget, createSchemaCache } from './openApiLimits';
import { createRefResolver } from './openApiRefs';
import {
  numberDefault,
  primarySchemaType,
  resolveCompositeSchema,
  resolveDiscriminatorHint,
  selectNonNullBranch,
  unwrapSchemaTarget
} from './openApiSchemaDefaults';

describe('openApiSchemaDefaults', () => {
  it('unwraps single-element metadata-only allOf wrappers and caches composite schemas', () => {
    const bigSchema = { type: 'object', properties: { a: { type: 'string' } } };
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          Big: bigSchema,
          Base: {
            type: 'object',
            properties: {
              kind: { type: 'string' },
              id: { type: 'string', readOnly: true }
            }
          }
        }
      }
    };
    const resolver = createRefResolver(root);

    const unwrapped = unwrapSchemaTarget(
      { allOf: [{ $ref: '#/components/schemas/Big' }], description: 'Alias wrapper' },
      resolver
    );
    expect(unwrapped?.record).toBe(bigSchema);

    const cache = createSchemaCache();
    const composite = {
      allOf: [{ $ref: '#/components/schemas/Base' }],
      properties: { kind: { const: 'override' } }
    };
    const merged1 = resolveCompositeSchema(composite, resolver, createDocBodyBudget(), cache);
    const merged2 = resolveCompositeSchema(composite, resolver, createDocBodyBudget(), cache);
    expect(merged1).toBe(merged2);
    expect((merged1?.properties as Record<string, unknown>).kind).toEqual({ const: 'override' });
    expect(primarySchemaType({ type: ['string', 'null'] })).toBe('string');
  });

  it('resolves discriminator hints from explicit mapping or implicit schema name', () => {
    expect(
      resolveDiscriminatorHint(
        {
          discriminator: {
            propertyName: 'method',
            mapping: { card: '#/components/schemas/CardPayment' }
          }
        },
        { $ref: '#/components/schemas/CardPayment' }
      )
    ).toEqual({ propName: 'method', value: 'card' });

    expect(
      resolveDiscriminatorHint(
        { discriminator: { propertyName: 'petType' } },
        { $ref: '#/components/schemas/Cat' }
      )
    ).toEqual({ propName: 'petType', value: 'Cat' });
  });

  it('handles boolean exclusiveMinimum, non-null branch selection, and cyclic sibling $ref allOf', () => {
    expect(numberDefault({ type: 'integer', minimum: 5, exclusiveMinimum: true }, true)).toBe(6);
    expect(numberDefault({ type: 'number', minimum: 0, exclusiveMinimum: true }, false)).toBe(1);
    expect(numberDefault({ type: 'integer', minimum: 5, exclusiveMinimum: false }, true)).toBe(5);

    const root: Record<string, unknown> = {
      components: {
        schemas: {
          Cycle: {
            allOf: [{ $ref: '#/components/schemas/Cycle', description: 'loop' }],
            properties: { ok: { type: 'boolean' } }
          }
        }
      }
    };
    const resolver = createRefResolver(root);
    const chosen = selectNonNullBranch([{ type: 'null' }, { type: 'string' }], resolver);
    expect(chosen).toEqual({ type: 'string' });

    const resolvedCycle = resolveCompositeSchema(
      { $ref: '#/components/schemas/Cycle' },
      resolver,
      createDocBodyBudget(),
      createSchemaCache()
    );
    expect((resolvedCycle?.properties as Record<string, unknown>).ok).toEqual({ type: 'boolean' });
  });
});
