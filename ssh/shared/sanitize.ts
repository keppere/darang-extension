/**
 * Text a server sends before login (a banner, keyboard-interactive
 * instructions), made safe to put on the terminal or in a dialog: control
 * characters other than tab and line breaks are dropped, so an escape sequence
 * can't recolour, retitle or rewrite what the user sees. OpenSSH filters
 * banners the same way.
 */
// eslint-disable-next-line no-control-regex -- control characters are the point
const UNSAFE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

export function sanitizeServerText(text: string): string {
  return text.replace(UNSAFE, '');
}

/** "Password" in the languages PAM prompts commonly come in. */
const PASSWORD_WORDS =
  /password|passwort|kennwort|mot de passe|contraseña|senha|parola d'ordine|wachtwoord|lösenord|adgangskode|passord|salasana|hasło|heslo|jelszó|пароль|密码|密碼|パスワード|암호|비밀번호/i;

/**
 * A one-time code, whatever the language — the prompt may still say
 * "password" ("one-time password", "Einmalkennwort", "mot de passe à usage
 * unique"), and the account password must never be sent there.
 */
const ONE_TIME =
  /\b(code|otp|token|verification|pin|one[- ]time|temporary)\b|einmal|temporaire|usage unique|temporal|un solo uso|одноразов|jednorazow|jednorázov|kertakäyt|engangs|eenmalig|一次性|动态|動態|ワンタイム|일회용/i;

/**
 * Whether a lone hidden keyboard-interactive prompt is asking for the account
 * password — and not a one-time code, which must never be answered with it.
 */
export function isPasswordPrompt(prompt: string): boolean {
  // `user@host` names the account, not the kind of secret: a host called
  // code-server doesn't make "ada@code-server's password:" a code prompt.
  const words = prompt.replace(/\S+@\S+/g, ' ');
  return PASSWORD_WORDS.test(prompt) && !ONE_TIME.test(words);
}
