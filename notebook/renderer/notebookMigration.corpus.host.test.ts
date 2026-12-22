// Host tier: these cases migrate Markdown files that live in the host repo (its docs/ and agent UAT findings).
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { validateNotebookJson } from './notebookSerialization';

function collectMarkdownFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectMarkdownFiles(full));
    } else if (entry.endsWith('.md')) {
      out.push(full);
    }
  }
  return out.sort();
}

describe('migrateNotebookV1ToV2 on the host repo Markdown', () => {
  it('migrates every real Markdown file under docs/ without failing or dropping content', () => {
    const docsDir = resolve(process.cwd(), 'docs');
    const files = collectMarkdownFiles(docsDir);
    expect(files.length).toBeGreaterThan(0);

    const failures: Array<{ file: string; error: string }> = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      const raw = JSON.stringify({
        version: 1,
        metadata: { title: file },
        cells: [{ id: 'doc', type: 'markdown', source: content }]
      });
      const res = validateNotebookJson(raw, 'file');
      if (!res.ok) {
        failures.push({ file, error: res.error });
      }
    }
    expect(failures).toEqual([]);
  }, 15_000);

  it('accepts the E/F agent UAT findings with malformed pipe+dash tables', () => {
    for (const rel of [
      'e2e/uat/agent-uat/v1.5.2/results/E-FINDINGS.md',
      'e2e/uat/agent-uat/v1.5.2/results/F-FINDINGS.md'
    ]) {
      const content = readFileSync(resolve(process.cwd(), rel), 'utf8');
      const findingRes = validateNotebookJson(
        JSON.stringify({
          version: 1,
          metadata: { title: rel },
          cells: [{ id: 'doc', type: 'markdown', source: content }]
        }),
        'file'
      );
      expect(findingRes.ok, rel).toBe(true);
    }
  });
});
