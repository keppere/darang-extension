import { describe, expect, it } from 'vitest';
import { readEjson, writeEjson } from '../mongoEjson';
import { isoDateValue, readFileDocument, readFileValue, writeRelaxedEjson } from './fileEjson';

const relaxed = (canonical: string) => writeRelaxedEjson(readEjson(canonical));
const read = (text: string) => writeEjson(readFileValue(text));

describe('relaxed Extended JSON', () => {
  it('writes plain numbers and readable dates', () => {
    expect(
      relaxed(
        '{"i":{"$numberInt":"1"},"l":{"$numberLong":"9007199254740993"},"d":{"$numberDouble":"2.0"},' +
          '"t":{"$date":{"$numberLong":"0"}},"n":{"$numberDecimal":"1.10"}}'
      )
    ).toBe(
      '{"i":1,"l":9007199254740993,"d":2.0,"t":{"$date":"1970-01-01T00:00:00.000Z"},"n":{"$numberDecimal":"1.10"}}'
    );
  });

  it('keeps the wrapper of what JSON has no number for, and of a date without an ISO year', () => {
    for (const text of [
      '{"$numberDouble":"NaN"}',
      '{"$numberDouble":"-Infinity"}',
      '{"$date":{"$numberLong":"253402300800000"}}',
      '{"$date":{"$numberLong":"9223372036854775807"}}'
    ]) {
      expect(relaxed(text)).toBe(text);
    }
  });

  it('comes back as it was, apart from the types of numbers', () => {
    const same =
      '{"d":{"$numberDouble":"-0.0"},"e":{"$numberDouble":"1e+21"},"t":{"$date":{"$numberLong":"-1"}},' +
      '"k":{"$darangObject":[["$oid",{"$numberInt":"1"}]]},"$gt":[true,null,"x"]}';
    expect(read(relaxed(same))).toBe(same);
    expect(read(relaxed('{"a":{"$numberLong":"5"}}'))).toBe('{"a":{"$numberInt":"5"}}');
  });
});

describe('a value of a file', () => {
  it('gives a plain number the smallest type that holds it', () => {
    expect(read('[1,-2147483648,2147483648,9223372036854775808,1.5,1e3,-0]')).toBe(
      '[{"$numberInt":"1"},{"$numberInt":"-2147483648"},{"$numberLong":"2147483648"},' +
        '{"$numberDouble":"9223372036854775808"},{"$numberDouble":"1.5"},{"$numberDouble":"1e3"},{"$numberDouble":"-0"}]'
    );
  });

  it('knows the older forms of dates and binary data', () => {
    expect(read('[{"$date":"2026-01-31T10:00:00.5+02:00"},{"$date":1000}]')).toBe(
      '[{"$date":{"$numberLong":"1769846400500"}},{"$date":{"$numberLong":"1000"}}]'
    );
    expect(read('{"$binary":"AQI=","$type":"00"}')).toBe(
      '{"$binary":{"base64":"AQI=","subType":"00"}}'
    );
  });

  it('refuses a wrapper it does not know, and anything but a document', () => {
    expect(() => readFileValue('{"$date":"yesterday"}')).toThrow('Malformed Extended JSON value');
    expect(() => readFileDocument(' [1]')).toThrow('A document in { } is expected here (at 1)');
  });
});

describe('isoDateValue', () => {
  it.each([
    ['2026-02-29T00:00:00Z'],
    ['2026-13-01'],
    ['2026-01-01T24:00:00Z'],
    ['2026-01-01T10:60:00Z'],
    ['1/2/2026'],
    ['20260101']
  ])('does not take %s', text => {
    expect(isoDateValue(text)).toBeUndefined();
  });

  it('takes a day alone, and years before 100', () => {
    expect(isoDateValue('1970-01-02')).toEqual({ kind: 'date', ms: '86400000' });
    expect(isoDateValue('0001-01-01T00:00:00Z')).toEqual({ kind: 'date', ms: '-62135596800000' });
  });
});
