// shortcut: counted in this process. With several PM2 instances each one counts for itself.
const attempts = new Map<string, { count: number; resetAt: number }>();

/** Counts one attempt and says whether it is still allowed. Counting first also stops guesses sent in parallel. */
export function allowAttempt(key: string, max: number, minutes: number): boolean {
  const now = Date.now();
  if (attempts.size > 10000) {
    for (const [k, v] of attempts) if (v.resetAt <= now) attempts.delete(k);
  }
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + minutes * 60_000 });
    return true;
  }
  current.count++;
  return current.count <= max;
}

export function clearAttempts(key: string) {
  attempts.delete(key);
}

export const TOO_MANY = 'Too many attempts. Please try again later.';
