import { generateSessionId, generateToken } from '../utils/ids.js';
import { Logger, logger as defaultLogger } from '../utils/logger.js';
import { Session, type SessionEndReason, type SessionSnapshot } from './Session.js';

/**
 * Session store.
 *
 * Holds N concurrent sessions even though the MVP dashboard displays one. The
 * multi-device UI (roadmap stage 3) is a view change, not a data-model change,
 * because the store was never single-shaped.
 *
 * The clock and the generators are injectable so expiry can be tested without
 * waiting, and so a test can assert on determinism where it matters.
 */

export interface SessionManagerOptions {
  /** Session lifetime in milliseconds. Default 30 minutes. */
  ttlMs?: number;
  now?: () => number;
  generateSessionId?: () => string;
  generateToken?: () => string;
  logger?: Logger;
}

export interface DeviceRegistration {
  deviceId: string;
  deviceName: string;
}

/**
 * Returned once, at creation.
 *
 * The token is not retrievable afterwards — {@link Session} exposes only
 * `verifyToken`. If it is lost, the device must re-register.
 */
export interface CreatedSession {
  session: Session;
  token: string;
  expiresAt: number;
  /** Set when this registration replaced an existing session for the device. */
  supersededSessionId?: string;
}

export const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;

export class SessionManager {
  readonly #sessions = new Map<string, Session>();
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #generateSessionId: () => string;
  readonly #generateToken: () => string;
  readonly #log: Logger;

  constructor(options: SessionManagerOptions = {}) {
    this.#ttlMs = options.ttlMs ?? DEFAULT_SESSION_TTL_MS;
    this.#now = options.now ?? (() => Date.now());
    this.#generateSessionId = options.generateSessionId ?? generateSessionId;
    this.#generateToken = options.generateToken ?? generateToken;
    this.#log = options.logger ?? defaultLogger;
  }

  get size(): number {
    return this.#sessions.size;
  }

  /**
   * Create a session for a device.
   *
   * A second registration from the same `deviceId` supersedes the earlier
   * session rather than creating a duplicate, so a reconnecting phone does not
   * leave a phantom session behind.
   */
  create(device: DeviceRegistration): CreatedSession {
    const now = this.#now();
    const token = this.#generateToken();
    const expiresAt = now + this.#ttlMs;

    const session = new Session({
      sessionId: this.#generateSessionId(),
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      token,
      createdAt: now,
      expiresAt,
    });

    // The token is a credential: register it for scrubbing before anything can
    // log it, not after.
    this.#log.registerSecret(token);

    let supersededSessionId: string | undefined;
    const existing = this.findByDeviceId(device.deviceId);
    if (existing && !existing.isTerminal) {
      existing.terminate('superseded', now);
      supersededSessionId = existing.sessionId;
      this.#log.info('Superseded existing session', {
        deviceId: device.deviceId,
        previousSessionId: existing.sessionId,
      });
    }

    this.#sessions.set(session.sessionId, session);
    this.#log.info('Session created', {
      sessionId: session.sessionId,
      deviceId: device.deviceId,
      deviceName: device.deviceName,
    });

    return {
      session,
      token,
      expiresAt,
      ...(supersededSessionId ? { supersededSessionId } : {}),
    };
  }

  /** Look up a session by id. Returns terminal sessions too; callers decide. */
  get(sessionId: string | undefined): Session | undefined {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined;
    return this.#sessions.get(sessionId);
  }

  /**
   * Look up the live session for a device.
   *
   * Used for supersession and for the single-device MVP view. Ignores sessions
   * that have already ended.
   */
  findByDeviceId(deviceId: string): Session | undefined {
    for (const session of this.#sessions.values()) {
      if (session.deviceId === deviceId && !session.isTerminal) return session;
    }
    return undefined;
  }

  /** Every session, terminal included. */
  list(): Session[] {
    return [...this.#sessions.values()];
  }

  /** Live sessions only — what the dashboard should show. */
  listActive(now = this.#now()): Session[] {
    return this.list().filter((session) => !session.isTerminal && !session.isExpired(now));
  }

  /**
   * The single session the MVP UI displays.
   *
   * Returns the most recently created live session. The store stays
   * multi-capable; only the view is single.
   */
  primary(now = this.#now()): Session | undefined {
    return this.listActive(now).sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  /** End one session. */
  terminate(sessionId: string, reason: SessionEndReason): boolean {
    const session = this.#sessions.get(sessionId);
    if (!session) return false;
    session.terminate(reason, this.#now());
    return true;
  }

  /** End every session. Used on shutdown so no client is left half-connected. */
  terminateAll(reason: SessionEndReason): number {
    const now = this.#now();
    let count = 0;
    for (const session of this.#sessions.values()) {
      if (!session.isTerminal) {
        session.terminate(reason, now);
        count += 1;
      }
    }
    return count;
  }

  /**
   * Expire sessions past their TTL and drop terminal ones from the store.
   *
   * Returns what was removed, so the caller can log or notify.
   */
  reap(now = this.#now()): Session[] {
    const removed: Session[] = [];

    for (const [id, session] of this.#sessions) {
      if (session.isExpired(now) && !session.isTerminal) {
        session.terminate('expired', now);
        this.#log.info('Session expired', { sessionId: session.sessionId });
      }
      // Terminal sessions are dropped so a hard-killed client cannot leave a
      // phantom entry that inflates the session count forever.
      if (session.isTerminal) {
        this.#sessions.delete(id);
        removed.push(session);
      }
    }

    return removed;
  }

  /** Serialisable view of all live sessions. Contains no credentials. */
  snapshots(now = this.#now()): SessionSnapshot[] {
    return this.listActive(now).map((session) => session.snapshot());
  }
}
