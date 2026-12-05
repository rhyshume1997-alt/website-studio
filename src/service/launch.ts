// One-time launch codes for the desktop app window (D-029).
//
// Studio's session key must never appear on a browser's command line, because other programs
// (and, on a shared Linux or macOS machine, other users) can read command lines with `ps`. Instead
// the service makes a single-use launch code when it starts. The browser is opened at
// /#launch=<code>, and the page swaps the code for the session key once, through POST /api/launch.
// A code works once, only within its time limit, and is compared in constant time.
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';

export type RedeemResult = 'ok' | 'wrong' | 'used' | 'expired';

export const LAUNCH_CODE_TTL_MS = 60_000;
export const LAUNCH_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export class LaunchCodes {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private hash: Buffer | null = null;
  private expiresAt = 0;
  private used = false;

  constructor(ttlMs = LAUNCH_CODE_TTL_MS, now: () => number = Date.now) {
    this.ttlMs = ttlMs;
    this.now = now;
  }

  /** Makes a new code (32 random bytes, base64url). Any earlier code stops working. */
  issue(): string {
    const code = randomBytes(32).toString('base64url');
    this.hash = digest(code);
    this.expiresAt = this.now() + this.ttlMs;
    this.used = false;
    return code;
  }

  /**
   * Checks a code. Only the stored hash is kept, and both sides are hashed to the same length
   * before a constant-time comparison, so neither the content nor the length of the real code
   * leaks through timing.
   */
  redeem(code: unknown): RedeemResult {
    if (typeof code !== 'string' || !LAUNCH_CODE_PATTERN.test(code) || !this.hash) return 'wrong';
    if (!timingSafeEqual(digest(code), this.hash)) return 'wrong';
    if (this.used) return 'used';
    if (this.now() > this.expiresAt) return 'expired';
    this.used = true;
    return 'ok';
  }
}
