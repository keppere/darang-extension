/**
 * The workspace on screen as the `projects` a new connection or remote item is
 * saved with, or undefined when there is no real workspace yet (nothing loaded, or the
 * offline placeholder, which exists nowhere but in memory).
 */
declare function activeWorkspaceProjects(): Array<{
    id: string;
    name: string;
}> | undefined;

/**
 * Whether an item is listed in the selected workspace, as a predicate that changes only with the scope: for a list the
 * caller holds itself (an extension's own saved items).
 */
declare function useInSelectedWorkspace(): (projects: ReadonlyArray<{
    id: string;
}> | undefined) => boolean;
/** For code that is not a component: the same answer, read now. */
declare function isInSelectedWorkspace(projects: ReadonlyArray<{
    id: string;
}> | undefined): boolean;

export { activeWorkspaceProjects, isInSelectedWorkspace, useInSelectedWorkspace };
