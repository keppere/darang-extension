import { expect, it } from 'vitest';
import { holdsQuotedCredential } from './quotedCredential';

it.each([
  `const password = 'hunter2';`,
  `request.headers.set('Authorization', 'Bearer abc123');`,
  `request.body = JSON.stringify({ "api_key": "abc123" });`,
  `SELECT 1 FROM users WHERE password = 'hunter2'`,
  `const x = 'ghp_123456789012345678901234567890123456';`
])('finds a credential in %s', code => expect(holdsQuotedCredential(code)).toBe(true));

it.each([
  `const token = variables.get('session');`,
  `request.headers.set('Authorization', 'Bearer ' + token);`,
  'request.headers.set("Authorization", `Bearer ${token}`);',
  `request.headers.set('Authorization', 'Bearer {{token}}');`,
  `if (typeof token === 'string') variables.set('session', token);`,
  `SELECT 1 FROM sessions s JOIN users u ON s.token = u.token WHERE s.token = :token`
])('finds none in %s', code => expect(holdsQuotedCredential(code)).toBe(false));
