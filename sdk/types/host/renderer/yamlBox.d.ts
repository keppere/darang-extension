import * as React from 'react';

/**
 * A YAML editor that fills its box. `value` seeds it and replaces its text when it changes from outside (a
 * template chosen); what is typed goes out through `onChange`. Read-only for text that is only to be read.
 */
declare function YamlBox({ value, onChange, readOnly, label, exposeAs }: {
    value: string;
    onChange?: (value: string) => void;
    readOnly?: boolean;
    label: string;
    /** A `window` property the editor is published under while it is mounted, for e2e specs (`e2eKubeYaml`). */
    exposeAs?: string;
}): React.JSX.Element;
/** Two texts side by side, read-only: `before` on the left. */
declare function YamlDiff({ before, after }: {
    before: string;
    after: string;
}): React.JSX.Element;

export { YamlBox, YamlDiff };
