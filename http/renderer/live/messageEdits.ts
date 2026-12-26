import type { HttpSocket, HttpSocketMessage } from '@ext/http/shared/collection.types';

/** A name that is free, such as "Message 2". */
function freeName(messages: readonly HttpSocketMessage[]): string {
  let number = messages.length + 1;
  while (messages.some(({ name }) => name === `Message ${number}`)) number += 1;
  return `Message ${number}`;
}

export function addMessage(socket: HttpSocket, id: string, text = ''): HttpSocket {
  const { messages = [] } = socket;
  return { ...socket, messages: [...messages, { id, name: freeName(messages), text }] };
}

/** Changes a message, and adds it when it is not there yet. */
export function editMessage(
  socket: HttpSocket,
  id: string,
  patch: Partial<Pick<HttpSocketMessage, 'name' | 'text'>>
): HttpSocket {
  const now = socket.messages?.some(message => message.id === id) ? socket : addMessage(socket, id);
  return {
    ...now,
    messages: now.messages?.map(message => (message.id === id ? { ...message, ...patch } : message))
  };
}

export const removeMessage = (socket: HttpSocket, id: string): HttpSocket => ({
  ...socket,
  messages: socket.messages?.filter(message => message.id !== id)
});

/** What is typed into one line, separated by commas. */
export const protocolsOf = (text: string): string[] | undefined => {
  const protocols = text
    .split(',')
    .map(protocol => protocol.trim())
    .filter(Boolean);
  return protocols.length > 0 ? protocols : undefined;
};
