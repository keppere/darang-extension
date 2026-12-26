// @vitest-environment happy-dom
import { StrictMode, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpField } from '@ext/http/shared/collection.types';
import { cookieIn } from '@ext/http/shared/headers';
import { HEADER_NAMES, headerValuesOf } from '@ext/http/shared/headerSuggestions';
import { FieldTable } from './FieldTable';
import {
  VariableInput,
  VariablesOffered,
  type OfferedVariables,
  type VariableInputProps
} from './VariableInput';

const offered: OfferedVariables = {
  places: {
    environment: { baseUrl: '', variables: [], secrets: [{ id: 's', name: 'token' }] },
    collectionVariables: [],
    captured: [],
    values: undefined,
    held: {}
  },
  toCapture: ['session'],
  emptyNote: 'Nothing here.',
  action: { label: 'Edit environment…', onClick: vi.fn() }
};

function Editor({ start, ...props }: { start: string } & Partial<VariableInputProps>) {
  const [text, setText] = useState(start);
  return <VariableInput aria-label="Box" {...props} value={text} onText={setText} />;
}

const box = () => screen.getByLabelText<HTMLInputElement>('Box');
const button = () => screen.getByRole('button', { name: 'Insert a variable' });
const row = (name: RegExp) => screen.findByRole('option', { name });
const show = (editor: React.ReactNode, over: Partial<OfferedVariables> = {}) =>
  render(
    <StrictMode>
      <VariablesOffered {...offered} {...over}>
        {editor}
      </VariablesOffered>
    </StrictMode>
  );

afterEach(cleanup);

describe('VariableInput', () => {
  it('puts a variable over the selection, and the cursor behind it', async () => {
    show(<Editor start="Bearer old!" suggestions={['Bearer x']} />);
    box().focus();
    box().setSelectionRange(7, 10);
    button().focus();
    fireEvent.click(button());
    fireEvent.click(await row(/^token/));
    expect(box().value).toBe('Bearer {{token}}!');
    await waitFor(() => expect(document.activeElement).toBe(box()));
    expect(box().selectionStart).toBe('Bearer {{token}}'.length);
    // Its own list would lie over what was just written.
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('puts it at the end of a box nobody was in', async () => {
    show(<Editor start="a" />);
    fireEvent.click(button());
    fireEvent.click(await row(/^session/));
    expect(box().value).toBe('a{{session}}');
  });

  it('replaces all of a credential', async () => {
    show(
      <Editor
        start="half a token"
        type="password"
        replacedAt={() => ({ start: 0, end: 'half a token'.length })}
      />
    );
    fireEvent.click(button());
    fireEvent.click(await row(/^token.*A secret/));
    expect(box().value).toBe('{{token}}');
  });

  it('says that there is nothing, and leads to where there can be', async () => {
    show(<Editor start="" />, {
      toCapture: [],
      places: { ...offered.places, environment: undefined }
    });
    fireEvent.click(button());
    expect(await screen.findByText('Nothing here.')).toBeTruthy();
    fireEvent.click(await row(/^Edit environment…/));
    expect(offered.action?.onClick).toHaveBeenCalledOnce();
  });

  it('has no button where no variables are offered', () => {
    render(<Editor start="" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

function Values({ name, value }: { name: string; value: string }) {
  const [fields, setFields] = useState<HttpField[]>([{ id: 'h', name, value }]);
  return (
    <FieldTable
      label="Header"
      fields={fields}
      onChange={setFields}
      hintOf={() => undefined}
      isHidden={() => true}
    />
  );
}

it.each([
  ['X-Api-Key', 'sk-123', '{{token}}'],
  ['Authorization', 'Bearer sk-123', 'Bearer {{token}}'],
  ['Authorization', 'Bearer ', 'Bearer {{token}}'],
  ['password', 'correct horse', '{{token}}'],
  // Nothing in it is hidden, so it goes in where the cursor is.
  ['X-Api-Key', '{{user}}', '{{user}}{{token}}']
])('replaces what is masked in %s: %s', async (name, before, after) => {
  show(<Values name={name} value={before} />);
  fireEvent.click(button());
  fireEvent.click(await row(/^token/));
  expect(screen.getByLabelText<HTMLInputElement>(`Value of ${name}`).value).toBe(after);
});

function Headers() {
  const [fields, setFields] = useState<HttpField[]>([{ id: 'h', name: '', value: '' }]);
  return (
    <FieldTable
      label="Header"
      fields={fields}
      onChange={setFields}
      hintOf={() => undefined}
      nameSuggestions={HEADER_NAMES}
      valueSuggestionsOf={headerValuesOf}
    />
  );
}

it('offers the names of headers, and then the values of the one that was chosen', async () => {
  show(<Headers />);
  const name = screen.getByLabelText<HTMLInputElement>('Header name');
  name.focus();
  fireEvent.change(name, { target: { value: 'content-ty' } });
  fireEvent.click(await row(/^Content-Type$/));
  expect(name.value).toBe('Content-Type');
  const value = screen.getByLabelText<HTMLInputElement>('Value of Content-Type');
  expect(value.value).toBe('');
  value.focus();
  fireEvent.click(await row(/^application\/json$/));
  expect(value.value).toBe('application/json');
});

it('replaces the value of the cookie the cursor is in, and nothing else', async () => {
  function Cookies() {
    const [headers, setHeaders] = useState<HttpField[]>([
      { id: 'h', name: 'Cookie', value: 'theme=dark; session=abc; lang=en' }
    ]);
    return (
      <FieldTable
        label="Header"
        fields={headers}
        onChange={setHeaders}
        hintOf={() => undefined}
        isHidden={() => true}
        replacedIn={cookieIn}
      />
    );
  }
  show(<Cookies />);
  const value = screen.getByLabelText<HTMLInputElement>('Value of Cookie');
  value.focus();
  value.setSelectionRange(21, 21);
  button().focus();
  fireEvent.click(button());
  fireEvent.click(await row(/^token/));
  expect(value.value).toBe('theme=dark; session={{token}}; lang=en');
});
