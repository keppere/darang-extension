import { describe, expect, it } from 'vitest';
import { MAX_BODY_VALUES, serializeBoundedJson } from './openApiJson';
import { createRefResolver } from './openApiRefs';
import { synthesizeSchemaValue } from './openApiSchema';

describe('synthesizeSchemaValue', () => {
  it('synthesizes explicit values, types, formats, allOf, oneOf/anyOf, nullable, and omits readOnly', () => {
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          Base: {
            type: 'object',
            properties: {
              id: { type: 'string', readOnly: true },
              createdAt: { type: 'string', format: 'date-time' }
            }
          },
          User: {
            allOf: [
              { $ref: '#/components/schemas/Base' },
              {
                type: 'object',
                properties: {
                  email: { type: 'string', format: 'email' },
                  birthday: { type: 'string', format: 'date' },
                  role: { type: 'string', enum: ['admin', 'member'] },
                  active: { type: 'boolean', default: true },
                  tag: { const: 'v1' },
                  nickname: { type: ['string', 'null'] },
                  nothing: { type: ['null'] },
                  choice: { oneOf: [{ type: 'integer', minimum: 5 }, { type: 'string' }] },
                  scores: { type: 'array', items: { type: 'number' } }
                }
              }
            ]
          }
        }
      }
    };
    const resolver = createRefResolver(root);
    const value = synthesizeSchemaValue({ $ref: '#/components/schemas/User' }, resolver) as Record<
      string,
      unknown
    >;

    expect(value.id).toBeUndefined();
    expect(value).toEqual({
      createdAt: '2024-01-01T00:00:00Z',
      email: 'user@example.com',
      birthday: '2024-01-01',
      role: 'admin',
      active: true,
      tag: 'v1',
      nickname: 'string',
      nothing: null,
      choice: 5,
      scores: [0]
    });
  });

  it('ends self-referential loops cleanly and caps exponential doubling DAG schemas', () => {
    const schemas: Record<string, unknown> = {
      Node: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          parent: { $ref: '#/components/schemas/Node' },
          children: { type: 'array', items: { $ref: '#/components/schemas/Node' } }
        }
      }
    };
    for (let i = 0; i < 30; i++) {
      schemas[`L${i}`] = {
        type: 'object',
        properties: {
          left: { $ref: `#/components/schemas/L${i + 1}` },
          right: { $ref: `#/components/schemas/L${i + 1}` }
        }
      };
    }
    schemas.L30 = { type: 'string', example: 'leaf' };

    const resolver = createRefResolver({ components: { schemas } });
    const node = synthesizeSchemaValue({ $ref: '#/components/schemas/Node' }, resolver);
    expect(node).toEqual({ name: 'string', parent: {}, children: [{}] });

    const dagVal = synthesizeSchemaValue({ $ref: '#/components/schemas/L0' }, resolver);
    const json = serializeBoundedJson(dagVal);
    expect(() => JSON.parse(json)).not.toThrow();
    expect(json.length).toBeLessThanOrEqual(200 * 1024);
    expect(MAX_BODY_VALUES).toBe(2000);
  });

  it('fills discriminator property values for polymorphic oneOf schemas', () => {
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          BaseEvent: { type: 'object', properties: { kind: { type: 'string' } } },
          CreatedEvent: {
            allOf: [
              { $ref: '#/components/schemas/BaseEvent' },
              { type: 'object', properties: { itemId: { type: 'string', example: 'itm-1' } } }
            ]
          },
          AnyEvent: {
            oneOf: [{ $ref: '#/components/schemas/CreatedEvent' }],
            discriminator: {
              propertyName: 'kind',
              mapping: { 'item.created': '#/components/schemas/CreatedEvent' }
            }
          }
        }
      }
    };
    const val = synthesizeSchemaValue(
      { $ref: '#/components/schemas/AnyEvent' },
      createRefResolver(root)
    );
    expect(val).toEqual({ kind: 'item.created', itemId: 'itm-1' });
  });

  it('clears format: password and non-string credential literals, avoids mutating AST examples, and picks non-null oneOf/anyOf inside allOf', () => {
    const sharedExample = { name: 'Whiskers' };
    const root: Record<string, unknown> = {
      components: {
        schemas: {
          Cat: {
            type: 'object',
            example: sharedExample
          },
          PetUnion: {
            allOf: [
              {
                oneOf: [{ $ref: '#/components/schemas/Cat' }],
                discriminator: {
                  propertyName: 'petType',
                  mapping: { cat: '#/components/schemas/Cat' }
                }
              },
              { type: 'object', properties: { tag: { type: 'string', example: 't1' } } }
            ]
          }
        }
      }
    };
    const resolver = createRefResolver(root);

    expect(
      synthesizeSchemaValue(
        {
          type: 'object',
          properties: {
            pin: { type: 'string', format: 'password', example: 'hunter2' },
            code: { type: 'string', format: 'password', default: 'secret-default' },
            fixed: { format: 'password', const: 'fixed-secret' },
            pick: { format: 'password', enum: ['enum-secret'] },
            passphrase: { type: 'integer', example: 123456 },
            nullable: { anyOf: [{ type: 'null' }, { type: 'string' }] }
          }
        },
        resolver
      )
    ).toEqual({
      pin: '',
      code: '',
      fixed: '',
      pick: '',
      passphrase: '',
      nullable: 'string'
    });

    const catVal = synthesizeSchemaValue(
      {
        oneOf: [{ $ref: '#/components/schemas/Cat' }],
        discriminator: {
          propertyName: 'petType',
          mapping: { cat: '#/components/schemas/Cat' }
        }
      },
      resolver
    );
    expect(catVal).toEqual({ name: 'Whiskers', petType: 'cat' });
    expect(Object.hasOwn(sharedExample, 'petType')).toBe(false);

    const unionVal = synthesizeSchemaValue({ $ref: '#/components/schemas/PetUnion' }, resolver);
    expect(unionVal).toEqual({ name: 'Whiskers', petType: 'cat' });
    expect(Object.hasOwn(sharedExample, 'petType')).toBe(false);
  });
});
