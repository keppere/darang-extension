import { describe, it, expect } from 'vitest';
import {
  checkTerminalOpen,
  TERMINAL_OFF_MESSAGE,
  TERMINAL_READ_ONLY_MESSAGE,
  TERMINAL_PRODUCTION_CONFIRM_MESSAGE,
  TERMINAL_EXEC_UNTRUSTED_MESSAGE
} from './openRules';

describe('checkTerminalOpen', () => {
  const baseValid = {
    flagOn: true,
    readOnly: false,
    environment: 'development',
    clusterName: 'dev-cluster',
    confirm: undefined,
    execTrusted: true
  };

  describe('individual branches', () => {
    it('allows opening when all checks pass', () => {
      expect(checkTerminalOpen(baseValid)).toBeUndefined();
    });

    it('refuses when the flag is off', () => {
      const result = checkTerminalOpen({ ...baseValid, flagOn: false });
      expect(result).toBe(TERMINAL_OFF_MESSAGE);
      expect(result).toBe('The terminal is off for this cluster on this device. Turn it on first.');
    });

    it('refuses when the cluster is read-only', () => {
      const result = checkTerminalOpen({ ...baseValid, readOnly: true });
      expect(result).toBe(TERMINAL_READ_ONLY_MESSAGE);
      expect(result).toBe(
        "A shell holds the cluster's credentials, so a read-only cluster cannot be held to read-only in one. Use the kubectl tab, which only runs commands that look."
      );
    });

    it('refuses a production cluster without confirm', () => {
      const result = checkTerminalOpen({
        ...baseValid,
        environment: 'production',
        confirm: undefined
      });
      expect(result).toBe(TERMINAL_PRODUCTION_CONFIRM_MESSAGE);
      expect(result).toBe('This is a production cluster. Type its name to open a terminal.');
    });

    it('refuses a production cluster with mismatched confirm', () => {
      const result = checkTerminalOpen({
        ...baseValid,
        environment: 'production',
        confirm: 'other-cluster'
      });
      expect(result).toBe(TERMINAL_PRODUCTION_CONFIRM_MESSAGE);
    });

    it('permits a production cluster when confirm matches the cluster name (including trimmed)', () => {
      expect(
        checkTerminalOpen({
          ...baseValid,
          environment: 'production',
          clusterName: 'prod-cluster',
          confirm: 'prod-cluster'
        })
      ).toBeUndefined();

      expect(
        checkTerminalOpen({
          ...baseValid,
          environment: 'production',
          clusterName: 'prod-cluster',
          confirm: '  prod-cluster  '
        })
      ).toBeUndefined();
    });

    it('permits non-production environments without confirm', () => {
      expect(checkTerminalOpen({ ...baseValid, environment: 'staging' })).toBeUndefined();
      expect(checkTerminalOpen({ ...baseValid, environment: undefined })).toBeUndefined();
    });

    it('refuses when credential plugin is untrusted', () => {
      const result = checkTerminalOpen({ ...baseValid, execTrusted: false });
      expect(result).toBe(TERMINAL_EXEC_UNTRUSTED_MESSAGE);
      expect(result).toBe(
        'This cluster uses a credential plugin you have not approved on this device yet. Open its connection to review it.'
      );
    });
  });

  describe('evaluation order', () => {
    it('prioritizes read-only over the switch, the credential plugin and the production name', () => {
      const result = checkTerminalOpen({
        flagOn: false,
        readOnly: true,
        environment: 'production',
        clusterName: 'prod-cluster',
        confirm: undefined,
        execTrusted: false
      });
      expect(result).toBe(TERMINAL_READ_ONLY_MESSAGE);
    });

    it('then the switch, before the credential plugin and the production name', () => {
      const result = checkTerminalOpen({
        flagOn: false,
        readOnly: false,
        environment: 'production',
        clusterName: 'prod-cluster',
        confirm: undefined,
        execTrusted: false
      });
      expect(result).toBe(TERMINAL_OFF_MESSAGE);
    });

    it('then an untrusted credential plugin, before a production cluster asks for its name', () => {
      const result = checkTerminalOpen({
        flagOn: true,
        readOnly: false,
        environment: 'production',
        clusterName: 'prod-cluster',
        confirm: undefined,
        execTrusted: false
      });
      expect(result).toBe(TERMINAL_EXEC_UNTRUSTED_MESSAGE);
    });

    it('asks a trusted production cluster for its name last', () => {
      const result = checkTerminalOpen({
        flagOn: true,
        readOnly: false,
        environment: 'production',
        clusterName: 'prod-cluster',
        confirm: undefined,
        execTrusted: true
      });
      expect(result).toBe(TERMINAL_PRODUCTION_CONFIRM_MESSAGE);
    });
  });
});
