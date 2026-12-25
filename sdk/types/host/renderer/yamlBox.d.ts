import * as React from 'react';
import { TextBoxProps } from './textEditor.js';

/** The text editor for YAML. */
declare function YamlBox(props: Omit<TextBoxProps, 'language'>): React.JSX.Element;
/** Two texts side by side, read-only: `before` on the left. */
declare function YamlDiff({ before, after }: {
    before: string;
    after: string;
}): React.JSX.Element;

export { YamlBox, YamlDiff };
