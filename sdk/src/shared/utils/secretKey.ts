// ──────────────────────────────────────────────
// Master secret key strength evaluation and floor constants.
//
// Shared between the renderer and the main process.
// Pure function: no I/O, no logging, zero dependencies, deterministic,
// and never stores or leaks the evaluated input.
// ──────────────────────────────────────────────

// The word list is data (a JSON file): it names products, which host code may not (extension footprint).
import commonPasswords from './commonPasswords.json';

/**
 * Minimum length for the master secret key.
 *
 * The key is the only thing standing between a stolen `darang.db` and every
 * saved database credential, so the floor has to be the same wherever a key is
 * created — the welcome screen's inline prompt used to accept a single
 * character while the dedicated form demanded eight.
 */
export const MIN_SECRET_KEY_LENGTH = 8;

export const SECRET_KEY_TOO_SHORT_MESSAGE = `Use at least ${MIN_SECRET_KEY_LENGTH} characters — a longer passphrase is much harder to brute-force.`;

export type MasterKeyScore = 0 | 1 | 2 | 3 | 4;

export type MasterKeyLabel = 'Very weak' | 'Weak' | 'Fair' | 'Good' | 'Strong';

export interface MasterKeyStrength {
  score: MasterKeyScore;
  isWeak: boolean;
  label: MasterKeyLabel;
}

const SCORE_LABELS: Record<MasterKeyScore, MasterKeyLabel> = {
  0: 'Very weak',
  1: 'Weak',
  2: 'Fair',
  3: 'Good',
  4: 'Strong'
};

/**
 * Curated list of ~100 common passwords, default passwords, database identifiers,
 * and predictable strings (< 2 KB).
 */
const COMMON_PASSWORDS: readonly string[] = commonPasswords;

const COMMON_PASSWORDS_SET = new Set(COMMON_PASSWORDS);

/**
 * Standard spatial keyboard sequences (rows, columns, diagonals, and reverses).
 */
const KEYBOARD_WALKS: string[] = [
  '01234567890',
  'qwertyuiop',
  'asdfghjkl',
  'zxcvbnm',
  '09876543210',
  'poiuytrewq',
  'lkjhgfdsa',
  'mnbvcxz',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
  'qazwsxedcrfvtgbyhnujmikolp',
  'zaq1xsw2cde3vfr4bgt5nhy6mjv7',
  'zaqwsxedc',
  'p0lo9ki8mj7nh6bg5vf4cd3xs2za1q',
  'plokmijnuhbygvtfcrdxeszwaq',
  'xsw2zaq1',
  'xswqaz',
  '1q2w3e4r5t6y7u8i9o0p'
];

/**
 * Produces lowercase and common l33t-substitution variations.
 * Substitutions: @ -> a, 0 -> o, $ / 5 -> s, 3 -> e, 7 -> t, ! / 1 / | -> i (or l).
 */
function getNormalizations(raw: string): string[] {
  const sample = raw.length > 200 ? raw.slice(0, 100) + raw.slice(-100) : raw;
  const lower = sample.toLowerCase();
  const normI = lower
    .replace(/@/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/3/g, 'e')
    .replace(/7/g, 't')
    .replace(/[!1|]/g, 'i');

  const normL = lower
    .replace(/@/g, 'a')
    .replace(/0/g, 'o')
    .replace(/[$5]/g, 's')
    .replace(/3/g, 'e')
    .replace(/7/g, 't')
    .replace(/!/g, 'i')
    .replace(/1/g, 'l');

  if (lower === normI && lower === normL) {
    return [lower];
  }
  return [lower, normI, normL];
}

/**
 * Computes maximum sequential character run (ascending or descending).
 */
function getMaxSequenceLength(str: string): number {
  if (str.length < 2) return str.length;
  let maxRun = 1;
  let curAsc = 1;
  let curDesc = 1;
  const limit = Math.min(str.length, 200);

  for (let i = 1; i < limit; i++) {
    const diff = str.charCodeAt(i) - str.charCodeAt(i - 1);
    if (diff === 1) {
      curAsc++;
      curDesc = 1;
    } else if (diff === -1) {
      curDesc++;
      curAsc = 1;
    } else {
      curAsc = 1;
      curDesc = 1;
    }
    if (curAsc > maxRun) maxRun = curAsc;
    if (curDesc > maxRun) maxRun = curDesc;
  }
  return maxRun;
}

/**
 * Checks whether padding characters are trivial (digits, common punctuation, symbols, whitespace).
 */
function isTrivialPadding(s: string): boolean {
  if (s.length === 0) return true;
  return /^[\d\s!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?`~]+$/.test(s);
}

/**
 * Checks if the key is a multi-word passphrase with high entropy.
 * Requires at least 3 distinct words (case-insensitive, after l33t normalisation),
 * none of which is a single repeated character run.
 */
function isMultiWordPassphrase(key: string): boolean {
  if (key.length < 16) return false;
  const rawWords = key.trim().split(/[\s\-_./\\]+/);
  if (rawWords.length < 3) return false;

  const validWords: string[] = [];
  for (const raw of rawWords) {
    if (raw.length < 3 || !/^\p{L}+$/u.test(raw)) {
      continue;
    }
    if (new Set(raw).size <= 1) {
      continue;
    }
    const normalized = raw
      .toLowerCase()
      .replace(/@/g, 'a')
      .replace(/0/g, 'o')
      .replace(/[$5]/g, 's')
      .replace(/3/g, 'e')
      .replace(/7/g, 't')
      .replace(/[!1|]/g, 'i');

    if (new Set(normalized).size <= 1) {
      continue;
    }
    validWords.push(normalized);
  }

  if (validWords.length < 3) return false;
  const distinctWords = new Set(validWords);
  return distinctWords.size >= 3;
}

/**
 * Checks whether a string consists of a periodic repeated chunk.
 */
function isTrivialPeriodic(str: string): boolean {
  if (str.length < MIN_SECRET_KEY_LENGTH || str.length > 200) return false;
  const period = (str + str).indexOf(str, 1);
  if (period >= str.length) return false;

  const chunk = str.slice(0, period);
  const chunkLower = chunk.toLowerCase();
  if (COMMON_PASSWORDS_SET.has(chunkLower)) return true;

  const chunkClasses =
    (/[a-z]|\p{Ll}/u.test(chunk) ? 1 : 0) +
    (/[A-Z]|\p{Lu}/u.test(chunk) ? 1 : 0) +
    (/[0-9]|\p{Nd}/u.test(chunk) ? 1 : 0) +
    (/[^a-zA-Z0-9\p{L}\p{Nd}]/u.test(chunk) ? 1 : 0);

  if (period <= 8 && (chunkClasses <= 2 || new Set(chunk).size <= 4)) {
    return true;
  }
  if (str.length / period >= 3) {
    return true;
  }
  return false;
}

/**
 * Evaluates the strength of a master secret key candidate.
 *
 * Grades the candidate 0..4:
 * - 0 (Very weak): length < 8, trivial sequence, repetition, walk, or dictionary hit.
 * - 1 (Weak): 8-11 characters of low diversity.
 * - 2 (Fair): >= 12 with moderate diversity, or 10-11 with 3+ character classes.
 * - 3 (Good): >= 14 with good diversity.
 * - 4 (Strong): >= 16 with high diversity or a multi-word passphrase.
 *
 * Keys with score < 2 are marked as weak (isWeak: true).
 */
export function evaluateMasterKeyStrength(key: string): MasterKeyStrength {
  if (!key || typeof key !== 'string' || key.length < MIN_SECRET_KEY_LENGTH) {
    return { score: 0, isWeak: true, label: 'Very weak' };
  }

  const len = key.length;
  let hasLower = false;
  let hasUpper = false;
  let hasDigit = false;
  let hasSymbol = false;
  const uniqueChars = new Set<string>();

  for (let i = 0; i < len; i++) {
    const code = key.charCodeAt(i);
    // Collect unique characters (sample first 200 chars for efficiency on 10k strings)
    if (i < 200 || uniqueChars.size < 20) {
      uniqueChars.add(key[i]);
    }
    if (code >= 97 && code <= 122) {
      hasLower = true;
    } else if (code >= 65 && code <= 90) {
      hasUpper = true;
    } else if (code >= 48 && code <= 57) {
      hasDigit = true;
    } else {
      const ch = key[i];
      if (/\p{Ll}/u.test(ch)) {
        hasLower = true;
      } else if (/\p{Lu}/u.test(ch)) {
        hasUpper = true;
      } else if (/\p{L}/u.test(ch)) {
        hasLower = true;
      } else if (/\p{Nd}/u.test(ch)) {
        hasDigit = true;
      } else {
        hasSymbol = true;
      }
    }
  }

  const uniqueCount = uniqueChars.size;
  const classCount =
    (hasLower ? 1 : 0) + (hasUpper ? 1 : 0) + (hasDigit ? 1 : 0) + (hasSymbol ? 1 : 0);

  // 1. Trivial single-character repetition (e.g. aaaaaaaaaaaa)
  if (uniqueCount === 1) {
    return { score: 0, isWeak: true, label: 'Very weak' };
  }

  // 2. Periodic string repetition on raw and whitespace/delimiter-stripped string
  const stripped = key.replace(/[\s\-_./\\]+/g, '');
  if (isTrivialPeriodic(key) || isTrivialPeriodic(stripped)) {
    return { score: 0, isWeak: true, label: 'Very weak' };
  }

  // 3. Sequential character runs on raw and stripped
  const maxSeq = getMaxSequenceLength(key.toLowerCase());
  const maxSeqStripped = getMaxSequenceLength(stripped.toLowerCase());
  if (
    (maxSeq >= 8 && maxSeq >= len * 0.75) ||
    (maxSeqStripped >= 8 && maxSeqStripped >= stripped.length * 0.75)
  ) {
    return { score: 0, isWeak: true, label: 'Very weak' };
  }

  const candidateStrings = [key];
  if (stripped !== key && stripped.length >= MIN_SECRET_KEY_LENGTH) {
    candidateStrings.push(stripped);
  }

  // 4. Keyboard walks and dictionary hits (on raw and stripped strings up to length 60)
  for (const str of candidateStrings) {
    if (str.length > 60) continue;
    const norms = getNormalizations(str);
    for (const norm of norms) {
      for (const walk of KEYBOARD_WALKS) {
        if (walk.includes(norm) && norm.length >= 6) {
          return { score: 0, isWeak: true, label: 'Very weak' };
        }
      }
    }

    for (const norm of norms) {
      if (COMMON_PASSWORDS_SET.has(norm)) {
        return { score: 0, isWeak: true, label: 'Very weak' };
      }
      for (const word of COMMON_PASSWORDS) {
        if (word.length < 4) continue;
        if (norm.startsWith(word)) {
          const rem = norm.slice(word.length);
          const rawRem = str.slice(word.length);
          const isTrivialRem =
            rem.length <= 4 &&
            (isTrivialPadding(rem) || isTrivialPadding(rawRem) || /^[il1!]+$/i.test(rem));
          if (isTrivialRem && word.length / norm.length >= 0.55) {
            return { score: 0, isWeak: true, label: 'Very weak' };
          }
        }
        if (norm.endsWith(word)) {
          const pre = norm.slice(0, norm.length - word.length);
          const rawPre = str.slice(0, str.length - word.length);
          const isTrivialPre =
            pre.length <= 4 &&
            (isTrivialPadding(pre) || isTrivialPadding(rawPre) || /^[il1!]+$/i.test(pre));
          if (isTrivialPre && word.length / norm.length >= 0.55) {
            return { score: 0, isWeak: true, label: 'Very weak' };
          }
        }
      }
    }
  }

  // 5. Length and diversity baseline scoring
  const isMultiWord = isMultiWordPassphrase(key);
  let baseScore: MasterKeyScore;
  if (isMultiWord) {
    baseScore = 4;
  } else if (len >= 16) {
    if (classCount >= 3 && uniqueCount >= 10) {
      baseScore = 4;
    } else if (classCount >= 3 && uniqueCount >= 8) {
      baseScore = 3;
    } else if (classCount >= 2 && uniqueCount >= 6) {
      baseScore = 2;
    } else {
      baseScore = 1;
    }
  } else if (len >= 14) {
    if (classCount >= 3 && uniqueCount >= 8) {
      baseScore = 3;
    } else if (classCount >= 2 && uniqueCount >= 6) {
      baseScore = 2;
    } else {
      baseScore = 1;
    }
  } else if (len >= 12) {
    if (classCount >= 2 && uniqueCount >= 6) {
      baseScore = 2;
    } else {
      baseScore = 1;
    }
  } else if (len >= 10) {
    if (classCount >= 3 && uniqueCount >= 7) {
      baseScore = 2;
    } else {
      baseScore = 1;
    }
  } else {
    // 8..9 characters
    baseScore = 1;
  }

  // 6. Non-trivial pattern penalties (only for non-multi-word short/medium strings)
  let penalty = 0;
  if (!isMultiWord && len <= 100) {
    if (maxSeq >= 5 && len > maxSeq) {
      penalty += 1;
    }

    // Repeated identical character sequences of length >= 4 (e.g. aaaa, 1111)
    if (/(.)\1{3,}/.test(key)) {
      penalty += 1;
    }

    let hasDict = false;
    const norms = getNormalizations(key);
    for (const norm of norms) {
      for (const word of COMMON_PASSWORDS) {
        if (word.length >= 5 && norm.includes(word)) {
          hasDict = true;
          break;
        }
      }
      if (hasDict) break;
    }
    if (hasDict) {
      penalty += 1;
    }

    let hasWalk = false;
    for (const norm of norms) {
      for (const walk of KEYBOARD_WALKS) {
        for (let i = 0; i <= norm.length - 5; i++) {
          if (walk.includes(norm.slice(i, i + 5))) {
            hasWalk = true;
            break;
          }
        }
        if (hasWalk) break;
      }
      if (hasWalk) break;
    }
    if (hasWalk) {
      penalty += 1;
    }
  }

  penalty = Math.min(penalty, 2);
  let score = (baseScore - penalty) as number;

  // Protect non-weak floor:
  // A pattern penalty must not push a long random-looking key below 2 by itself,
  // and one dictionary word inside a 20-char mixed key is fine.
  const isModerateOrBetter =
    (len >= 10 && classCount >= 3 && uniqueCount >= 7) ||
    (len >= 12 && classCount >= 2 && uniqueCount >= 6);

  if (isModerateOrBetter && score < 2) {
    score = 2;
  }

  score = Math.max(0, Math.min(4, score)) as MasterKeyScore;
  const isWeak = score < 2;

  return {
    score: score as MasterKeyScore,
    isWeak,
    label: SCORE_LABELS[score as MasterKeyScore]
  };
}
