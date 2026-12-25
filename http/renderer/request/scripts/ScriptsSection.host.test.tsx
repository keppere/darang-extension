// @vitest-environment happy-dom
import { StrictMode, useEffect, useEffectEvent, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ImportedScript } from '@ext/http/shared/transfer/importResult';
import type { HttpScripts } from '@ext/http/shared/collection.types';

const { copyText } = vi.hoisted(() => ({ copyText: vi.fn(async () => true) }));
vi.mock('../../response/copyText', () => ({ copyText }));

// Like the app's editor, it also reports a text that was put into it, with its line ends made even.
vi.mock('@host/renderer/textEditor', () => ({
  TextBox: ({
    value,
    label,
    onChange
  }: {
    value: string;
    label: string;
    onChange: (text: string) => void;
  }) => {
    const report = useEffectEvent(onChange);
    useEffect(() => report(value.replace(/\r\n/g, '\n')), [value]);
    return (
      <textarea aria-label={label} value={value} onChange={event => onChange(event.target.value)} />
    );
  }
}));

import { ScriptsSection } from './ScriptsSection';
import { originOf } from './typedScripts';

afterEach(cleanup);
const onChange = vi.fn();
let receive: (scripts: HttpScripts) => void;

function Section({ start, imported }: { start?: HttpScripts; imported: ImportedScript[] }) {
  const [scripts, setScripts] = useState(start);
  useEffect(() => {
    receive = setScripts;
  }, []);
  return (
    <ScriptsSection
      requestId="r"
      requestName="One"
      imported={imported}
      isSocket={false}
      scripts={scripts}
      onChange={(phase, text) => {
        onChange(phase, text);
        setScripts(now => ({ ...now, [phase]: { text } }));
      }}
      onSend={vi.fn()}
    />
  );
}
const show = (start?: HttpScripts, imported: ImportedScript[] = []) =>
  render(
    <StrictMode>
      <Section start={start} imported={imported} />
    </StrictMode>
  );
const editor = (label: string) =>
  screen.findByLabelText<HTMLTextAreaElement>(label, { selector: 'textarea' });

it('takes what is typed for the user’s, and what arrives for someone else’s', async () => {
  onChange.mockClear();
  show();
  const before = await editor('Before the request');
  fireEvent.change(before, { target: { value: 'typed()' } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith('before', 'typed()');
  expect(originOf('typed()')).toBeUndefined();

  receive({ before: { text: 'typed()\r\nsynced()' } });
  await waitFor(() => expect(before.value).toContain('synced()'));
  // The editor reported it, and that is no edit.
  expect(onChange).toHaveBeenCalledOnce();
  expect(originOf('typed()\r\nsynced()')).toBe('typed()\r\nsynced()');
  expect(originOf('typed()\nsynced()')).toBe('typed()\nsynced()');
});

it('adds an example below what is there', async () => {
  onChange.mockClear();
  show({ after: { text: 'mine()\n' } });
  await editor('After the reply');
  fireEvent.click(screen.getByRole('button', { name: 'Check the reply' }));
  expect(onChange.mock.lastCall?.[0]).toBe('after');
  expect(onChange.mock.lastCall?.[1]).toMatch(/^mine\(\)\n\ncheck\('The status is 200'/);
});

it('says what a script of each phase can use', () => {
  show();
  const help = (phase: string) => screen.getByTestId(`http-script-help-${phase}`).textContent;
  expect(help('before')).not.toContain('declare const response');
  expect(help('after')).toContain('declare const response');
  expect(help('before')).toContain('await');
});

it('shows the scripts an import kept, whole, and copies them as they are', async () => {
  const text = 'first()\u200b;\nlast();';
  show(undefined, [
    { listen: 'prerequest', text },
    { listen: 'other', text: 'x' }
  ]);
  const kept = within(screen.getByTestId('http-imported-scripts'));
  expect(kept.getByText(/do not run here/)).toBeTruthy();
  expect(kept.getAllByTestId('http-script-to-read')[0].textContent).toContain('⟨U+200B⟩;\nlast();');
  expect(kept.getAllByTestId('http-script-to-read')[1].textContent).toContain('other, 1 line');
  expect(kept.queryByRole('textbox')).toBeNull();
  fireEvent.click(kept.getByRole('button', { name: 'Copy the script: Before the request' }));
  await waitFor(() => expect(copyText).toHaveBeenCalledWith(text));
});

it('says nothing of an import where there was none', () => {
  show();
  expect(screen.queryByTestId('http-imported-scripts')).toBeNull();
});
