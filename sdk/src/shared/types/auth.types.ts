// ──────────────────────────────────────────────
// auth.types.ts — Shared authentication types
// ──────────────────────────────────────────────

export interface UserProfile {
  id: string;
  username: string;
  email: string | null;
  avatarUrl: string | null;
}

export interface AuthSession {
  token: string;
  refresh?: string;
  user: UserProfile;
}

import type { MasterKeyLabel, MasterKeyScore } from '../utils/secretKey';

export interface MasterKeyStatus {
  hasKey: boolean;
  /** Rated below Fair (the strength check's own verdict, whatever the user's warning threshold is). */
  isWeak: boolean;
  /** 0 (Very weak) to 4 (Strong). Absent when there is no key. */
  score?: MasterKeyScore;
  label?: MasterKeyLabel;
}
