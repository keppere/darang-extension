/** What could load, run or lead somewhere. The frame's sandbox and the policy forbid the same once more. */
const REMOVED_ELEMENTS =
  'script, link, base, meta, iframe, frame, frameset, object, embed, applet, portal, template';
const REMOVED_ATTRIBUTES = [
  'action',
  'background',
  'formaction',
  'href',
  'ping',
  'poster',
  'srcdoc',
  'srcset',
  'target',
  'xlink:href'
];

const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";

const hasDataUrl = (element: Element): boolean =>
  /^\s*data:image\//i.test(element.getAttribute('src') ?? '');

/** A page of a reply as something to look at: it loads nothing, runs nothing and leads nowhere. */
export function previewDocument(html: string): string {
  // Parsing alone runs and loads nothing: the document belongs to no window.
  const page = new DOMParser().parseFromString(html, 'text/html');
  page.querySelectorAll(REMOVED_ELEMENTS).forEach(element => element.remove());
  for (const element of page.querySelectorAll('*')) {
    for (const { name } of [...element.attributes]) {
      if (REMOVED_ATTRIBUTES.includes(name) || name.startsWith('on')) element.removeAttribute(name);
    }
    if (element.hasAttribute('src') && !hasDataUrl(element)) element.removeAttribute('src');
  }
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}">${page.documentElement.outerHTML}`;
}
