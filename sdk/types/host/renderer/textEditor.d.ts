import * as React from 'react';

type TextBoxLanguage = 'plaintext' | 'json' | 'xml' | 'html' | 'css' | 'javascript' | 'yaml' | 'markdown' | 'python' | 'go' | 'java' | 'csharp';
/** A stretch of the text drawn as a chip, such as a `{{variable}}`. `end` is past its last character. */
interface TextMark {
    start: number;
    end: number;
    /** Drawn with a dashed underline: it still needs something. */
    isMissing?: boolean;
    /** Plain text shown on hover. */
    hint?: string;
}
interface TextBoxProps {
    value: string;
    onChange?: (value: string) => void;
    language?: TextBoxLanguage;
    readOnly?: boolean;
    label: string;
    /** Finds what to draw as chips. It runs again when the text or the function changes, so keep it stable. */
    findMarks?: (text: string) => readonly TextMark[];
    /** Ctrl+Enter, or Cmd+Enter on macOS. Without it the editor keeps its own meaning of the keys. */
    onSubmit?: () => void;
    /** A `window` property the editor is published under while it is mounted, for e2e specs (`e2eKubeYaml`). */
    exposeAs?: string;
}
/**
 * A text editor that fills its box. `value` seeds it and replaces its text when it changes from outside (a
 * template chosen); what is typed goes out through `onChange`. Read-only for text that is only to be read.
 */
declare function TextBox({ value, onChange, language, readOnly, label, findMarks, onSubmit, exposeAs }: TextBoxProps): React.JSX.Element;

export { TextBox };
export type { TextBoxLanguage, TextBoxProps, TextMark };
