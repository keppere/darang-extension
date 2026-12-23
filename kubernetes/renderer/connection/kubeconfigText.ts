/**
 * A whole kubeconfig, pasted. It has to look like one (a `kind: Config` with clusters or contexts), not
 * merely mention the words: a connection string must never be mistaken for it, nor the reverse. Reading
 * it for real is main's job; this only decides where the paste goes.
 */
export function looksLikeKubeconfig(text: string): boolean {
  if (text.length >= 2 * 1024 * 1024) return false;
  // YAML, as kubectl writes it.
  if (/^\s*kind:\s*['"]?Config['"]?\s*$/m.test(text) && /^\s*(clusters|contexts):/m.test(text)) {
    return true;
  }
  // JSON, which kubectl reads as well (`kubectl config view -o json`).
  return (
    /^\s*\{/.test(text) &&
    /"kind"\s*:\s*"Config"/.test(text) &&
    /"(clusters|contexts)"\s*:/.test(text)
  );
}
