import { describe, expect, it } from 'vitest';

import { Session } from '../src/sessions/Session.js';
import { SessionManager } from '../src/sessions/SessionManager.js';
import { Logger } from '../src/utils/logger.js';

const T0 = 1_700_000_000_000;
const TTL = 60_000;
const TOKEN = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';

/** A clock the test controls, so expiry never has to be waited for. */
function fakeClock(start = T0) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (ms: number) => {
      current = ms;
    },
  };
}

function quietLogger() {
  const lines: string[] = [];
  return { logger: new Logger({ level: 'debug', write: (l) => lines.push(l) }), lines };
}

function makeManager(overrides: ConstructorParameters<typeof SessionManager>[0] = {}) {
  const clock = fakeClock();
  const { logger, lines } = quietLogger();
  const manager = new SessionManager({ ttlMs: TTL, now: clock.now, logger, ...overrides });
  return { manager, clock, lines, logger };
}

const DEVICE = { deviceId: 'dev-abc-123', deviceName: 'Pixel 8' };

describe('SessionManager.create', () => {
  it('assigns an id, token, timestamps and the WAITING state', () => {
    const { manager, clock } = makeManager();
    const created = manager.create(DEVICE);

    expect(created.session.sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);
    expect(created.session.createdAt).toBe(T0);
    expect(created.expiresAt).toBe(T0 + TTL);
    expect(created.session.state).toBe('WAITING');
    expect(created.session.authenticated).toBe(false);
    expect(clock.now()).toBe(T0);
  });

  it('issues a distinct token per session', () => {
    const { manager } = makeManager();
    const a = manager.create({ deviceId: 'dev-a', deviceName: 'A' });
    const b = manager.create({ deviceId: 'dev-b', deviceName: 'B' });
    expect(a.token).not.toBe(b.token);
    expect(a.session.sessionId).not.toBe(b.session.sessionId);
  });

  it('holds multiple sessions concurrently', () => {
    const { manager } = makeManager();
    manager.create({ deviceId: 'dev-1', deviceName: 'One' });
    manager.create({ deviceId: 'dev-2', deviceName: 'Two' });
    manager.create({ deviceId: 'dev-3', deviceName: 'Three' });
    expect(manager.size).toBe(3);
    expect(manager.listActive()).toHaveLength(3);
  });

  it('supersedes an existing session for the same device instead of duplicating', () => {
    const { manager } = makeManager();
    const first = manager.create(DEVICE);
    const second = manager.create(DEVICE);

    expect(manager.size).toBe(2);
    expect(second.supersededSessionId).toBe(first.session.sessionId);
    expect(first.session.state).toBe('DISCONNECTED');
    expect(first.session.endReason).toBe('superseded');
    // Only the new session is live for that device.
    expect(manager.listActive()).toHaveLength(1);
    expect(manager.findByDeviceId(DEVICE.deviceId)?.sessionId).toBe(second.session.sessionId);
  });
});

describe('token validation', () => {
  it('accepts only the exact token', () => {
    const { manager, clock } = makeManager({ generateToken: () => TOKEN });
    const { session } = manager.create(DEVICE);

    expect(session.verifyToken(TOKEN, clock.now())).toBe(true);
    expect(session.verifyToken(TOKEN.replace(/^d/, 'f'), clock.now())).toBe(false);
  });

  it('rejects a token of the wrong length without throwing', () => {
    const { manager, clock } = makeManager({ generateToken: () => TOKEN });
    const { session } = manager.create(DEVICE);
    expect(session.verifyToken('short', clock.now())).toBe(false);
    expect(session.verifyToken(TOKEN + 'ff', clock.now())).toBe(false);
  });

  it('rejects non-string input', () => {
    const { manager, clock } = makeManager({ generateToken: () => TOKEN });
    const { session } = manager.create(DEVICE);
    expect(session.verifyToken(undefined, clock.now())).toBe(false);
    expect(session.verifyToken(null, clock.now())).toBe(false);
    expect(session.verifyToken(12345, clock.now())).toBe(false);
  });

  it('rejects the correct token once the session has expired', () => {
    const { manager, clock } = makeManager({ generateToken: () => TOKEN });
    const { session } = manager.create(DEVICE);

    expect(session.verifyToken(TOKEN, clock.now())).toBe(true);
    clock.advance(TTL + 1);
    expect(session.verifyToken(TOKEN, clock.now())).toBe(false);
  });

  it('rejects the correct token after termination', () => {
    const { manager, clock } = makeManager({ generateToken: () => TOKEN });
    const { session } = manager.create(DEVICE);
    session.terminate('stopped', clock.now());
    expect(session.verifyToken(TOKEN, clock.now())).toBe(false);
  });

  it('never exposes the token in a snapshot', () => {
    const { manager } = makeManager({ generateToken: () => TOKEN });
    const { session } = manager.create(DEVICE);
    const serialised = JSON.stringify(session.snapshot());
    expect(serialised).not.toContain(TOKEN);
    expect(serialised).not.toContain('token');
  });
});

describe('session expiry', () => {
  it('is live just before the TTL and expired at it', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);

    clock.advance(TTL - 1);
    expect(session.isExpired(clock.now())).toBe(false);
    clock.advance(1);
    expect(session.isExpired(clock.now())).toBe(true);
  });

  it('stops an expired session appearing as active', () => {
    const { manager, clock } = makeManager();
    manager.create(DEVICE);
    expect(manager.listActive(clock.now())).toHaveLength(1);
    clock.advance(TTL + 1);
    expect(manager.listActive(clock.now())).toHaveLength(0);
  });

  it('refuses a state transition once expired', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    clock.advance(TTL + 1);
    expect(session.transition('CONNECTED', clock.now())).toBe(false);
    expect(session.state).toBe('WAITING');
  });

  it('reaps expired sessions out of the store', () => {
    const { manager, clock } = makeManager();
    manager.create({ deviceId: 'dev-1', deviceName: 'One' });
    manager.create({ deviceId: 'dev-2', deviceName: 'Two' });
    expect(manager.size).toBe(2);

    clock.advance(TTL + 1);
    const reaped = manager.reap(clock.now());

    expect(reaped).toHaveLength(2);
    expect(reaped.every((s) => s.endReason === 'expired')).toBe(true);
    expect(manager.size).toBe(0);
  });
});

describe('state machine', () => {
  it('walks the documented happy path', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);

    for (const next of ['CONNECTED', 'PAIRING', 'READY', 'STREAMING', 'STOPPED'] as const) {
      expect(session.transition(next, clock.now()), `→ ${next}`).toBe(true);
      expect(session.state).toBe(next);
    }
  });

  it('rejects skipping a state', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    expect(session.transition('STREAMING', clock.now())).toBe(false);
    expect(session.state).toBe('WAITING');
  });

  it('rejects moving backwards', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    session.transition('CONNECTED', clock.now());
    session.transition('PAIRING', clock.now());
    expect(session.transition('CONNECTED', clock.now())).toBe(false);
    expect(session.state).toBe('PAIRING');
  });

  it('allows DISCONNECTED from any non-terminal state', () => {
    const { manager, clock } = makeManager();
    for (const path of [
      [],
      ['CONNECTED'],
      ['CONNECTED', 'PAIRING'],
      ['CONNECTED', 'PAIRING', 'READY'],
      ['CONNECTED', 'PAIRING', 'READY', 'STREAMING'],
    ] as const) {
      const { session } = manager.create({ deviceId: `dev-${path.length}`, deviceName: 'D' });
      for (const step of path) session.transition(step, clock.now());
      expect(session.transition('DISCONNECTED', clock.now()), `from ${session.state}`).toBe(true);
    }
  });

  it('treats DISCONNECTED as terminal', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    session.terminate('client_disconnected', clock.now());
    expect(session.isTerminal).toBe(true);
    expect(session.transition('CONNECTED', clock.now())).toBe(false);
    expect(session.state).toBe('DISCONNECTED');
  });

  it('allows a stopped session to renegotiate without a full reconnect', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    session.transition('CONNECTED', clock.now());
    session.transition('PAIRING', clock.now());
    session.transition('READY', clock.now());
    session.transition('STREAMING', clock.now());
    session.transition('STOPPED', clock.now());

    expect(session.transition('PAIRING', clock.now())).toBe(true);
    expect(session.state).toBe('PAIRING');
  });
});

describe('disconnect cleanup', () => {
  it('terminates one session on request', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    expect(manager.terminate(session.sessionId, 'client_disconnected')).toBe(true);
    expect(session.state).toBe('DISCONNECTED');
    expect(session.endReason).toBe('client_disconnected');
  });

  it('reports false for an unknown session id', () => {
    const { manager } = makeManager();
    expect(manager.terminate('does-not-exist', 'client_disconnected')).toBe(false);
  });

  it('drops terminated sessions on the next reap', () => {
    const { manager, clock } = makeManager();
    const { session } = manager.create(DEVICE);
    manager.terminate(session.sessionId, 'client_disconnected');
    manager.reap(clock.now());
    expect(manager.size).toBe(0);
    expect(manager.get(session.sessionId)).toBeUndefined();
  });

  it('terminates every session on shutdown', () => {
    const { manager } = makeManager();
    manager.create({ deviceId: 'dev-1', deviceName: 'One' });
    manager.create({ deviceId: 'dev-2', deviceName: 'Two' });
    expect(manager.terminateAll('server_shutdown')).toBe(2);
    expect(manager.listActive()).toHaveLength(0);
    // Idempotent: a second call has nothing left to end.
    expect(manager.terminateAll('server_shutdown')).toBe(0);
  });
});

describe('lookup', () => {
  it('returns undefined for empty or non-string ids', () => {
    const { manager } = makeManager();
    manager.create(DEVICE);
    expect(manager.get('')).toBeUndefined();
    expect(manager.get(undefined)).toBeUndefined();
  });

  it('picks the most recently created live session as primary', () => {
    const { manager, clock } = makeManager();
    manager.create({ deviceId: 'dev-1', deviceName: 'One' });
    clock.advance(10);
    const second = manager.create({ deviceId: 'dev-2', deviceName: 'Two' });
    expect(manager.primary(clock.now())?.sessionId).toBe(second.session.sessionId);
  });

  it('returns undefined when nothing is live', () => {
    const { manager, clock } = makeManager();
    expect(manager.primary(clock.now())).toBeUndefined();
  });
});

describe('logging', () => {
  it('logs session creation without the token', () => {
    const { manager, lines } = makeManager({ generateToken: () => TOKEN });
    manager.create(DEVICE);

    const joined = lines.join('\n');
    expect(joined).toContain('Session created');
    expect(joined).toContain('dev-abc-123');
    expect(joined).not.toContain(TOKEN);
  });

  it('scrubs the token even if a later log line tries to include it', () => {
    const { manager, lines, logger } = makeManager({ generateToken: () => TOKEN });
    manager.create(DEVICE);
    logger.info('Debug dump', { token: TOKEN });
    expect(lines.join('\n')).not.toContain(TOKEN);
  });

  it('logs expiry with the session id only', () => {
    const { manager, clock, lines } = makeManager();
    const { session } = manager.create(DEVICE);
    clock.advance(TTL + 1);
    manager.reap(clock.now());

    const expiryLine = lines.find((l) => l.includes('Session expired'));
    expect(expiryLine).toContain(session.sessionId);
  });
});
