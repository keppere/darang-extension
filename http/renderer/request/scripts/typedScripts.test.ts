import { expect, it } from 'vitest';
import { forgetOrigins, isSameScript, noteTyped, originOf } from './typedScripts';

it('knows a script that was typed from nothing', () => {
  noteTyped('own/before', '', 'a');
  noteTyped('own/before', 'a', 'ab');
  expect(originOf('ab')).toBeUndefined();
  expect(originOf('  \n')).toBeUndefined();
});

it('does not take a script from elsewhere for the user’s, whatever is typed into it', () => {
  expect(originOf('theirs()')).toBe('theirs()');
  noteTyped('r1/before', 'theirs()', 'theirs();');
  noteTyped('r1/before', 'theirs();', 'theirs(); mine()');
  expect(originOf('theirs(); mine()')).toBe('theirs()');
  // Undone.
  noteTyped('r1/before', 'theirs();', 'theirs()');
  expect(originOf('theirs()')).toBe('theirs()');
});

it('does not take over what another device added to a script typed here', () => {
  noteTyped('r2/before', '', 'mine()');
  // `theirs()` came by sync, and the next letter is the user's.
  noteTyped('r2/before', 'mine(); theirs()', 'mine(); theirs();');
  expect(originOf('mine(); theirs();')).toBe('mine(); theirs()');
});

it('does not take over a script from elsewhere by emptying the editor and undoing that', () => {
  noteTyped('r3/after', 'foreign()', '');
  noteTyped('r3/after', '', 'foreign()');
  expect(originOf('foreign()')).toBe('foreign()');
  noteTyped('r3/after', 'foreign()', 'foreign(); a()');
  noteTyped('r3/after', 'foreign(); a()', '');
  noteTyped('r3/after', '', 'foreign(); a()');
  expect(originOf('foreign(); a()')).toBe('foreign()');
});

it('starts anew in an emptied editor', () => {
  noteTyped('r5/after', 'gone()', '');
  noteTyped('r5/after', '', 'fresh()');
  expect(originOf('fresh()')).toBeUndefined();
});

it('takes what was allowed for the origin of what is made of it', () => {
  noteTyped('r4/after', 'read()', 'read(); more()');
  forgetOrigins(['read(); more()']);
  noteTyped('r4/after', 'read(); more()', 'read(); more(); again()');
  expect(originOf('read(); more(); again()')).toBe('read(); more()');
});

it.each([
  ['at once', ['bad(); ok()', 'ok()'], ['bad(); ok()']],
  ['through a step between', ['bad(); ok()', 'bad(); a()', 'a()'], ['bad(); a()', 'bad(); ok()']],
  ['through an empty editor', ['bad(); b()', '', 'b()'], ['', 'bad(); b()']]
])('asks about what an undo brings back after a part of it was allowed: %s', (_, edits, undone) => {
  const all = [...edits, ...undone];
  all.slice(1).forEach((text, index) => {
    if (index === edits.length - 1) forgetOrigins([all[index]]);
    noteTyped('r6/before', all[index], text);
  });
  expect(originOf(all.at(-1) ?? '')).toBe(edits[0]);
});

it('does not take an undone change for the user’s because its result was typed elsewhere', () => {
  noteTyped('r7/before', '', 'same()');
  noteTyped('r8/before', 'bad(); same()', 'same()');
  expect(originOf('same()')).toBeUndefined();
  noteTyped('r8/before', 'same()', 'bad(); same()');
  expect(originOf('bad(); same()')).toBe('bad(); same()');
});

it('knows an allowed script again whose line ends the editor made even', () => {
  noteTyped('r9/before', 'a()\r\nb()', 'a()\nb();');
  noteTyped('r9/before', 'a()\nb();', 'a()\nb()');
  expect(originOf('a()\nb()')).toBe('a()\r\nb()');
});

it('knows a text whose line ends the editor made even', () => {
  expect(isSameScript('\uFEFFa\r\nb\nc', 'a\nb\nc')).toBe(true);
  expect(isSameScript('a\nb', 'ab')).toBe(false);
});
