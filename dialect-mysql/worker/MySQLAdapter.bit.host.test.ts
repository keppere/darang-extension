import { describe, it, expect } from 'vitest';
import { convertBitBuffer } from './MySQLAdapter.core';
import { coerceBitDmlValue } from './MySQLAdapter.dml';

describe('MySQLAdapter — BIT conversion and DML coercion (unit, no DB)', () => {
  describe('convertBitBuffer (query read-back conversion)', () => {
    it('converts 1-bit buffer to number', () => {
      expect(convertBitBuffer(Buffer.from([1]))).toBe(1);
      expect(convertBitBuffer(Buffer.from([0]))).toBe(0);
    });

    it('converts 8-bit buffer to unsigned number', () => {
      expect(convertBitBuffer(Buffer.from([0xff]))).toBe(255);
      expect(convertBitBuffer(Buffer.from([0x7f]))).toBe(127);
    });

    it('converts multi-byte buffer in big-endian order to number', () => {
      expect(convertBitBuffer(Buffer.from([1, 2]))).toBe(258);
      expect(convertBitBuffer(Buffer.from([0x01, 0x00]))).toBe(256);
    });

    it('converts values up to MAX_SAFE_INTEGER (2^53 - 1) to number', () => {
      // 9007199254740991 = 0x1f_ffff_ffff_ffff (7 bytes)
      const bufMaxSafe = Buffer.from([0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
      const res = convertBitBuffer(bufMaxSafe);
      expect(res).toBe(9007199254740991);
      expect(typeof res).toBe('number');
    });

    it('converts values above MAX_SAFE_INTEGER to decimal digit strings', () => {
      // 9007199254740992 = 0x20_0000_0000_0000 (7 bytes)
      const buf2to53 = Buffer.from([0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
      const res2to53 = convertBitBuffer(buf2to53);
      expect(res2to53).toBe('9007199254740992');
      expect(typeof res2to53).toBe('string');

      // 64-bit all ones: 18446744073709551615 = 0xff_ffff_ffff_ffff_ffff (8 bytes)
      const buf64Max = Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
      const res64Max = convertBitBuffer(buf64Max);
      expect(res64Max).toBe('18446744073709551615');
      expect(typeof res64Max).toBe('string');
    });

    it('preserves null and undefined', () => {
      expect(convertBitBuffer(null)).toBeNull();
      expect(convertBitBuffer(undefined)).toBeUndefined();
    });

    it('handles empty buffer as 0', () => {
      expect(convertBitBuffer(Buffer.alloc(0))).toBe(0);
    });
  });

  describe('coerceBitDmlValue (DML parameter coercion)', () => {
    it('coerces "true" and "false" text to 1 and 0', () => {
      expect(coerceBitDmlValue('true')).toBe(1);
      expect(coerceBitDmlValue('FALSE')).toBe(0);
    });

    it('coerces grid string "1" and "0" to numbers', () => {
      expect(coerceBitDmlValue('1')).toBe(1);
      expect(typeof coerceBitDmlValue('1')).toBe('number');

      expect(coerceBitDmlValue('0')).toBe(0);
      expect(typeof coerceBitDmlValue('0')).toBe('number');
    });

    it('coerces digit strings within safe range to numbers', () => {
      expect(coerceBitDmlValue('255')).toBe(255);
      expect(coerceBitDmlValue('9007199254740991')).toBe(9007199254740991);
      expect(typeof coerceBitDmlValue('9007199254740991')).toBe('number');
    });

    it('coerces digit strings above 2^53 to BigInt', () => {
      const res2to53 = coerceBitDmlValue('9007199254740992');
      expect(res2to53).toBe(9007199254740992n);
      expect(typeof res2to53).toBe('bigint');

      const res64 = coerceBitDmlValue('18446744073709551615');
      expect(res64).toBe(18446744073709551615n);
      expect(typeof res64).toBe('bigint');
    });

    it('coerces booleans to 1 and 0', () => {
      expect(coerceBitDmlValue(true)).toBe(1);
      expect(coerceBitDmlValue(false)).toBe(0);
    });

    it('coerces numbers by truncating decimals', () => {
      expect(coerceBitDmlValue(1)).toBe(1);
      expect(coerceBitDmlValue(0)).toBe(0);
      expect(coerceBitDmlValue(42.8)).toBe(42);
    });

    it('coerces binary and hex string literals', () => {
      expect(coerceBitDmlValue("b'1'")).toBe(1);
      expect(coerceBitDmlValue("b'101'")).toBe(5);
      expect(coerceBitDmlValue('0b11111111')).toBe(255);
      expect(coerceBitDmlValue('0xff')).toBe(255);
    });

    it('coerces BigInt values according to safe range', () => {
      expect(coerceBitDmlValue(100n)).toBe(100);
      expect(typeof coerceBitDmlValue(100n)).toBe('number');

      expect(coerceBitDmlValue(18446744073709551615n)).toBe(18446744073709551615n);
      expect(typeof coerceBitDmlValue(18446744073709551615n)).toBe('bigint');
    });

    it('preserves null and undefined', () => {
      expect(coerceBitDmlValue(null)).toBeNull();
      expect(coerceBitDmlValue(undefined)).toBeUndefined();
    });
  });
});
