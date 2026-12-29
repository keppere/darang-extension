import type { Connection } from 'mysql2';
import { describe, expect, it, vi } from 'vitest';
import { queryFileStatement } from './fileStatement';

const UTF8MB4 = 224;
const LATIN1 = 8;

/** The bytes the real driver writes for `sql` in a session of this character set, without the head of the packet. */
function written(sql: string, charsetNumber: number): Buffer {
  const session = {
    config: { charsetNumber, clientFlags: 0 },
    writePacket: vi.fn<(packet: { buffer: Buffer }) => void>()
  };
  const connection = {
    query: (command: object) => {
      Reflect.get(command, 'start').call(command, undefined, session);
      return command;
    }
  };
  queryFileStatement(connection as Partial<Connection> as Connection, { sql });
  expect(session.config.charsetNumber).toBe(charsetNumber);
  return session.writePacket.mock.calls[0][0].buffer.subarray(5);
}

describe('a statement of a file', () => {
  it.each([UTF8MB4, LATIN1])('is written with the bytes of the file, charset %i', charset => {
    expect(written("SELECT 'é€💀'", charset)).toEqual(Buffer.from("SELECT 'é€💀'"));
    expect(written("SELECT '\uDCFF\uDC80\\'é'", charset)).toEqual(
      Buffer.concat([Buffer.from("SELECT '"), Buffer.from([0xff, 0x80]), Buffer.from("\\'é'")])
    );
  });
});
