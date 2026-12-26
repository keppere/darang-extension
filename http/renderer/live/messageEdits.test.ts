import { describe, expect, it } from 'vitest';
import { addMessage, editMessage, protocolsOf, removeMessage } from './messageEdits';

describe('the messages of a WebSocket request', () => {
  it('get a name that is free', () => {
    const two = addMessage(addMessage({}, 'a'), 'b');
    expect(two.messages?.map(({ name }) => name)).toEqual(['Message 1', 'Message 2']);
    const again = addMessage(removeMessage(two, 'a'), 'c');
    expect(again.messages?.map(({ name }) => name)).toEqual(['Message 2', 'Message 3']);
  });

  it('come into being when one is typed', () => {
    const socket = editMessage({ protocols: ['x'] }, 'a', { text: 'hello' });
    expect(socket).toEqual({
      protocols: ['x'],
      messages: [{ id: 'a', name: 'Message 1', text: 'hello' }]
    });
    expect(editMessage(socket, 'a', { name: 'Greeting' }).messages).toEqual([
      { id: 'a', name: 'Greeting', text: 'hello' }
    ]);
  });
});

it('reads protocols from one line', () => {
  expect(protocolsOf(' chat, v2.chat ,')).toEqual(['chat', 'v2.chat']);
  expect(protocolsOf(' , ')).toBeUndefined();
});
