import * as dgram from 'node:dgram';

const TYPE_TXT = 16;
const TYPE_SRV = 33;

function encodeName(name: string): Buffer {
  const labels = name.split('.').map(label => Buffer.from([label.length, ...Buffer.from(label)]));
  return Buffer.concat([...labels, Buffer.from([0])]);
}

function readName(message: Buffer, start: number): { name: string; end: number } {
  const labels: string[] = [];
  let at = start;
  while (message[at] !== 0) {
    labels.push(message.toString('latin1', at + 1, at + 1 + message[at]));
    at += message[at] + 1;
  }
  return { name: labels.join('.').toLowerCase(), end: at + 1 };
}

export interface SrvZone {
  /** What `_mongodb._tcp.<name>` lists. */
  readonly srv: Readonly<Record<string, readonly { host: string; port: number }[]>>;
  readonly txt?: Readonly<Record<string, string>>;
}

/** A DNS server on this machine that knows only `zone`, so `mongodb+srv://` is tested without the internet. */
export async function startSrvDns(
  zone: SrvZone
): Promise<{ address: string; close: () => Promise<void> }> {
  const answersFor = (name: string, type: number): Buffer[] => {
    if (type === TYPE_SRV) {
      return (zone.srv[name.replace(/^_mongodb\._tcp\./, '')] ?? []).map(({ host, port }) => {
        const head = Buffer.alloc(6);
        head.writeUInt16BE(port, 4);
        return Buffer.concat([head, encodeName(host)]);
      });
    }
    const text = type === TYPE_TXT ? zone.txt?.[name] : undefined;
    return text ? [Buffer.from([text.length, ...Buffer.from(text)])] : [];
  };

  const server = dgram.createSocket('udp4');
  server.on('message', (query, client) => {
    const { name, end } = readName(query, 12);
    const question = query.subarray(12, end + 4);
    const type = query.readUInt16BE(end);
    const records = answersFor(name, type);
    const header = Buffer.alloc(12);
    query.copy(header, 0, 0, 2);
    // A reply, authoritative; NXDOMAIN when the name has no such record.
    header.writeUInt16BE(records.length > 0 ? 0x8580 : 0x8583, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(records.length, 6);
    const answers = records.map(data => {
      const record = Buffer.alloc(10);
      record.writeUInt16BE(type, 0);
      record.writeUInt16BE(1, 2);
      record.writeUInt32BE(60, 4);
      record.writeUInt16BE(data.length, 8);
      return Buffer.concat([encodeName(name), record, data]);
    });
    server.send(Buffer.concat([header, question, ...answers]), client.port, client.address);
  });
  await new Promise<void>(resolve => server.bind(0, '127.0.0.1', resolve));
  return {
    address: `127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(() => resolve()))
  };
}
