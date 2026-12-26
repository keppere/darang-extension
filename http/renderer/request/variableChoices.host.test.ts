import { describe, expect, it } from 'vitest';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import {
  emptyReason,
  namesToCapture,
  variableChoices,
  withReference,
  type ChoiceLimits
} from './variableChoices';
import type { VariablePlaces } from './variableDetails';

const field = (name: string, value = '') => ({ id: name, name, value });
const places: VariablePlaces = {
  environment: {
    baseUrl: 'https://s.test',
    variables: [field('user', '7'), field('greeting', 'Hi {{token}}'), field('order', 'old')],
    secrets: [{ id: 's', name: 'token' }]
  },
  collectionVariables: [
    field('user', 'hidden'),
    field('page', '1'),
    field('token', 'hidden'),
    field('password', 'hunter2')
  ],
  captured: [{ name: 'order' }],
  values: [field('limit', '10'), { ...field('off', 'x'), enabled: false }],
  held: {}
};

const shown = (over: Partial<VariablePlaces> = {}, toCapture: string[] = [], at?: ChoiceLimits) =>
  Object.fromEntries(
    variableChoices({ ...places, ...over }, toCapture, at).map(({ heading, options }) => [
      heading,
      options.map(({ label, detail }) => `${label}: ${detail}`)
    ])
  );

describe('the names a box can hold', () => {
  it('are listed once each, as what they stand for, with no secret and no credential', () => {
    const { 'Built in': builtIn, ...own } = shown({}, ['session', 'order', 'page']);
    expect(own).toEqual({
      Secrets: ['token: A secret'],
      'Captured from replies': [
        'order: A value captured from a reply',
        'session: Not captured yet'
      ],
      Environment: ['baseUrl: https://s.test', 'user: 7', 'greeting: Hi {{token}}'],
      Collection: ['page: 1', 'password: A credential, not shown'],
      'This request': ['limit: 10']
    });
    expect(builtIn).toHaveLength(4);
  });

  it('leave out what would bring a secret to a place that refuses one', () => {
    const at = { refusesSecrets: true };
    expect(shown({}, ['session'], at)).toMatchObject({
      Environment: ['baseUrl: https://s.test', 'user: 7'],
      'This request': ['limit: 10']
    });
    expect(Object.keys(shown({}, ['session'], at))).not.toContain('Secrets');
    expect(Object.keys(shown({}, ['session'], at))).not.toContain('Captured from replies');
  });

  it('leave out the variable whose value it is, and names no reference can hold', () => {
    const secrets = [{ id: 'a', name: 'a}b' }];
    const environment = { baseUrl: '', variables: [], secrets };
    expect(shown({ environment }, [], { ownName: 'limit' })).toEqual({
      'Captured from replies': ['order: A value captured from a reply'],
      Collection: expect.any(Array),
      'Built in': expect.any(Array)
    });
  });

  it('say why there are none of them', () => {
    const none = { collectionVariables: [], captured: [], values: undefined, held: {} };
    const secrets = [{ id: 's', name: 'token' }];
    const onlySecret = { ...none, environment: { baseUrl: '', variables: [], secrets } };
    const nothing = { ...none, environment: undefined };
    expect(emptyReason(onlySecret, [], {})).toBeUndefined();
    expect(emptyReason(onlySecret, [], { refusesSecrets: true })).toBe('refused');
    expect(emptyReason(nothing, ['session'], { refusesSecrets: true })).toBe('refused');
    expect(emptyReason(nothing, [], { refusesSecrets: true })).toBe('none');
    const own = { ...nothing, values: [field('limit', '10')] };
    expect(emptyReason(own, [], { ownName: 'limit' })).toBe('only-itself');
  });

  it('are only the built-in ones where nothing is defined', () => {
    const none = { collectionVariables: [], captured: [], values: undefined, held: {} };
    const sections = variableChoices({ ...none, environment: undefined }, []);
    expect(sections.map(({ heading }) => heading)).toEqual(['Built in']);
  });
});

it('finds the captures of a collection that can be made', () => {
  const capture = (variable: string, enabled?: false) => ({
    id: variable,
    kind: 'body' as const,
    path: '$.x',
    variable,
    enabled
  });
  const collection = {
    variables: [],
    items: [
      {
        id: 'r',
        kind: 'request',
        name: 'Log in',
        captures: [
          capture(' session '),
          capture('off', false),
          capture(''),
          capture('token'),
          capture('baseUrl')
        ]
      }
    ]
  } as unknown as HttpCollection;
  expect(namesToCapture(collection, places)).toEqual(['session']);
  // They are kept with an environment.
  expect(namesToCapture(collection, { environment: undefined, values: undefined })).toEqual([]);
});

describe('withReference', () => {
  const at = (marked: string) => {
    const start = marked.indexOf('|');
    const text = marked.replaceAll('|', '');
    const end = marked.includes('|', start + 1) ? marked.lastIndexOf('|') - 1 : start;
    const edited = withReference(text, 'id', { start, end });
    return `${edited.text.slice(0, edited.cursor)}|${edited.text.slice(edited.cursor)}`;
  };
  it('goes in at the cursor or over the selection, with the cursor behind it', () => {
    expect(at('|')).toBe('{{id}}|');
    expect(at('a|b')).toBe('a{{id}}|b');
    expect(at('Bearer |old| x')).toBe('Bearer {{id}}| x');
  });
  it('uses the braces that were opened by hand', () => {
    expect(at('a{{|')).toBe('a{{id}}|');
    expect(at('a{{us|er}}b')).toBe('a{{id}}|b');
    expect(at('{{a}}|b}}')).toBe('{{a}}{{id}}|b}}');
  });
});
