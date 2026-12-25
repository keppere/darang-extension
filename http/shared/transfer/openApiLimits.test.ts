import { describe, expect, it } from 'vitest';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import {
  createDocBodyBudget,
  isDocBodyBudgetExhausted,
  MAX_DOC_BODY_BYTES,
  MAX_DOC_BODY_PROPERTIES,
  MAX_DOC_BODY_VALUES,
  truncateNeutralizedUtf8,
  truncateUtf8,
  UniqueNameAllocator
} from './openApiLimits';
import { neutralizeTemplateBraces } from './openApiSniff';

describe('UniqueNameAllocator', () => {
  it('allocates unique names in amortized O(1) time with default and custom formatters', () => {
    const names = new UniqueNameAllocator(['baseUrl', 'token_2']);
    expect(names.allocate('token')).toBe('token');
    expect(names.allocate('token')).toBe('token_3');
    expect(names.allocate('baseUrl')).toBe('baseUrl_2');

    const envNames = new UniqueNameAllocator([], (base, n) => `${base} (${n})`);
    expect(envNames.allocate('Prod')).toBe('Prod');
    expect(envNames.allocate('Prod')).toBe('Prod (2)');
    expect(envNames.allocate('Prod')).toBe('Prod (3)');

    const t0 = performance.now();
    const bulk = new UniqueNameAllocator();
    for (let i = 0; i < 20_000; i++) bulk.allocate('same');
    expect(performance.now() - t0).toBeLessThan(500);
    expect(bulk.values().size).toBe(20_000);
  });
});

describe('OpenApiDocBodyBudget', () => {
  it('marks budget exhausted when bytes, values, or properties reach their caps', () => {
    const byBytes = createDocBodyBudget();
    expect(isDocBodyBudgetExhausted(byBytes)).toBe(false);
    byBytes.bytes = MAX_DOC_BODY_BYTES;
    expect(isDocBodyBudgetExhausted(byBytes)).toBe(true);
    expect(byBytes.exhausted).toBe(true);

    const byValues = createDocBodyBudget();
    byValues.values = MAX_DOC_BODY_VALUES;
    expect(isDocBodyBudgetExhausted(byValues)).toBe(true);

    const byProps = createDocBodyBudget();
    byProps.properties = MAX_DOC_BODY_PROPERTIES;
    expect(isDocBodyBudgetExhausted(byProps)).toBe(true);
  });

  it('truncates UTF-8 text without splitting surrogate pairs and bounds neutralized brace runs', () => {
    const emoji = 'a😀b';
    expect(truncateUtf8(emoji, 4)).toBe('a');
    expect(truncateUtf8(emoji, 5)).toBe('a😀');
    expect(utf8ByteLength(truncateUtf8('😀'.repeat(100), 17))).toBe(16);

    const braces = '{{'.repeat(100);
    const bounded = truncateNeutralizedUtf8(braces, 30, neutralizeTemplateBraces);
    expect(utf8ByteLength(bounded)).toBeLessThanOrEqual(30);
    expect(bounded.includes('{{')).toBe(false);
  });
});
