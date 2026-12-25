// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"handleDisabledFileLoadingAsSuccess":true}}
import { expect, it } from 'vitest';
import { previewDocument } from './previewDocument';

it('keeps what a page looks like, and nothing that loads, runs or leads away', () => {
  const page = previewDocument(`<!doctype html><html><head>
    <meta http-equiv="refresh" content="0;url=https://evil.test/meta">
    <base href="https://evil.test/base"><link rel="stylesheet" href="https://evil.test/css">
    <style>p { color: red }</style><script>fetch('https://evil.test/js')</script></head>
    <body onload="fetch('https://evil.test/on')"><p style="margin:0">Hello</p>
    <a href="https://evil.test/a" ping="https://evil.test/ping">link</a>
    <img src="https://evil.test/img" srcset="https://evil.test/set 2x"><img src="data:image/png;base64,AA">
    <form action="https://evil.test/form"><button formaction="https://evil.test/fa">Go</button></form>
    <object data="https://evil.test/object"></object></body></html>`);
  expect(page).not.toContain('evil.test');
  expect(page).toContain('color: red');
  expect(page).toContain('<p style="margin:0">Hello</p>');
  expect(page).toContain('data:image/png;base64,AA');
  // Before anything of the page.
  expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<html'));
  expect(page).toContain("default-src 'none'");
});
