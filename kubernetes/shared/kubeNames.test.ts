import { describe, it, expect } from 'vitest';
import { NAMESPACE_NAME, OBJECT_NAME, isValidNamespace, isValidObjectName } from './kubeNames';

describe('kubeNames', () => {
  describe('isValidObjectName', () => {
    it('accepts valid object names', () => {
      expect(isValidObjectName('system:node')).toBe(true);
      expect(isValidObjectName('Foo')).toBe(true);
      expect(isValidObjectName('a.b_c')).toBe(true);
      expect(isValidObjectName('a'.repeat(253))).toBe(true);
      expect(isValidObjectName('system:public-info-viewer')).toBe(true);
      expect(isValidObjectName('my-app.v1')).toBe(true);
    });

    it('rejects invalid object names', () => {
      expect(isValidObjectName('')).toBe(false);
      expect(isValidObjectName('a'.repeat(254))).toBe(false);
      expect(isValidObjectName('a/b')).toBe(false);
      expect(isValidObjectName('.')).toBe(false);
      expect(isValidObjectName('..')).toBe(false);
      expect(isValidObjectName('a b')).toBe(false);
      expect(isValidObjectName('a%2fb')).toBe(false);
      expect(isValidObjectName('a\nb')).toBe(false);
      expect(isValidObjectName('a?b')).toBe(false);
      expect(isValidObjectName('a#b')).toBe(false);
    });
  });

  describe('isValidNamespace', () => {
    it('accepts valid namespaces', () => {
      expect(isValidNamespace('default')).toBe(true);
      expect(isValidNamespace('kube-system')).toBe(true);
      expect(isValidNamespace('a.b-c')).toBe(true);
      expect(isValidNamespace('a'.repeat(63))).toBe(true);
      expect(isValidNamespace('a'.repeat(253))).toBe(true);
    });

    it('rejects invalid namespaces', () => {
      expect(isValidNamespace('')).toBe(false);
      expect(isValidNamespace('a'.repeat(254))).toBe(false);
      expect(isValidNamespace('Kube-system')).toBe(false);
      expect(isValidNamespace('team:viewer')).toBe(false);
      expect(isValidNamespace('-leading-dash')).toBe(false);
      expect(isValidNamespace('trailing-dash-')).toBe(false);
      expect(isValidNamespace('a b')).toBe(false);
      expect(isValidNamespace('a/b')).toBe(false);
      expect(isValidNamespace('a_b')).toBe(false);
    });
  });

  describe('regex exports', () => {
    it('exports OBJECT_NAME matching allowed characters', () => {
      expect(OBJECT_NAME.test('system:node')).toBe(true);
      expect(OBJECT_NAME.test('a/b')).toBe(false);
    });

    it('exports NAMESPACE_NAME matching DNS subdomain rules', () => {
      expect(NAMESPACE_NAME.test('kube-system')).toBe(true);
      expect(NAMESPACE_NAME.test('system:node')).toBe(false);
    });
  });
});
