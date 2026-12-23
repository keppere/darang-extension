import { describe, expect, it } from 'vitest';
import type { EditControl } from '../overview/types';
import { formatInput, parseInput, REMOVE } from './controls';

describe('controls', () => {
  const TEST_INPUTS = [
    '0',
    '-1',
    '1.5',
    '',
    '  ',
    '1e3',
    '100m',
    '0.5',
    '128Mi',
    '25%',
    'abc'
  ] as const;

  describe('accept/reject table for all controls', () => {
    it('evaluates string control', () => {
      const control: EditControl = { type: 'string' };
      // All single-line strings accepted without clearable, empty string is empty string
      for (const input of TEST_INPUTS) {
        const res = parseInput(control, input);
        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.value).toBe(input);
        }
      }

      // clearable
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
      // spaces are preserved as typed
      expect(parseInput(control, '  ', { clearable: true })).toEqual({
        ok: true,
        value: '  '
      });

      // multiline check
      expect(parseInput(control, 'line1\nline2').ok).toBe(false);
      expect(parseInput({ type: 'string', multiline: true }, 'line1\nline2')).toEqual({
        ok: true,
        value: 'line1\nline2'
      });
    });

    it('evaluates int control across TEST_INPUTS', () => {
      const control: EditControl = { type: 'int' };
      const expectedResults: Record<string, boolean> = {
        '0': true,
        '-1': true,
        '1.5': false,
        '': false,
        '  ': false,
        '1e3': false,
        '100m': false,
        '0.5': false,
        '128Mi': false,
        '25%': false,
        abc: false
      };

      for (const input of TEST_INPUTS) {
        const res = parseInput(control, input);
        expect(res.ok, `int validation failed for input "${input}"`).toBe(expectedResults[input]);
      }

      expect(parseInput(control, '0')).toEqual({ ok: true, value: 0 });
      expect(parseInput(control, '-1')).toEqual({ ok: true, value: -1 });
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
      expect(parseInput(control, '  ', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });

      // min/max limits
      const bounded: EditControl = { type: 'int', min: 1, max: 10 };
      expect(parseInput(bounded, '0').ok).toBe(false);
      expect(parseInput(bounded, '1')).toEqual({ ok: true, value: 1 });
      expect(parseInput(bounded, '10')).toEqual({ ok: true, value: 10 });
      expect(parseInput(bounded, '11').ok).toBe(false);
    });

    it('evaluates bool control across TEST_INPUTS', () => {
      const control: EditControl = { type: 'bool' };
      for (const input of TEST_INPUTS) {
        expect(parseInput(control, input).ok, `bool should reject "${input}"`).toBe(false);
      }

      expect(parseInput(control, 'true')).toEqual({ ok: true, value: true });
      expect(parseInput(control, 'True')).toEqual({ ok: true, value: true });
      expect(parseInput(control, 'false')).toEqual({ ok: true, value: false });
      expect(parseInput(control, 'FALSE')).toEqual({ ok: true, value: false });
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
      expect(parseInput(control, '  ', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
    });

    it('evaluates enum control across TEST_INPUTS', () => {
      const control: EditControl = {
        type: 'enum',
        options: ['Always', 'Never', 'IfNotPresent', '0']
      };

      // '0' is in options so accepted; others rejected
      expect(parseInput(control, '0')).toEqual({ ok: true, value: '0' });
      for (const input of TEST_INPUTS) {
        if (input !== '0') {
          expect(parseInput(control, input).ok, `enum should reject "${input}"`).toBe(false);
        }
      }

      expect(parseInput(control, 'Always')).toEqual({ ok: true, value: 'Always' });
      expect(parseInput(control, ' Never ')).toEqual({ ok: true, value: 'Never' });
      expect(parseInput(control, 'invalid').ok).toBe(false);
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
    });

    it('evaluates quantity control across TEST_INPUTS', () => {
      const control: EditControl = { type: 'quantity' };
      const expectedResults: Record<string, boolean> = {
        '0': true,
        '-1': false,
        '1.5': true,
        '': false,
        '  ': false,
        '1e3': true,
        '100m': true,
        '0.5': true,
        '128Mi': true,
        '25%': false,
        abc: false
      };

      for (const input of TEST_INPUTS) {
        const res = parseInput(control, input);
        expect(res.ok, `quantity validation for "${input}"`).toBe(expectedResults[input]);
        if (res.ok) {
          expect(res.value).toBe(input.trim());
        }
      }

      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
      expect(parseInput(control, '  ', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
    });

    it('evaluates duration control across TEST_INPUTS', () => {
      const control: EditControl = { type: 'duration' };
      const expectedResults: Record<string, boolean> = {
        '0': true,
        '-1': false,
        '1.5': false,
        '': false,
        '  ': false,
        '1e3': false,
        '100m': false,
        '0.5': false,
        '128Mi': false,
        '25%': false,
        abc: false
      };

      for (const input of TEST_INPUTS) {
        const res = parseInput(control, input);
        expect(res.ok, `duration validation for "${input}"`).toBe(expectedResults[input]);
      }

      expect(parseInput(control, '0')).toEqual({ ok: true, value: 0 });
      expect(parseInput(control, '30')).toEqual({ ok: true, value: 30 });
      expect(parseInput(control, '30s')).toEqual({ ok: true, value: 30 });
      expect(parseInput(control, ' 45s ')).toEqual({ ok: true, value: 45 });
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
      expect(parseInput(control, '  ', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
    });

    it('evaluates intOrPercent control across TEST_INPUTS', () => {
      const control: EditControl = { type: 'intOrPercent' };
      const expectedResults: Record<string, boolean> = {
        '0': true,
        '-1': false,
        '1.5': false,
        '': false,
        '  ': false,
        '1e3': false,
        '100m': false,
        '0.5': false,
        '128Mi': false,
        '25%': true,
        abc: false
      };

      for (const input of TEST_INPUTS) {
        const res = parseInput(control, input);
        expect(res.ok, `intOrPercent validation for "${input}"`).toBe(expectedResults[input]);
      }

      expect(parseInput(control, '0')).toEqual({ ok: true, value: 0 });
      expect(parseInput(control, '5')).toEqual({ ok: true, value: 5 });
      expect(parseInput(control, '25%')).toEqual({ ok: true, value: '25%' });
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
    });

    it('evaluates stringList control across TEST_INPUTS', () => {
      const control: EditControl = { type: 'stringList' };
      // All single-line items produce [input] except empty/whitespace
      for (const input of TEST_INPUTS) {
        const res = parseInput(control, input);
        expect(res.ok).toBe(true);
        if (res.ok) {
          if (input.trim() === '') {
            expect(res.value).toEqual([]);
          } else {
            expect(res.value).toEqual([input.trim()]);
          }
        }
      }

      expect(parseInput(control, 'a\n\nb\n  \nc')).toEqual({
        ok: true,
        value: ['a', 'b', 'c']
      });
      expect(parseInput(control, '', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
      expect(parseInput(control, '  \n  ', { clearable: true })).toEqual({
        ok: true,
        value: REMOVE
      });
    });
  });

  describe('formatInput and parseInput round trips', () => {
    it('round trips string control', () => {
      const control: EditControl = { type: 'string' };
      const value = 'my-value';
      const formatted = formatInput(control, value);
      expect(formatted).toBe('my-value');
      const parsed = parseInput(control, formatted);
      expect(parsed).toEqual({ ok: true, value });
    });

    it('round trips int control', () => {
      const control: EditControl = { type: 'int' };
      for (const value of [0, 1, 42, -5]) {
        const formatted = formatInput(control, value);
        const parsed = parseInput(control, formatted);
        expect(parsed).toEqual({ ok: true, value });
      }
    });

    it('round trips bool control', () => {
      const control: EditControl = { type: 'bool' };
      for (const value of [true, false]) {
        const formatted = formatInput(control, value);
        const parsed = parseInput(control, formatted);
        expect(parsed).toEqual({ ok: true, value });
      }
    });

    it('round trips enum control', () => {
      const control: EditControl = {
        type: 'enum',
        options: ['Always', 'Never', 'IfNotPresent']
      };
      const value = 'Never';
      const formatted = formatInput(control, value);
      const parsed = parseInput(control, formatted);
      expect(parsed).toEqual({ ok: true, value });
    });

    it('round trips quantity control', () => {
      const control: EditControl = { type: 'quantity' };
      for (const value of ['100m', '128Mi', '5Gi', '0.5', '1']) {
        const formatted = formatInput(control, value);
        const parsed = parseInput(control, formatted);
        expect(parsed).toEqual({ ok: true, value });
      }
    });

    it('round trips duration control', () => {
      const control: EditControl = { type: 'duration' };
      for (const value of [0, 30, 300]) {
        const formatted = formatInput(control, value);
        // Formatted without 's' as specified
        expect(formatted).toBe(String(value));
        const parsed = parseInput(control, formatted);
        expect(parsed).toEqual({ ok: true, value });
      }
    });

    it('round trips intOrPercent control', () => {
      const control: EditControl = { type: 'intOrPercent' };
      // number
      const numFormatted = formatInput(control, 1);
      expect(parseInput(control, numFormatted)).toEqual({ ok: true, value: 1 });

      // percent string
      const pctFormatted = formatInput(control, '25%');
      expect(parseInput(control, pctFormatted)).toEqual({ ok: true, value: '25%' });
    });

    it('round trips stringList control', () => {
      const control: EditControl = { type: 'stringList' };
      const value = ['echo', 'hello world', '--flag'];
      const formatted = formatInput(control, value);
      expect(formatted).toBe('echo\nhello world\n--flag');
      const parsed = parseInput(control, formatted);
      expect(parsed).toEqual({ ok: true, value });

      // empty list
      const emptyFormatted = formatInput(control, []);
      expect(emptyFormatted).toBe('');
      expect(parseInput(control, emptyFormatted, { clearable: false })).toEqual({
        ok: true,
        value: []
      });
    });

    it('formats undefined, null and REMOVE as empty string', () => {
      const control: EditControl = { type: 'string' };
      expect(formatInput(control, undefined)).toBe('');
      expect(formatInput(control, null)).toBe('');
      expect(formatInput(control, REMOVE)).toBe('');
    });
  });
});

describe('quantity suffixes', () => {
  it('accepts the Kubernetes suffixes and refuses look-alikes', () => {
    for (const ok of ['500m', '1.5Gi', '128Mi', '2', '1k', '3Ki', '1e3', '2E']) {
      expect(parseInput({ type: 'quantity' }, ok).ok, ok).toBe(true);
    }
    for (const bad of ['5mi', '5ni', '1K', '1ki', 'Gi', '1 Gi', '1gi', '-100m', '-2Gi']) {
      expect(parseInput({ type: 'quantity' }, bad).ok, bad).toBe(false);
    }
  });
});

describe('intOrString', () => {
  const control = { type: 'intOrString' } as const;
  it('turns digits into a number and keeps a name as text', () => {
    expect(parseInput(control, '8080')).toEqual({ ok: true, value: 8080 });
    expect(parseInput(control, 'http')).toEqual({ ok: true, value: 'http' });
    expect(parseInput(control, 'my port').ok).toBe(false);
    expect(parseInput(control, '').ok).toBe(false);
    expect(parseInput(control, '', { clearable: true })).toEqual({ ok: true, value: REMOVE });
  });
  it('round trips', () => {
    expect(parseInput(control, formatInput(control, 8080))).toEqual({ ok: true, value: 8080 });
    expect(parseInput(control, formatInput(control, 'http'))).toEqual({ ok: true, value: 'http' });
  });
});
