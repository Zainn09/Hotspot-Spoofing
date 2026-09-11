/**
 * Protocol constants.
 *
 * These values are the single source of truth for every string that crosses
 * the signaling WebSocket. Neither the host nor a client may hardcode a
 * message type, session state, or error code outside this module.
 */

/** Schema version. Bumped only on breaking changes. */
export const PROTOCOL_VERSION = 1 as const;

/** Literal discriminator. Rejects anything else sharing the socket. */
export const PROTOCOL_NAME = 'screen-mirror' as const;

/**
 * Every message type in the protocol.
 *
 * `session_accept` is the one addition to the original message list: without
 * it a token would be issued and never proven, which would make expiry and
 * replay checks unenforceable. See docs/decisions.md ADR-007.
 */
export const MESSAGE_TYPES = [
  'register',
  'session_created',
  'session_accept',
  'session_accepted',
  'offer',
  'answer',
  'ice_candidate',
  'start_stream',
  'stop_stream',
  'connection_state',
  'error',
  'ping',
  'pong',
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];

/**
 * Session lifecycle states.
 *
 * Transitions are restricted; see docs/architecture.md for the state machine.
 * An illegal transition is rejected rather than coerced.
 */
export const SESSION_STATES = [
  'WAITING',
  'CONNECTED',
  'PAIRING',
  'READY',
  'STREAMING',
  'DISCONNECTED',
  'STOPPED',
] as const;

export type SessionState = (typeof SESSION_STATES)[number];

/** Terminal states: a session in one of these cannot transition again. */
export const TERMINAL_STATES: readonly SessionState[] = ['DISCONNECTED', 'STOPPED'];

/** Reason a stream stopped. Reported in `stop_stream`. */
export const STOP_REASONS = [
  'user_stopped',
  'permission_denied',
  'projection_ended',
  'error',
] as const;

export type StopReason = (typeof STOP_REASONS)[number];

/** Error codes. `message` carries a user-facing sentence; logs carry detail. */
export const ERROR_CODES = [
  'BAD_MESSAGE',
  'UNKNOWN_TYPE',
  'NOT_REGISTERED',
  'SESSION_NOT_FOUND',
  'SESSION_EXPIRED',
  'TOKEN_INVALID',
  'ILLEGAL_STATE',
  'PAYLOAD_TOO_LARGE',
  'HOST_UNREACHABLE',
  'PERMISSION_DENIED',
  'NO_NETWORK',
  'WEBRTC_FAILED',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** Whether receiving this error should tear the connection down. */
export const FATAL_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'NOT_REGISTERED',
  'SESSION_NOT_FOUND',
  'SESSION_EXPIRED',
  'TOKEN_INVALID',
  'PAYLOAD_TOO_LARGE',
  'HOST_UNREACHABLE',
]);

export function isFatalErrorCode(code: ErrorCode): boolean {
  return FATAL_ERROR_CODES.has(code);
}

/**
 * Transport limits.
 *
 * The frame cap is generous relative to the largest legitimate payload (an
 * SDP blob, typically under 8 KiB). Exceeding it indicates a bug or an abuse
 * attempt, not a busy session.
 */
export const LIMITS = {
  /** Maximum WebSocket frame size in bytes. */
  maxFrameBytes: 512 * 1024,
  /** Maximum SDP string length. */
  maxSdpChars: 64 * 1024,
  /** Maximum identifier length. */
  maxIdChars: 128,
  /** Maximum device name length. */
  maxDeviceNameChars: 128,
} as const;

/** Heartbeat timing. Three missed pongs reaps a connection. */
export const HEARTBEAT = {
  intervalMs: 10_000,
  missedBeforeReap: 3,
} as const;

/**
 * User-facing sentence for each error code.
 *
 * Users get sentences; logs get detail. A stack trace is never placed in a
 * message, and a token is never placed in a message or logged.
 */
export const ERROR_MESSAGES: Readonly<Record<ErrorCode, string>> = {
  BAD_MESSAGE: 'Received an invalid message.',
  UNKNOWN_TYPE: 'Unknown message type.',
  NOT_REGISTERED: 'Connect to the host first.',
  SESSION_NOT_FOUND: 'This session no longer exists.',
  SESSION_EXPIRED: 'This session has expired. Reconnect to the host.',
  TOKEN_INVALID: 'Authentication failed. Reconnect to the host.',
  ILLEGAL_STATE: 'That action is not available right now.',
  PAYLOAD_TOO_LARGE: 'Message too large.',
  HOST_UNREACHABLE:
    'Unable to connect to host. Check that both devices are connected to the same network.',
  PERMISSION_DENIED: 'Screen capture permission was denied.',
  NO_NETWORK: 'Network connection unavailable.',
  WEBRTC_FAILED: 'Unable to establish video connection. Retrying…',
};

export function isMessageType(value: unknown): value is MessageType {
  return typeof value === 'string' && (MESSAGE_TYPES as readonly string[]).includes(value);
}

export function isSessionState(value: unknown): value is SessionState {
  return typeof value === 'string' && (SESSION_STATES as readonly string[]).includes(value);
}
