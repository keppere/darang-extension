import { describe, it, expect } from 'vitest';
import { isPasswordPrompt, sanitizeServerText } from './sanitize';

describe('sanitizeServerText', () => {
  it('drops escape sequences and other controls, keeping line breaks and tabs', () => {
    expect(sanitizeServerText('Welcome\x1b]0;pwned\x07\r\n\tto \x1b[31mprod\x1b[0m')).toBe(
      'Welcome]0;pwned\r\n\tto [31mprod[0m'
    );
  });
});

describe('isPasswordPrompt', () => {
  it('recognises password prompts', () => {
    expect(isPasswordPrompt('Password: ')).toBe(true);
    expect(isPasswordPrompt("ada@box's password: ")).toBe(true);
    expect(isPasswordPrompt('Passwort: ')).toBe(true);
    expect(isPasswordPrompt('Mot de passe : ')).toBe(true);
    expect(isPasswordPrompt('Contraseña: ')).toBe(true);
    expect(isPasswordPrompt('Пароль: ')).toBe(true);
    // A code word inside a name is not a code prompt.
    expect(isPasswordPrompt('Password for crispin@code-server.prototype: ')).toBe(true);
  });

  it('never takes a one-time code prompt for one', () => {
    expect(isPasswordPrompt('Verification code: ')).toBe(false);
    expect(isPasswordPrompt('One-time password (OTP): ')).toBe(false);
    expect(isPasswordPrompt('Enter PASSCODE: ')).toBe(false);
    expect(isPasswordPrompt('Einmalkennwort: ')).toBe(false);
    expect(isPasswordPrompt('Mot de passe à usage unique : ')).toBe(false);
    expect(isPasswordPrompt('Contraseña temporal: ')).toBe(false);
    expect(isPasswordPrompt('Одноразовый пароль: ')).toBe(false);
    expect(isPasswordPrompt('一次性密码: ')).toBe(false);
  });
});
