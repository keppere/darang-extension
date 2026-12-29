import type * as ValueParser from 'tedious/lib/value-parser';

type ReadValue = typeof ValueParser.readValue;

/** The driver's module itself: its row parsers read the function from it at each value. An `import` gives a copy. */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- only `require` gives the object to change
const valueParser = require('tedious/lib/value-parser') as { readValue: ReadValue };

/** What a JavaScript number keeps of every decimal number. With 16 digits it can print the same and be another number. */
const EXACT_DIGITS = 15;

/** A number when it holds exactly what `text` says, else the text. */
export function numberOrText(text: string): number | string {
  const value = Number(text);
  const digits = text.replace(/[-.]/g, '').replace(/^0+/, '');
  const isExact = digits.length <= EXACT_DIGITS || Number.isSafeInteger(value);
  // A very small one would be shown as `1e-10`.
  return isExact && String(value) === text ? value : text;
}

/** `unscaled / 10^scale` without zeros at the end. */
export function exactDecimal(unscaled: bigint, scale: number): number | string {
  const digits = String(unscaled < 0n ? -unscaled : unscaled).padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  const text = `${unscaled < 0n ? '-' : ''}${whole}${fraction && `.${fraction}`}`;
  return numberOrText(text);
}

function littleEndian(bytes: Buffer): bigint {
  return bytes.reduceRight((value, byte) => value * 256n + BigInt(byte), 0n);
}

const MONEY_SCALE = 4;

/** Money of 8 bytes has its high half first. */
function money(bytes: Buffer): number | string {
  if (bytes.length === 4) return exactDecimal(BigInt(bytes.readInt32LE(0)), MONEY_SCALE);
  const units = BigInt(bytes.readInt32LE(0)) * 0x1_0000_0000n + BigInt(bytes.readUInt32LE(4));
  return exactDecimal(units, MONEY_SCALE);
}

/**
 * The driver divides decimals and money into a JavaScript number, which keeps about 15 digits, and skips the offset of a
 * datetimeoffset. The bytes are still there, so this reads them again: the exact number (as text when a JavaScript number
 * would show another one), and the offset as `offsetMinutes` on the date.
 */
function readExact(read: ReadValue): ReadValue {
  return (buffer, start, metadata, options) => {
    const result = read(buffer, start, metadata, options);
    if (result.value === null) return result;
    const bytes = buffer.subarray(start, result.offset);
    let value: unknown;
    switch (metadata.type.name) {
      case 'DecimalN':
      case 'NumericN': {
        // A length, the sign, then the digits as one integer.
        const unscaled = littleEndian(bytes.subarray(2));
        value = exactDecimal(bytes[1] === 1 ? unscaled : -unscaled, metadata.scale ?? 0);
        break;
      }
      case 'MoneyN':
        value = money(bytes.subarray(1));
        break;
      case 'Money':
      case 'SmallMoney':
        value = money(bytes);
        break;
      case 'DateTimeOffset':
        Object.defineProperty(result.value, 'offsetMinutes', {
          value: bytes.readInt16LE(bytes.length - 2)
        });
        return result;
      default:
        return result;
    }
    return { value, offset: result.offset };
  };
}

let isInstalled = false;

/** Makes every connection of this worker read these types exactly. */
export function installExactRead(): void {
  if (isInstalled) return;
  isInstalled = true;
  valueParser.readValue = readExact(valueParser.readValue);
}
