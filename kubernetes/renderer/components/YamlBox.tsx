import { lazy, Suspense, type ComponentProps } from 'react';

// The host's YAML editor and diff load with Monaco, on first use (an async host module): the package never bundles Monaco.
const HostYamlBox = lazy(() =>
  import('@host/renderer/yamlBox').then(m => ({ default: m.YamlBox }))
);
const HostYamlDiff = lazy(() =>
  import('@host/renderer/yamlBox').then(m => ({ default: m.YamlDiff }))
);

export function YamlBox(props: ComponentProps<typeof HostYamlBox>) {
  return (
    <Suspense fallback={null}>
      <HostYamlBox {...props} />
    </Suspense>
  );
}

export function YamlDiff(props: ComponentProps<typeof HostYamlDiff>) {
  return (
    <Suspense fallback={null}>
      <HostYamlDiff {...props} />
    </Suspense>
  );
}
