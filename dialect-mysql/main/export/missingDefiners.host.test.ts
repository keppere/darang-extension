import { describe, expect, it, vi } from 'vitest';
import type { DatabaseAdapter } from '@host/main/dialects';
import { missingDefinerNotes } from './missingDefiners';

const serverWith = (accounts: Array<[string, string]>, objects: Array<[string, string, string]>) =>
  ({
    query: vi.fn(async (sql: string) => ({
      rows: /mysql\.user/.test(sql)
        ? accounts.map(([User, Host]) => ({ User, Host }))
        : objects.map(([kind, name, definer]) => ({ kind, name, definer }))
    }))
  }) as unknown as DatabaseAdapter;

const everything = new Set([
  'a',
  'b',
  'c',
  'sales_by_month',
  'take_from_stock',
  'stock',
  'nightly'
]);

describe('missingDefinerNotes', () => {
  it('names each account that is not on the server, and what cannot run without it', async () => {
    const server = serverWith(
      [['root', '%']],
      [
        ['view', 'sales_by_month', 'webshop@%'],
        ['trigger', 'take_from_stock', 'webshop@%'],
        ['view', 'stock', 'root@%'],
        ['event', 'nightly', 'cron@localhost']
      ]
    );
    expect(await missingDefinerNotes(server, 'shop', everything)).toEqual([
      'The account webshop@% does not exist on the target, so these cannot run there: view sales_by_month, trigger take_from_stock. Create the account, or copy again with "Remove DEFINER".',
      'The account cron@localhost does not exist on the target, so this cannot run there: event nightly. Create the account, or copy again with "Remove DEFINER".'
    ]);
  });

  it('knows a MariaDB role, which has no host, and an account with an @ in its name', async () => {
    const server = serverWith(
      [
        ['reporting', ''],
        ['ada@office', '%']
      ],
      [
        ['view', 'a', 'reporting@'],
        ['view', 'b', 'reporting'],
        ['view', 'c', 'ada@office@%']
      ]
    );
    expect(await missingDefinerNotes(server, 'shop', everything)).toEqual([]);
  });

  it('does not read the accounts when nothing has a definer', async () => {
    const server = serverWith([], [['view', 'a', '']]);
    expect(await missingDefinerNotes(server, 'shop', everything)).toEqual([]);
    expect(server.query).toHaveBeenCalledTimes(1);
  });

  it('compares hosts without their case, and leaves out what this run did not copy', async () => {
    const server = serverWith(
      [
        ['app', 'db1.example.com'],
        ['', 'localhost']
      ],
      [
        ['view', 'A', 'app@DB1.Example.com'],
        ['view', 'b', 'App@db1.example.com'],
        ['view', 'c', '@localhost'],
        ['view', 'old', 'gone@%']
      ]
    );
    expect(await missingDefinerNotes(server, 'shop', new Set(['a', 'b', 'c']))).toEqual([
      expect.stringMatching(/^The account App@db1.example.com does not exist.*: view b\. /)
    ]);
    expect(server.query).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      Array(4).fill('shop'),
      'shop'
    );
  });
});
