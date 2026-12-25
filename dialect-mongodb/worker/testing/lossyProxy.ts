import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

/** `before`: the server never gets the command. `after`: it carries it out, and its answer is lost. */
type Loss = 'before' | 'after';

export interface LossyProxy {
  readonly port: number;
  /** Drops the connection on the next command of this name. With `isFinal` the server cannot be reached again. */
  loseNext(command: string, loss: Loss, isFinal: boolean): void;
  /** Drops every connection now. The server cannot be reached until `restore`. */
  cut(): void;
  restore(): void;
  close(): Promise<void>;
}

/** Stands between the driver and a lab server, for losing a connection at an exact moment. */
export async function startLossyProxy(serverPort: number): Promise<LossyProxy> {
  const sockets = new Set<Socket>();
  let armed: { readonly name: Buffer; readonly loss: Loss; readonly isFinal: boolean } | undefined;
  let isUnreachable = false;

  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
  };
  const lose = (client: Socket, isFinal: boolean) => {
    isUnreachable = isFinal;
    if (!isFinal) client.destroy();
    else for (const socket of sockets) socket.destroy();
  };

  const server = createServer(client => {
    if (isUnreachable) {
      client.destroy();
      return;
    }
    const upstream = connect(serverPort, 'localhost');
    track(client);
    track(upstream);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
    let losesAnswer: { readonly isFinal: boolean } | undefined;
    client.on('data', sent => {
      if (armed && sent.includes(armed.name)) {
        const { loss, isFinal } = armed;
        armed = undefined;
        if (loss === 'before') {
          lose(client, isFinal);
          return;
        }
        losesAnswer = { isFinal };
      }
      upstream.write(sent);
    });
    upstream.on('data', answered => {
      if (losesAnswer) lose(client, losesAnswer.isFinal);
      else client.write(answered);
    });
  });
  await new Promise<void>(resolve => server.listen(0, 'localhost', resolve));

  return {
    port: (server.address() as AddressInfo).port,
    loseNext: (command, loss, isFinal) => {
      armed = { name: Buffer.from(`${command}\0`), loss, isFinal };
    },
    cut: () => {
      isUnreachable = true;
      for (const socket of sockets) socket.destroy();
    },
    restore: () => {
      isUnreachable = false;
    },
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise(resolve => server.close(() => resolve()));
    }
  };
}
