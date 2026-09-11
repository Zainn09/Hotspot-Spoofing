import type { SessionState } from '@screen-mirror/protocol';

import { secretEquals } from '../utils/ids.js';

/**
 * Session lifecycle.
 *
 * Transitions are restricted and illegal ones are rejected rather than coerced:
 * a `start_stream` arriving in `WAITING` is an error, not a state change.
 * Coercing would hide client bugs and make the dashboard lie about what the
 * device is actually doing.
 */
const LEGAL_TRANSITIONS: Readonly<Record<SessionState, readonly SessionState[]>> = {
  WAITING: ['CONNECTED', 'DISCONNECTED'],
  CONNECTED: ['PAIRING', 'DISCONNECTED'],
  PAIRING: ['READY', 'DISCONNECTED'],
  READY: ['STREAMING', 'DISCONNECTED'],
  STREAMING: ['STOPPED', 'DISCONNECTED'],
  // A stopped session may renegotiate without a full reconnect, so the user can
  // stop and start again without re-entering the host address.
  STOPPED: ['PAIRING', 'DISCONNECTED'],
  DISCONNECTED: [],
};

export interface SessionInit {
  sessionId: string;
  deviceId: string;
  deviceName: string;
  token: string;
  createdAt: number;
  expiresAt: number;
}

export interface SessionSnapshot {
  sessionId: string;
  deviceId: string;
  deviceName: string;
  createdAt: number;
  expiresAt: number;
  state: SessionState;
  /** True once the device has proven it holds the token. */
  authenticated: boolean;
}

/** Why a session ended. Surfaced in logs; never shown as a raw error. */
export type SessionEndReason =
  | 'client_disconnected'
  | 'superseded'
  | 'expired'
  | 'stopped'
  | 'fatal_error'
  | 'server_shutdown';

export class Session {
  readonly sessionId: string;
  readonly deviceId: string;
  /** Sanitised on ingest by the protocol schema; display only, never trusted. */
  readonly deviceName: string;

  readonly #token: string;
  readonly #createdAt: number;
  readonly #expiresAt: number;
  #state: SessionState = 'WAITING';
  #authenticated = false;
  #endReason: SessionEndReason | undefined;
  #lastSeenAt: number;

  constructor(init: SessionInit) {
    this.sessionId = init.sessionId;
    this.deviceId = init.deviceId;
    this.deviceName = init.deviceName;
    this.#token = init.token;
    this.#createdAt = init.createdAt;
    this.#expiresAt = init.expiresAt;
    this.#lastSeenAt = init.createdAt;
  }

  get state(): SessionState {
    return this.#state;
  }

  get createdAt(): number {
    return this.#createdAt;
  }

  get expiresAt(): number {
    return this.#expiresAt;
  }

  get authenticated(): boolean {
    return this.#authenticated;
  }

  get endReason(): SessionEndReason | undefined {
    return this.#endReason;
  }

  get lastSeenAt(): number {
    return this.#lastSeenAt;
  }

  /** True when the session can no longer transition. */
  get isTerminal(): boolean {
    return this.#state === 'DISCONNECTED';
  }

  isExpired(now: number): boolean {
    return now >= this.#expiresAt;
  }

  /**
   * Verify a presented token in constant time.
   *
   * An expired session fails here too: proving you once held a token does not
   * entitle you to keep using it.
   */
  verifyToken(token: unknown, now: number): boolean {
    if (typeof token !== 'string') return false;
    if (this.isTerminal || this.isExpired(now)) return false;
    return secretEquals(token, this.#token);
  }

  /** Mark the token as proven. Called once, after a successful `session_accept`. */
  markAuthenticated(): void {
    this.#authenticated = true;
  }

  canTransitionTo(next: SessionState): boolean {
    return LEGAL_TRANSITIONS[this.#state].includes(next);
  }

  /**
   * Move to the next state.
   *
   * @returns true on success, false when the transition is illegal. The session
   *   is left untouched on failure.
   */
  transition(next: SessionState, now: number): boolean {
    if (this.isExpired(now) && next !== 'DISCONNECTED') return false;
    if (!this.canTransitionTo(next)) return false;

    this.#state = next;
    if (next === 'DISCONNECTED' || next === 'STOPPED') {
      this.#endReason ??= next === 'DISCONNECTED' ? 'client_disconnected' : 'stopped';
    }
    return true;
  }

  /** Force the terminal state. Used for disconnect, expiry and supersession. */
  terminate(reason: SessionEndReason, now: number): void {
    this.#endReason = reason;
    this.#state = 'DISCONNECTED';
    this.#lastSeenAt = now;
  }

  /** Record activity, for stale-session diagnostics. */
  touch(now: number): void {
    this.#lastSeenAt = now;
  }

  /**
   * A serialisable view.
   *
   * The token is deliberately absent: this is what gets logged and sent to the
   * browser, and neither should ever see a credential.
   */
  snapshot(): SessionSnapshot {
    return {
      sessionId: this.sessionId,
      deviceId: this.deviceId,
      deviceName: this.deviceName,
      createdAt: this.#createdAt,
      expiresAt: this.#expiresAt,
      state: this.#state,
      authenticated: this.#authenticated,
    };
  }
}
