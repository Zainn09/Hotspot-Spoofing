import { describe, expect, it } from 'vitest';

import {
  generateMessageId,
  generateSessionId,
  generateToken,
  isForbiddenIdentifier,
  secretEquals,
} from '../src/utils/ids.js';

describe('identifier generation', () => {
  it('produces a 32 character hex session id', () => {
    const id = generateSessionId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it('produces a 64 character hex token', () => {
    expect(generateToken()).toMatch(/^[0-9a-f]{64}$/);
  });

  it('produces a prefixed message id', () => {
    expect(generateMessageId()).toMatch(/^m_[0-9a-f]{16}$/);
  });

  it('never repeats across 5000 draws', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 5000; i += 1) ids.add(generateSessionId());
    expect(ids.size).toBe(5000);
  });

  it('never emits a predictable identifier', () => {
    // Guards against a future "optimisation" that makes ids readable.
    for (let i = 0; i < 1000; i += 1) {
      const id = generateSessionId();
      expect(isForbiddenIdentifier(id)).toBe(false);
      expect(id).not.toMatch(/^(session|device|test|admin)\d*$/i);
    }
  });

  it('produces tokens with high entropy in the leading bytes', () => {
    const first = new Set<string>();
    for (let i = 0; i < 500; i += 1) first.add(generateToken().slice(0, 16));
    expect(first.size).toBe(500);
  });
});

describe('secretEquals', () => {
  it('accepts an exact match', () => {
    expect(secretEquals('abcdef1234567890', 'abcdef1234567890')).toBe(true);
  });

  it('rejects a differing value of the same length', () => {
    expect(secretEquals('abcdef1234567890', 'abcdef1234567891')).toBe(false);
  });

  it('rejects a differing length without throwing', () => {
    expect(secretEquals('short', 'muchlongervalue')).toBe(false);
  });

  it('rejects empty strings, since two empty buffers compare equal', () => {
    // timingSafeEqual considers empty buffers equal; an empty token must never
    // be able to match, or a blank credential would authenticate.
    expect(secretEquals('', '')).toBe(false);
    expect(secretEquals('', 'abcdef1234567890')).toBe(false);
    expect(secretEquals('abcdef1234567890', '')).toBe(false);
  });

  it('rejects non-string input rather than throwing', () => {
    expect(secretEquals(undefined as unknown as string, 'abc')).toBe(false);
    expect(secretEquals('abc', null as unknown as string)).toBe(false);
  });

  it('handles multi-byte characters', () => {
    expect(secretEquals('tök€n-value-1', 'tök€n-value-1')).toBe(true);
    expect(secretEquals('tök€n-value-1', 'tök€n-value-2')).toBe(false);
  });
});

describe('isForbiddenIdentifier', () => {
  it.each(['123456', 'device1', 'session1', 'test', 'admin', 'SESSION1', ' Device1 '])(
    'rejects %s',
    (value) => {
      expect(isForbiddenIdentifier(value)).toBe(true);
    },
  );

  it('accepts a real random identifier', () => {
    expect(isForbiddenIdentifier(generateSessionId())).toBe(false);
  });
});
