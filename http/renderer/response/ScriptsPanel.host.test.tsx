// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { HttpScriptReport } from '@ext/http/shared/send.types';
import { ScriptsPanel } from './ScriptsPanel';
import { scriptsLabelOf } from './scriptsLabel';

afterEach(cleanup);

const reports: HttpScriptReport[] = [
  { phase: 'before', logs: [], notes: ['key was not changed: it is a secret.'] },
  {
    phase: 'after',
    logs: [
      { level: 'log', text: 'one\ntwo' },
      { level: 'warn', text: 'careful' }
    ],
    notes: [],
    failure: { message: 'x is not defined', line: 3 }
  }
];

it('shows the logs, notes and failure of each script', () => {
  render(<ScriptsPanel scripts={reports} />);
  const before = screen.getByTestId('http-script-report-before').textContent;
  expect(before).toContain('key was not changed');
  expect(before).toContain('It logged nothing.');
  expect(screen.getAllByTestId('http-script-log').map(line => line.textContent)).toEqual([
    'one\ntwo',
    'Warningcareful'
  ]);
  expect(screen.getByTestId('http-script-report-after').textContent).toContain(
    'It failed in line 3: x is not defined'
  );
});

it('names the part after what became of the scripts', () => {
  expect(scriptsLabelOf()).toBeUndefined();
  expect(scriptsLabelOf([])).toBeUndefined();
  expect(scriptsLabelOf(reports.slice(0, 1))).toBe('Scripts');
  expect(scriptsLabelOf(reports)).toBe('Scripts (1 failed)');
});
