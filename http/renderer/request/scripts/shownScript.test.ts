import { expect, it } from 'vitest';
import { shownScript } from './shownScript';

it('names what cannot be seen, and leaves the rest as it is', () => {
  const plain = "if (a) {\n\tcheck('é 日本 👍', true);\n}";
  expect(shownScript(plain)).toBe(plain);
  expect(shownScript('a\r\nb')).toBe('a\nb');
  expect(shownScript('a\u202Eb\u200Bc\u2028d\re\u{E0041}')).toBe(
    'a⟨U+202E⟩b⟨U+200B⟩c⟨U+2028⟩d⟨U+000D⟩e⟨U+E0041⟩'
  );
});
