import { Serializer, errors } from '@elastic/elasticsearch';
import { describe, it, expect, vi } from 'vitest';
import { EsSerializer } from './esSerializer';

describe('EsSerializer', () => {
  const serializer = new EsSerializer();

  it('keeps safe integers within ±(2^53 - 1) as numbers', () => {
    const parsed = serializer.deserialize<{
      zero: number;
      small: number;
      maxSafe: number;
      minSafe: number;
    }>('{"zero":0,"small":42,"maxSafe":9007199254740991,"minSafe":-9007199254740991}');

    expect(parsed).toEqual({
      zero: 0,
      small: 42,
      maxSafe: 9007199254740991,
      minSafe: -9007199254740991
    });
  });

  it('preserves integers outside ±(2^53 - 1) as exact decimal digit strings', () => {
    const parsed = serializer.deserialize<{
      two53: string;
      negTwo53: string;
      big: string;
      negBig: string;
      maxLong: string;
      minLong: string;
      u64Max: string;
    }>(
      '{"two53":9007199254740992,"negTwo53":-9007199254740992,"big":9007199254740993,"negBig":-9007199254740993,"maxLong":9223372036854775807,"minLong":-9223372036854775808,"u64Max":18446744073709551615}'
    );

    expect(parsed).toEqual({
      two53: '9007199254740992',
      negTwo53: '-9007199254740992',
      big: '9007199254740993',
      negBig: '-9007199254740993',
      maxLong: '9223372036854775807',
      minLong: '-9223372036854775808',
      u64Max: '18446744073709551615'
    });
  });

  it('keeps floats and scientific-notation numbers as numbers', () => {
    const parsed = serializer.deserialize<{
      flt: number;
      sci: number;
      largeFloat: number;
      strNum: string;
    }>('{"flt":1.5,"sci":1.0E20,"largeFloat":9007199254740992.5,"strNum":"9007199254740993"}');

    expect(parsed).toEqual({
      flt: 1.5,
      sci: 1.0e20,
      largeFloat: Number('9007199254740992.5'),
      strNum: '9007199254740993'
    });
    expect(typeof parsed.flt).toBe('number');
    expect(typeof parsed.sci).toBe('number');
    expect(typeof parsed.largeFloat).toBe('number');
  });

  it('uses the base serializer fast path when no 16+ digit run is present', () => {
    const superSpy = vi.spyOn(Serializer.prototype, 'deserialize');
    try {
      const parsed = serializer.deserialize<{
        id: number;
        fifteenDigits: number;
        label: string;
        ok: boolean;
      }>('{"id":42,"fifteenDigits":999999999999999,"label":"ok","ok":true}');

      expect(superSpy).toHaveBeenCalledTimes(1);
      expect(parsed).toEqual({
        id: 42,
        fifteenDigits: 999999999999999,
        label: 'ok',
        ok: true
      });
    } finally {
      superSpy.mockRestore();
    }
  });

  it('keeps 16-digit safe integers as numbers when the reviver path runs', () => {
    const superSpy = vi.spyOn(Serializer.prototype, 'deserialize');
    try {
      const parsed = serializer.deserialize<{
        sixteenSafe: number;
        maxSafe: number;
        minSafe: number;
      }>('{"sixteenSafe":1000000000000000,"maxSafe":9007199254740991,"minSafe":-9007199254740991}');

      expect(superSpy).not.toHaveBeenCalled();
      expect(parsed).toEqual({
        sixteenSafe: 1000000000000000,
        maxSafe: 9007199254740991,
        minSafe: -9007199254740991
      });
      expect(typeof parsed.sixteenSafe).toBe('number');
      expect(typeof parsed.maxSafe).toBe('number');
      expect(typeof parsed.minSafe).toBe('number');
    } finally {
      superSpy.mockRestore();
    }
  });

  it('strips a leading UTF-8 BOM and wraps syntax errors as DeserializationError', () => {
    expect(serializer.deserialize('\uFEFF{"big":9007199254740993}')).toEqual({
      big: '9007199254740993'
    });
    expect(() => serializer.deserialize('{not-json')).toThrow(errors.DeserializationError);
    expect(() => serializer.deserialize('{not-json1234567890123456')).toThrow(
      errors.DeserializationError
    );
  });
});
