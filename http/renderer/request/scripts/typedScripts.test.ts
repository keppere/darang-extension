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

it('starts anew in an editor that was emptied of the user’s own script', () => {
  noteTyped('r5/after', '', 'own()');
  noteTyped('r5/after', 'own()', '');
  noteTyped('r5/after', '', 'fresh()');
  expect(originOf('fresh()')).toBeUndefined();
});

it('takes what was allowed for the user’s from then on', () => {
  noteTyped('r4/after', 'read()', 'read(); more()');
  forgetOrigins(['read(); more()']);
  noteTyped('r4/after', 'read(); more()', 'read(); more(); again()');
  expect(originOf('read(); more(); again()')).toBeUndefined();
});

it('knows a text whose line ends the editor made even', () => {
  expect(isSameScript('\uFEFFa\r\nb\nc', 'a\nb\nc')).toBe(true);
  expect(isSameScript('a\nb', 'ab')).toBe(false);
});
