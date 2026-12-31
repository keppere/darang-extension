import { describe, expect, it } from 'vitest';
import { mssqlTriggerEditorCapabilities } from './triggerEditor';

const args = {
  triggerName: 'note_wages',
  timing: 'AFTER',
  event: 'INSERT',
  events: ['INSERT', 'UPDATE'],
  table: 'employees',
  body: 'SET NOCOUNT ON;\nSELECT 1;\n',
  database: 'office'
};
const preview = (extra = {}) =>
  mssqlTriggerEditorCapabilities.buildPreviewSql!({ ...args, ...extra });

describe('the SQL preview of a SQL Server trigger', () => {
  it('names the schema the trigger is made in, and ends with one semicolon', () => {
    expect(preview({ schema: 'staff' })).toBe(
      'CREATE TRIGGER [staff].[note_wages]\n  ON [staff].[employees]\n' +
        '  AFTER INSERT, UPDATE\nAS\nSET NOCOUNT ON;\nSELECT 1;'
    );
  });

  it('leaves the schema out when none is known', () => {
    expect(preview()).toContain('CREATE TRIGGER [note_wages]\n  ON [employees]\n');
  });
});
