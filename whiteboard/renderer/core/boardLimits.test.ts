import { describe, expect, it, vi } from 'vitest';
import { createEmptyScene, type WhiteboardElement } from '@ext/whiteboard/shared/format';
import { WHITEBOARD_LIMITS, parseScene, serializeScene } from '@ext/whiteboard/shared/parse';
import { duplicateAction } from '@ext/whiteboard/renderer/actions/duplicate';
import { pasteClipboardText } from '@ext/whiteboard/renderer/actions/clipboard';
import {
  lineElement,
  rectangleElement,
  textElement
} from '@ext/whiteboard/renderer/elements/index';
import { createWhiteboardSession } from './session';
import { createMockEditorContext } from './testContext';

const rects = (count: number): WhiteboardElement[] =>
  Array.from({ length: count }, (_, i) =>
    rectangleElement.createDefault({ id: `r${i}`, x: i, y: 0, width: 10, height: 10 })
  );

function sessionWith(elements: WhiteboardElement[]) {
  const session = createWhiteboardSession({ scene: { ...createEmptyScene(), elements } });
  const refused = vi.fn();
  session.subscribeRefused(refused);
  const replace = (next: WhiteboardElement[]) => session.commit(s => ({ ...s, elements: next }));
  return { session, refused, replace };
}

describe('a change that would leave a board that cannot be opened', () => {
  it('is refused with both numbers, and the board stays as it was', () => {
    const full = rects(WHITEBOARD_LIMITS.maxElements);
    const { session, refused, replace } = sessionWith(full);
    expect(parseScene(serializeScene(session.getScene())).kind).toBe('ok');
    expect(replace([...full, { ...full[0], id: 'one-more' }])).toBe(false);
    expect(refused).toHaveBeenCalledWith(
      'The whiteboard would have 10,001 elements. It can have up to 10,000.'
    );
    expect(session.getElements()).toHaveLength(10_000);
    expect(session.isDirty()).toBe(false);
  });

  it('covers a text and the points of a line', () => {
    const { refused, replace } = sessionWith([]);
    const text = textElement.createDefault({ id: 't', x: 0, y: 0, text: 'x'.repeat(100_001) });
    expect(replace([text])).toBe(false);
    expect(refused).toHaveBeenLastCalledWith(expect.stringContaining('100,001 characters'));
    const points = Array.from({ length: 50_001 }, (_, i): [number, number] => [i, i % 7]);
    expect(replace([lineElement.createDefault({ id: 'l', x: 0, y: 0, points })])).toBe(false);
    expect(refused).toHaveBeenLastCalledWith(expect.stringContaining('50,001 points'));
  });

  it('leaves a board that is over a limit free to get smaller', () => {
    const over = rects(WHITEBOARD_LIMITS.maxElements + 5);
    const { replace } = sessionWith(over);
    expect(replace(over.slice(1))).toBe(true);
  });
});

describe('actions whose change is refused', () => {
  function refusingContext() {
    const [element] = rects(1);
    const ctx = createMockEditorContext({
      scene: { ...createEmptyScene(), elements: [element] },
      selection: [element.id]
    });
    ctx.commit = () => false;
    const showNotice = vi.fn();
    ctx.showNotice = showNotice;
    return { ctx, showNotice };
  }

  it('keep the selection on elements that exist', () => {
    const { ctx } = refusingContext();
    duplicateAction.run(ctx);
    expect(ctx.getSelection()).toEqual(['r0']);
    expect(pasteClipboardText(ctx, 'hello')).toBe(false);
    expect(ctx.getSelection()).toEqual(['r0']);
  });

  it('say why a paste did nothing', () => {
    const { ctx, showNotice } = refusingContext();
    pasteClipboardText(ctx, 'x'.repeat(200_000));
    expect(showNotice).toHaveBeenCalledWith(
      'Nothing was pasted. The text has 200,000 characters. A text on a whiteboard can have up to 100,000.'
    );
  });
});
