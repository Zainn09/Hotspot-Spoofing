import { z } from 'zod';

import {
  ERROR_CODES,
  ERROR_MESSAGES,
  LIMITS,
  MESSAGE_TYPES,
  PROTOCOL_NAME,
  PROTOCOL_VERSION,
  SESSION_STATES,
  STOP_REASONS,
  type ErrorCode,
  type MessageType,
  type SessionState,
  type StopReason,
} from './constants.js';

/* ------------------------------------------------------------------ *
 * Result type
 * ------------------------------------------------------------------ */

export interface ParseSuccess<T> {
  readonly ok: true;
  readonly message: T;
}

export interface ParseFailure {
  readonly ok: false;
  readonly code: ErrorCode;
  /** User-facing sentence. Never a stack trace, never a token. */
  readonly message: string;
  /** Field-level detail. For logs, never shown to users. */
  readonly issues: readonly string[];
}

export type ParseResult<T> = ParseSuccess<T> | ParseFailure;

function fail(code: ErrorCode, issues: readonly string[] = []): ParseFailure {
  return { ok: false, code, message: ERROR_MESSAGES[code], issues };
}

/* ------------------------------------------------------------------ *
 * Field schemas
 * ------------------------------------------------------------------ */

/**
 * Device names come from an untrusted client and are rendered in a browser.
 * Control characters are stripped and the result must still be non-empty.
 */
export const deviceNameSchema = z
  .string()
  .min(1)
  .max(LIMITS.maxDeviceNameChars)
  .transform((value) => value.replace(/[\u0000-\u001F\u007F]/g, '').trim())
  .refine((value) => value.length > 0, { message: 'deviceName is empty after sanitising' });

export const deviceIdSchema = z
  .string()
  .min(1)
  .max(LIMITS.maxIdChars)
  .regex(/^[\w\-:.]+$/, 'deviceId may contain only word characters, dash, colon and dot');

export const sdpSchema = z.string().min(1).max(LIMITS.maxSdpChars);

export const videoCodecSchema = z.enum(['H264', 'VP8', 'VP9', 'AV1']);

export const deviceCapabilitiesSchema = z
  .object({
    codecs: z.array(videoCodecSchema).max(8).optional(),
    maxWidth: z.number().int().min(1).max(8192).optional(),
    maxHeight: z.number().int().min(1).max(8192).optional(),
  })
  .strict();

export const rtcIceCandidateInitSchema = z
  .object({
    candidate: z.string().max(2048).nullish(),
    sdpMid: z.string().max(64).nullish(),
    sdpMLineIndex: z.number().int().min(0).nullish(),
    usernameFragment: z.string().max(64).nullish(),
  })
  .strict();

export const streamOptionsSchema = z
  .object({
    width: z.number().int().min(160).max(8192).optional(),
    height: z.number().int().min(160).max(8192).optional(),
    fps: z.number().int().min(1).max(120).optional(),
    bitrateKbps: z.number().int().min(100).max(50_000).optional(),
    codec: videoCodecSchema.optional(),
  })
  .strict();

export const mediaStatsSchema = z
  .object({
    width: z.number().int().min(1).max(8192).optional(),
    height: z.number().int().min(1).max(8192).optional(),
    fps: z.number().min(0).max(240).optional(),
    codec: videoCodecSchema.optional(),
    bitrateKbps: z.number().min(0).max(1_000_000).optional(),
  })
  .strict();

/* ------------------------------------------------------------------ *
 * Per-type message schemas
 * ------------------------------------------------------------------ */

/**
 * Build a schema for one message type.
 *
 * The envelope fields are folded in rather than validated separately, because
 * `.strict()` rejects any key the schema does not declare — a body-only schema
 * would reject every well-formed message for carrying `version`, `protocol`
 * and `type`. Folding them in keeps strictness (genuinely unknown keys are
 * still rejected) while accepting the envelope.
 *
 * `type` is pinned to a literal so a `register`-shaped body cannot arrive
 * labelled as something else.
 */
function messageSchema<T extends MessageType, S extends z.ZodRawShape>(type: T, shape: S) {
  return z
    .object({
      version: z.literal(PROTOCOL_VERSION),
      protocol: z.literal(PROTOCOL_NAME),
      type: z.literal(type),
      sessionId: z.string().min(1).max(LIMITS.maxIdChars).optional(),
      id: z.string().min(1).max(LIMITS.maxIdChars).optional(),
      ...shape,
    })
    .strict();
}

const heartbeatShape = { t: z.number().int().nonnegative().optional() };

const MESSAGE_SCHEMAS: Record<MessageType, z.ZodType<unknown>> = {
  register: messageSchema('register', {
    deviceId: deviceIdSchema,
    deviceName: deviceNameSchema,
    platform: z.literal('android'),
    capabilities: deviceCapabilitiesSchema.optional(),
  }),

  session_created: messageSchema('session_created', {
    token: z.string().min(16).max(256),
    expiresAt: z.number().int().nonnegative(),
    serverTime: z.number().int().nonnegative(),
  }),

  session_accept: messageSchema('session_accept', {
    token: z.string().min(16).max(256),
  }),

  session_accepted: messageSchema('session_accepted', {
    device: z
      .object({
        deviceId: deviceIdSchema,
        deviceName: deviceNameSchema,
        platform: z.literal('android'),
      })
      .strict(),
    state: z.enum(SESSION_STATES),
  }),

  offer: messageSchema('offer', { sdp: sdpSchema }),
  answer: messageSchema('answer', { sdp: sdpSchema }),

  ice_candidate: messageSchema('ice_candidate', {
    /** `null` signals end-of-candidates. */
    candidate: rtcIceCandidateInitSchema.nullable(),
  }),

  start_stream: messageSchema('start_stream', { options: streamOptionsSchema.optional() }),

  stop_stream: messageSchema('stop_stream', { reason: z.enum(STOP_REASONS) }),

  connection_state: messageSchema('connection_state', {
    state: z.enum(SESSION_STATES),
    /** Raw RTCPeerConnection.connectionState. Reported as-is, never smoothed. */
    peerState: z.string().min(1).max(32).optional(),
    /** Raw RTCPeerConnection.iceConnectionState. */
    iceState: z.string().min(1).max(32).optional(),
    /** Present only when measured. Absent means unknown, not zero. */
    media: mediaStatsSchema.optional(),
  }),

  error: messageSchema('error', {
    code: z.enum(ERROR_CODES),
    message: z.string().min(1).max(512),
    fatal: z.boolean(),
  }),

  ping: messageSchema('ping', heartbeatShape),
  pong: messageSchema('pong', heartbeatShape),
};

/* ------------------------------------------------------------------ *
 * Message types
 * ------------------------------------------------------------------ */

export interface Envelope {
  version: typeof PROTOCOL_VERSION;
  protocol: typeof PROTOCOL_NAME;
  type: MessageType;
  sessionId?: string;
  id?: string;
}

export interface RegisterMessage extends Envelope {
  type: 'register';
  deviceId: string;
  deviceName: string;
  platform: 'android';
  capabilities?: z.infer<typeof deviceCapabilitiesSchema>;
}

export interface SessionCreatedMessage extends Envelope {
  type: 'session_created';
  sessionId: string;
  token: string;
  expiresAt: number;
  serverTime: number;
}

export interface SessionAcceptMessage extends Envelope {
  type: 'session_accept';
  token: string;
}

export interface SessionAcceptedMessage extends Envelope {
  type: 'session_accepted';
  device: { deviceId: string; deviceName: string; platform: 'android' };
  state: SessionState;
}

export interface OfferMessage extends Envelope {
  type: 'offer';
  sdp: string;
}

export interface AnswerMessage extends Envelope {
  type: 'answer';
  sdp: string;
}

export interface IceCandidateMessage extends Envelope {
  type: 'ice_candidate';
  candidate: z.infer<typeof rtcIceCandidateInitSchema> | null;
}

export interface StartStreamMessage extends Envelope {
  type: 'start_stream';
  options?: z.infer<typeof streamOptionsSchema>;
}

export interface StopStreamMessage extends Envelope {
  type: 'stop_stream';
  reason: StopReason;
}

export interface ConnectionStateMessage extends Envelope {
  type: 'connection_state';
  state: SessionState;
  peerState?: string;
  iceState?: string;
  media?: z.infer<typeof mediaStatsSchema>;
}

export interface ErrorMessage extends Envelope {
  type: 'error';
  code: ErrorCode;
  message: string;
  fatal: boolean;
}

export interface HeartbeatMessage extends Envelope {
  type: 'ping' | 'pong';
  t?: number;
}

export type SignalingMessage =
  | RegisterMessage
  | SessionCreatedMessage
  | SessionAcceptMessage
  | SessionAcceptedMessage
  | OfferMessage
  | AnswerMessage
  | IceCandidateMessage
  | StartStreamMessage
  | StopStreamMessage
  | ConnectionStateMessage
  | ErrorMessage
  | HeartbeatMessage;

/* ------------------------------------------------------------------ *
 * Parsing
 * ------------------------------------------------------------------ */

/** Message types that are legal before a device has registered. */
const PRE_REGISTRATION_TYPES: ReadonlySet<MessageType> = new Set<MessageType>([
  'register',
  'ping',
  'pong',
]);

/**
 * Message types that must carry a sessionId.
 *
 * `connection_state` is deliberately absent: the host sends it with no
 * sessionId to mean "there is no active session", and inventing a placeholder
 * id would put a fake identifier on the wire.
 */
const SESSION_SCOPED_TYPES: ReadonlySet<MessageType> = new Set<MessageType>([
  'session_accept',
  'session_accepted',
  'offer',
  'answer',
  'ice_candidate',
  'start_stream',
  'stop_stream',
]);

export function requiresRegistration(type: MessageType): boolean {
  return !PRE_REGISTRATION_TYPES.has(type);
}

export function requiresSessionId(type: MessageType): boolean {
  return SESSION_SCOPED_TYPES.has(type);
}

/**
 * Parse and validate one inbound frame.
 *
 * Implements the ordered validation pipeline from docs/protocol.md §5. Every
 * failure mode returns a structured result; the server must survive all of
 * them without crashing, leaking a socket, or orphaning a session.
 */
export function parseSignalingMessage(raw: string | Uint8Array): ParseResult<SignalingMessage> {
  // 1. Frame size.
  const text = typeof raw === 'string' ? raw : new TextDecoder().decode(raw);
  if (Buffer.byteLength(text, 'utf8') > LIMITS.maxFrameBytes) {
    return fail('PAYLOAD_TOO_LARGE', [`frame exceeds ${LIMITS.maxFrameBytes} bytes`]);
  }

  // 2. Parses as JSON.
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail('BAD_MESSAGE', ['payload is not valid JSON']);
  }

  // 3. Is an object, not an array or scalar.
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('BAD_MESSAGE', ['payload must be a JSON object']);
  }

  const record = value as Record<string, unknown>;

  // 4. Version, checked before anything else so a mismatch is cheap to reject.
  if (record['version'] !== PROTOCOL_VERSION) {
    return fail('BAD_MESSAGE', [
      `version must be ${PROTOCOL_VERSION}, got ${JSON.stringify(record['version'])}`,
    ]);
  }

  // 5. Protocol discriminator.
  if (record['protocol'] !== PROTOCOL_NAME) {
    return fail('BAD_MESSAGE', [
      `protocol must be "${PROTOCOL_NAME}", got ${JSON.stringify(record['protocol'])}`,
    ]);
  }

  // 6. Known type. Distinguished from BAD_MESSAGE so a stale client is
  //    diagnosable in one line rather than looking like corruption.
  const type = record['type'];
  if (typeof type !== 'string' || !(MESSAGE_TYPES as readonly string[]).includes(type)) {
    return fail('UNKNOWN_TYPE', [`unrecognised type ${JSON.stringify(type)}`]);
  }
  const messageType = type as MessageType;

  // 7. Body matches that type's schema.
  const parsedBody = MESSAGE_SCHEMAS[messageType].safeParse(record);
  if (!parsedBody.success) {
    const issues = parsedBody.error.issues.map(
      (issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`,
    );
    return fail('BAD_MESSAGE', issues);
  }

  const body = parsedBody.data as Record<string, unknown>;

  // Envelope-level cross-field rules.
  const sessionId = record['sessionId'];
  if (requiresSessionId(messageType)) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) {
      return fail('BAD_MESSAGE', [`"${messageType}" requires a non-empty sessionId`]);
    }
    if (sessionId.length > LIMITS.maxIdChars) {
      return fail('BAD_MESSAGE', ['sessionId exceeds maximum length']);
    }
  }

  const id = record['id'];
  if (id !== undefined && (typeof id !== 'string' || id.length === 0 || id.length > LIMITS.maxIdChars)) {
    return fail('BAD_MESSAGE', ['id must be a non-empty string within the length limit']);
  }

  const envelope: Record<string, unknown> = {
    version: PROTOCOL_VERSION,
    protocol: PROTOCOL_NAME,
    type: messageType,
  };
  if (typeof sessionId === 'string') envelope['sessionId'] = sessionId;
  if (typeof id === 'string') envelope['id'] = id;

  return { ok: true, message: { ...envelope, ...body } as unknown as SignalingMessage };
}

/* ------------------------------------------------------------------ *
 * Construction
 * ------------------------------------------------------------------ */

/**
 * Build an outbound message with the envelope stamped on.
 *
 * Outbound messages go through the same schemas as inbound ones, so a
 * programming error on the host is caught here rather than by the client.
 */
export function buildMessage<T extends SignalingMessage>(
  message: Omit<T, 'version' | 'protocol'> & { version?: never; protocol?: never },
): T {
  const stamped = {
    version: PROTOCOL_VERSION,
    protocol: PROTOCOL_NAME,
    ...message,
  } as Record<string, unknown>;

  const type = stamped['type'] as MessageType;
  const result = MESSAGE_SCHEMAS[type].safeParse(stamped);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new TypeError(`cannot build "${type}" message: ${issues}`);
  }

  return stamped as unknown as T;
}

/** Serialise a message for the wire. */
export function encodeMessage(message: SignalingMessage): string {
  return JSON.stringify(message);
}
