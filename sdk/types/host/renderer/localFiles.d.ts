import * as ______shared_types_files_types from '@shared/types/files.types';

declare const localfsApi: {
    pickFolder: (title?: string, defaultPath?: string) => Promise<string | undefined>;
    pickFiles: (title?: string) => Promise<string[]>;
    /** Open with the default app; `opened: false` (with why) for anything that could run. */
    open: (path: string) => Promise<{
        opened: boolean;
        reason?: string;
    }>;
    reveal: (path: string) => Promise<void>;
    home: () => Promise<string>;
    roots: () => Promise<string[]>;
    resolve: (path: string, from?: string) => Promise<string>;
    list: (path: string) => Promise<______shared_types_files_types.FileListing>;
    mkdir: (path: string) => Promise<void>;
    touch: (path: string) => Promise<void>;
    rename: (from: string, to: string) => Promise<void>;
    trash: (paths: string[]) => Promise<void>;
    /** The on-disk path of a file dropped on the page, or '' for one that isn't a file. */
    pathForDroppedFile: (file: File) => string;
};

export { localfsApi as localFiles };
