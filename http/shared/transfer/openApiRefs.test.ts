import { describe, expect, it } from 'vitest';
import { createRefResolver } from './openApiRefs';

describe('createRefResolver', () => {
  it('resolves local pointers with ~0, ~1, ~01, and percent-encoding', () => {
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          'a/b~c ~1': { type: 'string', example: 'ok' },
          'with space': { type: 'integer', default: 7 }
        }
      }
    };
    const resolver = createRefResolver(root);

    const escaped = resolver.resolveObject({ $ref: '#/components/schemas/a~1b~0c%20~01' });
    expect(escaped?.record).toEqual({ type: 'string', example: 'ok' });

    const spaced = resolver.resolveObject({ $ref: '#/components/schemas/with%20space' });
    expect(spaced?.record).toEqual({ type: 'integer', default: 7 });
  });

  it('follows chained refs, merges sibling overrides, breaks cycles, and counts remote refs', () => {
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          First: { $ref: '#/components/schemas/Second', description: 'outer' },
          Second: { type: 'string', description: 'inner', example: 'hi' },
          LoopA: { $ref: '#/components/schemas/LoopB' },
          LoopB: { $ref: '#/components/schemas/LoopA' }
        }
      }
    };
    const resolver = createRefResolver(root);

    const chained = resolver.resolveObject({ $ref: '#/components/schemas/First' });
    expect(chained?.record).toEqual({ type: 'string', description: 'outer', example: 'hi' });

    expect(resolver.resolveObject({ $ref: '#/components/schemas/LoopA' })).toBeUndefined();
    expect(resolver.resolveObject({ $ref: '#/components/__proto__/polluted' })).toBeUndefined();

    expect(resolver.resolveObject({ $ref: './external.yaml#/User' })).toBeUndefined();
    expect(resolver.resolveObject({ $ref: './external.yaml#/User' })).toBeUndefined();
    expect(
      resolver.resolveObject({ $ref: 'https://example.com/schema.json#/Order' })
    ).toBeUndefined();
    for (let i = 0; i < 10; i++) {
      expect(
        resolver.resolveObject({ $ref: 'https://example.com/schema.json#/Order' })
      ).toBeUndefined();
    }
    expect(resolver.getRemoteRefCount()).toBe(2);
  });

  it('merges sibling properties and required lists and caches resolved sibling nodes', () => {
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          Base: {
            type: 'object',
            required: ['id'],
            properties: { id: { type: 'integer' } }
          }
        }
      }
    };
    const resolver = createRefResolver(root);
    const refWithSiblings = {
      $ref: '#/components/schemas/Base',
      required: ['id', 'name'],
      properties: { name: { type: 'string' } }
    };
    const first = resolver.resolveObject(refWithSiblings);
    const second = resolver.resolveObject(refWithSiblings);
    expect(first).toBe(second);
    expect(first?.record).toEqual({
      type: 'object',
      required: ['id', 'name'],
      properties: {
        id: { type: 'integer' },
        name: { type: 'string' }
      }
    });
  });
});
