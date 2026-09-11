import { randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Identifier and token generation.
 *
 * Everything here uses `crypto.randomBytes`. There are no counters, no
 * timestamps, no `session1`/`device1`/`123456` anywhere in this project — a
 * guessable session id on a LAN is an open door, because the network itself is
 * already trusted by anyone on it.
 */

/** Session identifier: 16 bytes, 32 hex characters. */
export function generateSessionId(): string {
  return randomBytes(16).toString('hex');
}

/** Session token: 32 bytes, 64 hex characters. Never logged, never echoed. */
export function generateToken(): string {
  return randomBytes(32).toString('hex');
}

/** Short-lived correlation id for a single message. */
export function generateMessageId(): string {
  return `m_${randomBytes(8).toString('hex')}`;
}

/**
 * Compare two secret strings without leaking their content through timing.
 *
 * Returns false for differing lengths without throwing, so a caller cannot
 * distinguish "wrong length" from "wrong value" by measuring.
 *
 * Empty input always fails. `timingSafeEqual` considers two empty buffers
 * equal, which would let an empty token match an empty token — a meaningless
 * comparison that must never succeed.
 */
export function secretEquals(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length === 0 || b.length === 0) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Reject the predictable values that must never appear as an identifier.
 *
 * Used by tests to assert the generator is actually random rather than
 * accidentally seeded, and by the server to refuse a client that supplies one.
 */
const FORBIDDEN_IDENTIFIERS: ReadonlySet<string> = new Set([
  '123456',
  'device1',
  'device',
  'session1',
  'session',
  'test',
  'admin',
  'localhost',
  '0',
  '1',
]);

export function isForbiddenIdentifier(value: string): boolean {
  return FORBIDDEN_IDENTIFIERS.has(value.trim().toLowerCase());
}
