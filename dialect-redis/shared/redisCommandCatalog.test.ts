import { describe, it, expect } from 'vitest';
import {
  STATIC_REDIS_COMMAND_DOCS,
  mergeCommandDocs,
  parseCommandDocsReply,
  parseCommandInfoReply
} from './redisCommandCatalog';

describe('redisCommandCatalog', () => {
  it('parses COMMAND INFO replies including nested container subcommands', () => {
    const reply = [
      ['get', 2, ['readonly', 'fast'], 1, 1, 1, ['@read', '@string', '@fast'], [], [], []],
      [
        'config',
        -2,
        ['loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous'],
        [],
        [],
        [
          [
            'config|get',
            -2,
            ['admin', 'loading', 'stale'],
            0,
            0,
            0,
            ['@admin', '@slow'],
            [],
            [],
            []
          ],
          [
            'config|set',
            -3,
            ['admin', 'noscript'],
            0,
            0,
            0,
            ['@admin', '@slow', '@dangerous'],
            [],
            [],
            []
          ]
        ]
      ]
    ];

    const info = parseCommandInfoReply(reply);
    expect(info.get('GET')?.flags.has('readonly')).toBe(true);
    expect(info.get('CONFIG|GET')?.flags.has('admin')).toBe(true);
    expect(info.get('CONFIG|SET')?.flags.has('noscript')).toBe(true);
  });

  it('parses COMMAND DOCS replies under both RESP2 flat arrays and RESP3 maps', () => {
    const resp2 = [
      'get',
      [
        'summary',
        'Get the value of a key',
        'since',
        '1.0.0',
        'group',
        'string',
        'complexity',
        'O(1)',
        'arguments',
        [['name', 'key', 'type', 'key']]
      ],
      'config',
      [
        'summary',
        'A container for server configuration commands',
        'group',
        'server',
        'subcommands',
        [
          'config|get',
          [
            'summary',
            'Returns the effective values of configuration parameters',
            'group',
            'server',
            'arguments',
            [['name', 'parameter', 'type', 'pattern', 'multiple', true]]
          ]
        ]
      ]
    ];

    const docs2 = parseCommandDocsReply(resp2);
    expect(docs2.find(d => d.name === 'GET')).toMatchObject({
      name: 'GET',
      syntax: 'GET key',
      summary: 'Get the value of a key',
      group: 'string',
      since: '1.0.0',
      complexity: 'O(1)'
    });
    expect(docs2.find(d => d.name === 'CONFIG GET')).toMatchObject({
      name: 'CONFIG GET',
      syntax: 'CONFIG GET parameter [parameter ...]',
      group: 'server'
    });

    const resp3 = new Map<unknown, unknown>([
      [
        'set',
        new Map<unknown, unknown>([
          ['summary', 'Set the string value of a key'],
          ['group', 'string'],
          [
            'arguments',
            [
              new Map<unknown, unknown>([
                ['name', 'key'],
                ['type', 'key']
              ]),
              new Map<unknown, unknown>([
                ['name', 'value'],
                ['type', 'string']
              ]),
              new Map<unknown, unknown>([
                ['name', 'condition'],
                ['type', 'oneof'],
                ['optional', true],
                [
                  'arguments',
                  [
                    new Map<unknown, unknown>([
                      ['name', 'nx'],
                      ['type', 'pure-token'],
                      ['token', 'NX']
                    ]),
                    new Map<unknown, unknown>([
                      ['name', 'xx'],
                      ['type', 'pure-token'],
                      ['token', 'XX']
                    ])
                  ]
                ]
              ])
            ]
          ]
        ])
      ]
    ]);

    const docs3 = parseCommandDocsReply(resp3);
    expect(docs3[0]).toMatchObject({
      name: 'SET',
      syntax: 'SET key value [NX | XX]'
    });

    const merged = mergeCommandDocs(docs3, STATIC_REDIS_COMMAND_DOCS);
    expect(merged.get('SET')?.summary).toBe('Set the string value of a key');
    expect(merged.get('PING')?.group).toBe('connection');
  });
});
