import { describe, expect, it } from 'vitest';
import {
  inputInOtherMode,
  redisBytesFromBase64,
  textToBase64,
  typedToBase64
} from './redisEditBytes';

const base64 = (...bytes: number[]) => Buffer.from(bytes).toString('base64');

describe('typedToBase64', () => {
  it('takes text as it is typed, backslashes too', () => {
    const text = redisBytesFromBase64(textToBase64('a\\x00é'));
    expect(typedToBase64(text.display, text)).toBe(text.bytes);
    expect(typedToBase64('\\q')).toBe(textToBase64('\\q'));
  });

  it('gives back every byte of a binary value from the text it is shown as', () => {
    const every = redisBytesFromBase64(base64(...Array.from({ length: 256 }, (_, i) => i)));
    expect(every.isUtf8).toBe(false);
    expect(typedToBase64(every.display, every)).toBe(every.bytes);
  });

  it('writes what was typed in the other mode, or nothing when that cannot say it', () => {
    expect(inputInOtherMode('héllo', 'text')).toBe('68 c3 a9 6c 6c 6f');
    expect(inputInOtherMode('68 c3 a9 6c 6c 6f', 'hex')).toBe('héllo');
    expect(inputInOtherMode('ff 00', 'hex')).toBe('');
    expect(inputInOtherMode('6', 'hex')).toBe('');
  });

  it('refuses an escape that is none in a binary value', () => {
    const binary = redisBytesFromBase64(base64(0xff, 0x41));
    expect(typedToBase64('\\xffB', binary)).toBe(base64(0xff, 0x42));
    expect(typedToBase64('\\xf', binary)).toBeNull();
    expect(typedToBase64('\\n', binary)).toBeNull();
    expect(typedToBase64('A\\', binary)).toBeNull();
  });
});
