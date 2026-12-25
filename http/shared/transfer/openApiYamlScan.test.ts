import { describe, expect, it } from 'vitest';
import { MAX_YAML_NODES, prescanYaml } from './openApiYamlScan';

const many = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

describe('prescanYaml', () => {
  it('takes brackets and quotes inside plain text for text', () => {
    expect(prescanYaml(many(200, i => `p${i}:\n  pattern: ^[^[]+$`))).toBeUndefined();
    expect(prescanYaml(many(200, i => `- a {b, c${i}`))).toBeUndefined();
    expect(prescanYaml(many(200, i => `p${i}: [it's, a, "x]"]`))).toBeUndefined();
  });

  it('is not blinded by an apostrophe', () => {
    const keys = many(MAX_YAML_NODES + 1, () => 'a: 1');
    expect(prescanYaml(`title: User's API\n${keys}`)).toContain('too large');
    expect(prescanYaml("title: User's API\n---\na: 1")).toContain('single OpenAPI document');
  });

  it('counts what a value holds behind an anchor, a tag or a quoted key', () => {
    const list = '[' + '0,'.repeat(MAX_YAML_NODES + 1) + ']';
    expect(prescanYaml(`a: &x ${list}`)).toContain('too large');
    expect(prescanYaml(`a: !!seq ${list}`)).toContain('too large');
    expect(prescanYaml(`"a": ${list}`)).toContain('too large');
    expect(prescanYaml(`{"a":${list}}`)).toContain('too large');
    expect(prescanYaml(`a: ${'['.repeat(100)}`)).toContain('too deeply');
    expect(prescanYaml(`- - ${'{a: '.repeat(100)}`)).toContain('too deeply');
  });

  it('knows how deep a line goes', () => {
    expect(prescanYaml('- '.repeat(150))).toContain('too deeply');
    expect(prescanYaml(many(150, i => `${'  '.repeat(i)}a:`))).toContain('too deeply');
    expect(prescanYaml(many(100, i => `a${i}:\n  - b:\n    - c: 1`))).toBeUndefined();
  });

  it('goes on after a block scalar in a list', () => {
    const keys = many(MAX_YAML_NODES + 1, () => '  b: 1');
    expect(prescanYaml(`- a: |\n    text\n${keys}`)).toContain('too large');
  });

  it('skips block scalars and quoted text over several lines', () => {
    expect(prescanYaml(`a: |\n  ---\n  ${'['.repeat(100)}\nb: 1`)).toBeUndefined();
    expect(prescanYaml(`a: "x\n  ${'['.repeat(100)}\n  y"\nb: 1`)).toBeUndefined();
    expect(prescanYaml("a: 'it''s\n  [ [ ['\nb: 1")).toBeUndefined();
  });
});
