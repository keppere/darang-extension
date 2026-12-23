import { describe, expect, it } from 'vitest';
import { assessKubectl } from './kubectlPolicy';

describe('assessKubectl', () => {
  it('skips global flags to find the verb', () => {
    expect(assessKubectl(['-n', 'prod', 'get', 'pods']).risk).toBe('read');
    expect(assessKubectl(['--context=x', 'delete', 'pod', 'a']).risk).toBe('destructive');
    expect(assessKubectl(['-n', 'prod', 'rollout', 'undo', 'deploy/x']).risk).toBe('destructive');
    expect(assessKubectl(['rollout', 'restart', 'deploy/x']).risk).toBe('write');
    expect(assessKubectl(['config', 'view', '--raw']).risk).toBe('write');
  });
});

describe('H4 and L1: kubectl', () => {
  it.each([
    ['get', '--raw=/api/v1/namespaces/x/secrets'],
    ['get', '--raw', '/api/v1/namespaces/x/secrets'],
    ['get', '--raw=/api/v1/namespaces/x/pods'],
    ['get', 'pods,secrets'],
    ['get', 'Secret', 'x'],
    ['get', 'SECRETS'],
    ['get', 'secret/x', '-o', 'jsonpath={.data}'],
    ['get', 'cm', '-o', 'jsonpath={.items[*].secretKeyRef}'],
    ['get', '--output=jsonpath={.data.password}', 'secret', 'x'],
    ['-n', 'x', 'get', 'secrets.v1'],
    ['describe', 'secret', 'x'],
    ['get', 'sEcRets', '-A'],
    ['config', 'view', '--raw']
  ])('%j is not read', (...args) => {
    expect(assessKubectl(args).risk).not.toBe('read');
  });

  it('finds the verb the way kubectl does', () => {
    expect(assessKubectl(['--warnings-as-errors', 'delete', '-A', 'events', '--all']).risk).toBe(
      'destructive'
    );
    expect(assessKubectl(['--warnings-as-errors', 'get', 'pods']).risk).toBe('read');
    expect(assessKubectl(['-n', 'delete', 'get', 'pods']).risk).toBe('read');
    expect(assessKubectl(['--request-timeout', '5s', 'delete', 'pod', 'x']).risk).toBe(
      'destructive'
    );
    expect(assessKubectl(['-v', '6', 'delete', 'pod', 'x']).risk).toBe('destructive');
  });

  it('does not guess when an unknown global flag may or may not take a value', () => {
    expect(assessKubectl(['--some-future-flag', 'get', 'delete', 'x']).risk).toBe('destructive');
    expect(assessKubectl(['--some-future-flag', 'delete', 'x']).risk).toBe('destructive');
    expect(assessKubectl(['--some-future-flag', 'get', 'pods']).risk).not.toBe('destructive');
  });

  it('keeps the ordinary reads', () => {
    for (const args of [
      ['get', 'pods', '-n', 'prod'],
      ['get', 'pods', '-o', 'wide'],
      ['describe', 'pod', 'api-1'],
      ['logs', 'api-1', '--tail', '50'],
      ['top', 'pods'],
      ['rollout', 'status', 'deployment/api']
    ]) {
      expect(assessKubectl(args).risk, args.join(' ')).toBe('read');
    }
  });
});

describe('agy review A: kubectl rollout', () => {
  it('rollout undo is destructive with a flag before it', () => {
    expect(assessKubectl(['rollout', '-n', 'production', 'undo', 'deployment/web']).risk).toBe(
      'destructive'
    );
    expect(assessKubectl(['rollout', '--namespace=prod', 'undo', 'deployment/web']).risk).toBe(
      'destructive'
    );
  });
});

describe('logs that never end', () => {
  it.each([
    ['logs', 'api-1', '-f'],
    ['logs', 'api-1', '--follow'],
    ['logs', 'api-1', '--follow=true'],
    ['logs', 'api-1', '--follow=1'],
    ['logs', 'api-1', '-f=true'],
    ['logs', '-pf', 'api-1'],
    ['logs', '-fp', 'api-1'],
    ['logs', '-fcapi', 'api-1'],
    // kubectl takes a command's flags before the command too.
    ['--follow=true', 'logs', 'api-1'],
    ['-pf', 'logs', 'api-1'],
    ['logs', 'api-1', '--follow=false', '--follow'],
    ['-n', 'prod', 'logs', 'api-1', '-f']
  ])('%j is a write', (...args) => {
    expect(assessKubectl(args).risk).toBe('write');
  });

  it.each([
    ['logs', 'api-1', '--follow=false'],
    ['logs', 'api-1', '-cfront'],
    ['logs', '-pcfront', 'api-1'],
    ['logs', '-lapp=front'],
    ['logs', 'api-1', '-nfoo', '--tail', '50'],
    ['logs', 'front', '-p'],
    ['logs', 'api-1', '--prefix']
  ])('%j stays a read', (...args) => {
    expect(assessKubectl(args).risk).toBe('read');
  });

  it('leaves -f alone for other verbs', () => {
    expect(assessKubectl(['get', '-f', 'pod.yaml']).risk).toBe('read');
  });
});
