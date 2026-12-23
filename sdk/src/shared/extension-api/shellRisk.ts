export type ShellRisk = 'read' | 'write' | 'destructive';

export interface ShellAssessment {
  risk: ShellRisk;
  /** Why it is not `read`, in words the user can read on an approval card. Empty for `read`. */
  reason: string;
}

export const SHELL_RISK_RANK: Record<ShellRisk, number> = { read: 0, write: 1, destructive: 2 };

/** Judges one command an extension knows (`kubectl`) by its arguments. */
export type ShellCommandClassifier = (args: string[]) => ShellAssessment;
