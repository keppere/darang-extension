import { describe, expect, it, vi } from 'vitest';
import { parseTemplate } from '@ext/http/shared/variables';
import { looksLikeOpenApi, readOpenApi } from './readOpenApi';

describe('readOpenApi', () => {
  it('imports a complete OpenAPI 3.0 YAML spec with servers, tags, refs, params, bodies, security, and secret scrubbing', () => {
    const spec = [
      'openapi: 3.0.3',
      'info:',
      '  title: Store API',
      '  version: 1.10',
      'servers:',
      '  - url: https://{env}.store.example.com/v1',
      '    description: Cloud',
      '    variables:',
      '      env:',
      '        default: api',
      '        enum: [api, staging]',
      '  - url: /relative-only',
      'tags:',
      '  - name: Orders',
      '    description: Order operations',
      '  - name: Users',
      'security:',
      '  - bearerAuth: []',
      'components:',
      '  securitySchemes:',
      '    bearerAuth:',
      '      type: http',
      '      scheme: bearer',
      '    cookieAuth:',
      '      type: apiKey',
      '      in: cookie',
      '      name: sid',
      '  parameters:',
      '    UserId:',
      '      name: id',
      '      in: path',
      '      required: true',
      '      schema:',
      '        type: integer',
      '        example: 9007199254740993',
      '  schemas:',
      '    CreateOrder:',
      '      type: object',
      '      properties:',
      '        id:',
      '          type: string',
      '          readOnly: true',
      '        date:',
      '          type: string',
      '          example: 2024-01-01',
      '        version:',
      '          type: number',
      '          example: 1.10',
      '        password:',
      '          type: string',
      '          example: super-secret-pass',
      '        note:',
      '          type: string',
      '          example: "Template {{apiToken}}"',
      'paths:',
      '  /health:',
      '    get:',
      '      security: []',
      '      description: Health probe',
      '  /users/{id}:',
      '    parameters:',
      '      - $ref: "#/components/parameters/UserId"',
      '    get:',
      '      tags: [Users]',
      '      summary: Get user',
      '      parameters:',
      '        - name: expand',
      '          in: query',
      '          style: pipeDelimited',
      '          example: [profile, roles]',
      '        - name: session',
      '          in: cookie',
      '          example: abc',
      '  /orders/{id}:',
      '    post:',
      '      tags: [Orders]',
      '      operationId: createOrder',
      '      servers:',
      '        - url: https://orders.example.com/v2',
      '      parameters:',
      '        - name: id',
      '          in: path',
      '          required: true',
      '          schema:',
      '            type: string',
      '            example: ord-42',
      '        - $ref: "./external.yaml#/CommonParam"',
      '      requestBody:',
      '        content:',
      '          application/json:',
      '            schema:',
      '              $ref: "#/components/schemas/CreateOrder"',
      '  /extra:',
      '    delete:',
      '      tags: [Misc]',
      '      security:',
      '        - cookieAuth: []'
    ].join('\n');

    expect(looksLikeOpenApi(spec)).toBe(true);
    const res = readOpenApi(spec);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.environments).toEqual([
      {
        name: 'Cloud',
        baseUrl: 'https://{{env}}.store.example.com/v1',
        variables: [{ id: expect.any(String), name: 'env', value: 'api' }]
      }
    ]);

    expect(res.collection.auth).toEqual({ kind: 'bearer', token: '{{apiToken}}' });

    const folders = res.collection.items.filter(item => item.kind === 'folder');
    expect(folders.map(f => f.name)).toEqual(['Orders', 'Users', 'Misc']);
    expect(folders[0].docs).toEqual({ markdown: 'Order operations' });

    const requests = res.collection.items.filter(item => item.kind === 'request');
    const health = requests.find(r => r.name === 'GET /health');
    expect(health?.parentId).toBeUndefined();
    expect(health?.request.auth).toEqual({ kind: 'none' });
    expect(health?.docs).toEqual({ markdown: 'Health probe' });

    const getUser = requests.find(r => r.name === 'Get user');
    expect(getUser?.request.url).toBe('{{baseUrl}}/users/{{id}}');
    expect(getUser?.request.params).toEqual([
      { id: expect.any(String), name: 'expand', value: 'profile|roles', enabled: false }
    ]);

    const createOrder = requests.find(r => r.name === 'createOrder');
    expect(createOrder?.request.url).toBe('https://orders.example.com/v2/orders/{{id_2}}');
    expect(createOrder?.request.body?.kind).toBe('json');
    if (createOrder?.request.body?.kind === 'json') {
      const bodyText = createOrder.request.body.text;
      expect(bodyText).toContain('2024-01-01');
      expect(bodyText).toContain('1.10');
      expect(bodyText).not.toContain('super-secret-pass');
      expect(bodyText).toContain('{{password}}');
      // Only `{{password}}` is a real variable reference; `{{apiToken}}` in the example was escaped.
      const vars = parseTemplate(bodyText)
        .filter(p => p.kind === 'variable')
        .map(p => p.name);
      expect(vars).toEqual(['password']);
      const parsedBody = JSON.parse(bodyText) as Record<string, unknown>;
      expect(parsedBody.id).toBeUndefined();
      expect(parsedBody.note).toBe('Template {{apiToken}}');
    }

    const idVars = res.collection.variables.map(v => ({ name: v.name, value: v.value }));
    expect(idVars).toEqual([
      { name: 'id', value: '9007199254740993' },
      { name: 'id_2', value: 'ord-42' }
    ]);

    expect(res.secrets).toEqual([
      { name: 'password', value: 'super-secret-pass' },
      { name: 'apiToken', value: '' }
    ]);

    const noteKinds = res.notes.map(n => n.kind);
    expect(noteKinds).toContain('secrets-moved');
    expect(noteKinds).toContain('remote-reference');
    expect(noteKinds).toContain('relative-server-url');
    expect(noteKinds).toContain('server-override');
    expect(noteKinds).toContain('cookie-parameter');
    expect(noteKinds).toContain('unsupported-security-scheme');
  });

  it('supports OpenAPI 3.1 pathItem refs, webhooks-only specs, and rejects Swagger 2.0 and hostile inputs safely', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const spec31 = JSON.stringify({
        openapi: '3.1.0',
        info: { title: 'V31', version: '1.0.0' },
        components: {
          pathItems: {
            Ping: {
              get: { summary: 'Ping' }
            }
          }
        },
        paths: {
          '/ping': { $ref: '#/components/pathItems/Ping' }
        }
      });
      const res31 = readOpenApi(spec31);
      expect(res31.ok).toBe(true);
      if (res31.ok) {
        expect(res31.collection.items).toHaveLength(1);
      }

      const noPaths31 = readOpenApi(
        JSON.stringify({ openapi: '3.1.0', info: { title: 'Empty', version: '1.0.0' } })
      );
      expect(noPaths31.ok).toBe(true);
      if (noPaths31.ok) expect(noPaths31.collection.items).toEqual([]);

      const swagger2 = readOpenApi(
        JSON.stringify({ swagger: '2.0', info: { title: 'Old' }, paths: {} })
      );
      expect(swagger2.ok).toBe(false);
      if (!swagger2.ok) {
        expect(swagger2.message).toContain('3.0');
        expect(swagger2.message).toContain('3.1');
      }

      expect(readOpenApi('not valid: [yaml').ok).toBe(false);
      expect(readOpenApi('{"openapi":"3.0.3","paths":"wrong"}').ok).toBe(false);
      expect((Reflect.apply(readOpenApi, undefined, [null]) as { ok: boolean }).ok).toBe(false);
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('imports recursive query and multipart schemas, combined security, stringified JSON examples, and deduplicated remote refs', () => {
    const spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Edge Cases', version: '1.0' },
      servers: [{ url: 'https://api.edges.test/v1' }],
      security: [{ apiKey: [], appHeader: [] }],
      components: {
        securitySchemes: {
          apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
          appHeader: { type: 'apiKey', in: 'header', name: 'X-App' },
          bearer: { type: 'http', scheme: 'bearer' },
          basic: { type: 'http', scheme: 'basic' }
        },
        parameters: {
          RemoteParam: { $ref: './shared.yaml#/Tenant' }
        },
        schemas: {
          LoopArray: { type: 'array', items: { $ref: '#/components/schemas/LoopArray' } }
        }
      },
      paths: {
        '/recursive-query': {
          get: {
            summary: 'Query with recursive schema',
            parameters: [
              { name: 'items', in: 'query', schema: { $ref: '#/components/schemas/LoopArray' } },
              { $ref: '#/components/parameters/RemoteParam' }
            ]
          }
        },
        '/recursive-multipart': {
          post: {
            summary: 'Multipart with recursive schema',
            parameters: [{ $ref: '#/components/parameters/RemoteParam' }],
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: {
                    type: 'object',
                    properties: {
                      nested: { $ref: '#/components/schemas/LoopArray' },
                      file: { type: 'string', format: 'binary' }
                    }
                  }
                }
              }
            }
          }
        },
        '/string-json': {
          post: {
            summary: 'Stringified JSON example',
            security: [],
            requestBody: {
              content: {
                'application/json': {
                  example: '{"a": 1, "token": "tok-literal-99", "tpl": "{{x}}"}'
                }
              }
            }
          }
        },
        '/dropped-auth': {
          get: {
            summary: 'Combined non-apiKey auth',
            security: [{ bearer: [], basic: [] }]
          }
        }
      }
    });

    const res = readOpenApi(spec);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const reqs = res.collection.items.filter(item => item.kind === 'request');
    expect(reqs).toHaveLength(4);

    const queryReq = reqs.find(r => r.name === 'Query with recursive schema');
    expect(queryReq?.request.headers).toEqual([
      { id: expect.any(String), name: 'X-App', value: '{{xApp}}' }
    ]);

    const multiReq = reqs.find(r => r.name === 'Multipart with recursive schema');
    expect(multiReq?.request.body?.kind).toBe('multipart');

    const strJsonReq = reqs.find(r => r.name === 'Stringified JSON example');
    expect(strJsonReq?.request.headers).toEqual([]);
    expect(strJsonReq?.request.auth).toEqual({ kind: 'none' });
    expect(strJsonReq?.request.body?.kind).toBe('json');
    if (strJsonReq?.request.body?.kind === 'json') {
      const text = strJsonReq.request.body.text;
      expect(text).not.toContain('tok-literal-99');
      expect(JSON.parse(text)).toEqual({ a: 1, token: '{{token}}', tpl: '{{x}}' });
      expect(
        parseTemplate(text)
          .filter(p => p.kind === 'variable')
          .map(p => p.name)
      ).toEqual(['token']);
    }

    expect(res.secrets).toContainEqual({ name: 'token', value: 'tok-literal-99' });
    expect(res.secrets).toContainEqual({ name: 'xApp', value: '' });
    expect(res.notes).toContainEqual({ kind: 'remote-reference', count: 1 });
    expect(res.notes).toContainEqual({ kind: 'security-scheme-dropped', name: 'basic' });
  });

  it('imports realistic small OpenAPI 3.0 YAML (shop) and 3.1 JSON (git host) fixtures cleanly', () => {
    const shopYaml = [
      'openapi: 3.0.3',
      'info:',
      '  title: Bramble Shop API',
      '  version: 2.10',
      'servers:',
      '  - url: https://{region}.shop.bramble.test/v1',
      '    description: Production',
      '    variables:',
      '      region:',
      '        default: us',
      '        enum: [us, eu]',
      'tags:',
      '  - name: Catalog',
      '  - name: Checkout',
      'security:',
      '  - bearerAuth: []',
      '    storeKey: []',
      'components:',
      '  securitySchemes:',
      '    bearerAuth:',
      '      type: http',
      '      scheme: bearer',
      '    storeKey:',
      '      type: apiKey',
      '      in: header',
      '      name: X-Store-Id',
      '  schemas:',
      '    BaseEntity:',
      '      type: object',
      '      properties:',
      '        id:',
      '          type: string',
      '          readOnly: true',
      '    ProductInput:',
      '      allOf:',
      '        - $ref: "#/components/schemas/BaseEntity"',
      '        - type: object',
      '          properties:',
      '            sku:',
      '              type: string',
      '              example: BRM-100',
      '            price:',
      '              type: number',
      '              example: 19.90',
      '    PaymentBase:',
      '      type: object',
      '      properties:',
      '        method:',
      '          type: string',
      '    CardPayment:',
      '      allOf:',
      '        - $ref: "#/components/schemas/PaymentBase"',
      '        - type: object',
      '          properties:',
      '            last4:',
      '              type: string',
      '              example: "4242"',
      '    PaymentMethod:',
      '      oneOf:',
      '        - $ref: "#/components/schemas/CardPayment"',
      '      discriminator:',
      '        propertyName: method',
      '        mapping:',
      '          card: "#/components/schemas/CardPayment"',
      'paths:',
      '  /products:',
      '    post:',
      '      tags: [Catalog]',
      '      summary: Create product',
      '      requestBody:',
      '        content:',
      '          application/json:',
      '            schema:',
      '              $ref: "#/components/schemas/ProductInput"',
      '  /checkout/pay:',
      '    post:',
      '      tags: [Checkout]',
      '      summary: Submit payment',
      '      requestBody:',
      '        content:',
      '          application/json:',
      '            schema:',
      '              $ref: "#/components/schemas/PaymentMethod"'
    ].join('\n');

    const shopRes = readOpenApi(shopYaml);
    expect(shopRes.ok).toBe(true);
    if (shopRes.ok) {
      expect(shopRes.environments).toHaveLength(1);
      expect(shopRes.environments[0].baseUrl).toBe('https://{{region}}.shop.bramble.test/v1');
      const reqs = shopRes.collection.items.filter(i => i.kind === 'request');
      const createProd = reqs.find(r => r.name === 'Create product');
      expect(createProd?.request.headers).toEqual([
        { id: expect.any(String), name: 'X-Store-Id', value: '{{xStoreId}}' }
      ]);
      if (createProd?.request.body?.kind === 'json') {
        expect(createProd.request.body.text).toContain('19.90');
        expect(JSON.parse(createProd.request.body.text)).toEqual({ sku: 'BRM-100', price: 19.9 });
      }
      const pay = reqs.find(r => r.name === 'Submit payment');
      if (pay?.request.body?.kind === 'json') {
        expect(JSON.parse(pay.request.body.text)).toEqual({ method: 'card', last4: '4242' });
      }
    }

    const gitHostJson = JSON.stringify({
      openapi: '3.1.0',
      info: { title: 'Anvil Git Host', version: '1.0.0' },
      servers: [{ url: 'https://api.anvil.test' }],
      security: [{ personalToken: [] }],
      components: {
        securitySchemes: { personalToken: { type: 'http', scheme: 'bearer' } },
        parameters: {
          Owner: {
            name: 'owner',
            in: 'path',
            required: true,
            schema: { type: 'string', examples: ['octo'] }
          },
          Repo: {
            name: 'repo',
            in: 'path',
            required: true,
            schema: { type: 'string', examples: ['anvil-core'] }
          }
        }
      },
      paths: {
        '/repos/{owner}/{repo}': {
          parameters: [
            { $ref: '#/components/parameters/Owner' },
            { $ref: '#/components/parameters/Repo' }
          ],
          get: { tags: ['Repositories'], summary: 'Get repository', security: [] }
        },
        '/repos/{owner}/{repo}/releases': {
          parameters: [
            { $ref: '#/components/parameters/Owner' },
            { $ref: '#/components/parameters/Repo' }
          ],
          post: {
            tags: ['Releases'],
            summary: 'Create release',
            servers: [{ url: 'https://uploads.anvil.test' }],
            requestBody: {
              content: {
                'application/merge-patch+json': {
                  schema: {
                    type: 'object',
                    properties: {
                      tag_name: { type: 'string', examples: ['v1.4.0'] },
                      notes: { type: ['string', 'null'] }
                    }
                  }
                }
              }
            }
          }
        }
      }
    });

    const gitRes = readOpenApi(gitHostJson);
    expect(gitRes.ok).toBe(true);
    if (gitRes.ok) {
      expect(gitRes.collection.variables.map(v => `${v.name}=${v.value}`)).toEqual([
        'owner=octo',
        'repo=anvil-core'
      ]);
      const reqs = gitRes.collection.items.filter(i => i.kind === 'request');
      const createRel = reqs.find(r => r.name === 'Create release');
      expect(createRel?.request.url).toBe(
        'https://uploads.anvil.test/repos/{{owner}}/{{repo}}/releases'
      );
      expect(createRel?.request.headers).toContainEqual({
        id: expect.any(String),
        name: 'Content-Type',
        value: 'application/merge-patch+json'
      });
      expect(gitRes.notes).toContainEqual({ kind: 'server-override', count: 1 });
    }
  });

  it('reserves auth placeholder names before moveSecrets, treats userinfo variables as secrets, and neutralizes docs braces', () => {
    const spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Auth Collision', version: '1.0' },
      servers: [
        {
          url: 'https://{u}:{p}@api.collision.test',
          variables: {
            u: { default: 'svc', enum: ['svc', 'bot'] },
            p: { default: 'hunter2', enum: ['hunter2', 'other'] }
          }
        }
      ],
      tags: [{ name: 'Auth', description: 'Tag {{x}}' }],
      security: [{ bearerAuth: [] }],
      components: {
        securitySchemes: {
          bearerAuth: { type: 'http', scheme: 'bearer' }
        }
      },
      paths: {
        '/secret': {
          get: {
            tags: ['Auth'],
            description: 'Uses {{y}} literally',
            parameters: [
              {
                name: 'apiToken',
                in: 'query',
                required: true,
                example: 'supersecret123'
              }
            ]
          }
        },
        '/oversized-override': {
          get: {
            servers: [
              {
                url: `https://${'{v}'.repeat(200)}.example.com`,
                variables: { v: { default: 'a'.repeat(100) } }
              }
            ]
          }
        }
      }
    });

    const res = readOpenApi(spec);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.collection.auth).toEqual({ kind: 'bearer', token: '{{apiToken}}' });
    expect(res.collection.variables).toEqual([]);
    const folder = res.collection.items.find(i => i.kind === 'folder');
    expect(folder?.docs?.markdown).toBe('Tag { {x}}');
    const req = res.collection.items.find(i => i.kind === 'request' && i.name === 'GET /secret');
    expect(req?.kind).toBe('request');
    if (req?.kind === 'request') {
      expect(req.docs?.markdown).toBe('Uses { {y}} literally');
      expect(req.request.params).toEqual([
        { id: expect.any(String), name: 'apiToken', value: '{{apiToken_2}}' }
      ]);
    }
    expect(res.secrets).toContainEqual({ name: 'apiToken', value: '' });
    expect(res.secrets).toContainEqual({ name: 'apiToken_2', value: 'supersecret123' });
    expect(res.secrets).toContainEqual({ name: 'u', value: 'svc' });
    expect(res.secrets).toContainEqual({ name: 'p', value: 'hunter2' });
    expect(res.environments[0].variables).toEqual([]);
    expect(res.notes).toContainEqual({ kind: 'servers-skipped', count: 1 });
  });
});
