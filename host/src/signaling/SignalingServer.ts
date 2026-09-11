import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';

import {
  ERROR_MESSAGES,
  HEARTBEAT,
  LIMITS,
  buildMessage,
  isFatalErrorCode,
  parseSignalingMessage,
  requiresRegistration,
  requiresSessionId,
  type ConnectionStateMessage,
  type ErrorCode,
  type ErrorMessage,
  type HeartbeatMessage,
  type SessionAcceptedMessage,
  type SessionCreatedMessage,
  type SignalingMessage,
  type StartStreamMessage,
  type StopStreamMessage,
} from '@screen-mirror/protocol';
import { WebSocketServer, type WebSocket } from 'ws';

import type { SessionManager } from '../sessions/SessionManager.js';
import type { Logger } from '../utils/logger.js';

/**
 * WebSocket signaling server.
 *
 * Relays SDP and ICE between one Android device and the browser viewers. It
 * never touches media: video flows peer-to-peer (docs/architecture.md §1).
 */

export type ClientRole = 'device' | 'viewer';

export interface ClientConnection {
  readonly id: string;
  readonly role: ClientRole;
  readonly ws: WebSocket;
  readonly connectedAt: number;
  sessionId?: string;
  deviceId?: string;
  /** Set once the client has answered a ping. */
  alive: boolean;
  missedPongs: number;
}

export interface SignalingServerOptions {
  httpServer: HttpServer;
  sessions: SessionManager;
  logger: Logger;
  /** WebSocket path. Default `/ws`. */
  path?: string;
  /** Maximum frame size in bytes. Default from the protocol. */
  maxPayloadBytes?: number;
  /** Heartbeat interval in milliseconds. Default from the protocol. */
  heartbeatMs?: number;
  now?: () => number;
}

const VIEWER_PATH = '/ws';

/**
 * WebSocket close codes for fatal protocol errors.
 *
 * 1009 is the standard "message too big". The 4000-4099 range is reserved for
 * application use, so these do not collide with any protocol-defined code.
 */
const CLOSE_CODES: Partial<Record<ErrorCode, number>> = {
  TOKEN_INVALID: 4001,
  SESSION_EXPIRED: 4002,
  SESSION_NOT_FOUND: 4003,
  NOT_REGISTERED: 4004,
  PAYLOAD_TOO_LARGE: 1009,
};

export class SignalingServer {
  readonly #wss: WebSocketServer;
  readonly #sessions: SessionManager;
  readonly #log: Logger;
  readonly #path: string;
  readonly #heartbeatMs: number;
  readonly #now: () => number;

  readonly #clients = new Map<string, ClientConnection>();
  #heartbeatTimer: NodeJS.Timeout | undefined;
  #reapTimer: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(options: SignalingServerOptions) {
    this.#sessions = options.sessions;
    this.#log = options.logger;
    this.#path = options.path ?? VIEWER_PATH;
    this.#heartbeatMs = options.heartbeatMs ?? HEARTBEAT.intervalMs;
    this.#now = options.now ?? (() => Date.now());

    this.#wss = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayloadBytes ?? LIMITS.maxFrameBytes,
    });

    options.httpServer.on('upgrade', (request, socket, head) => {
      this.#handleUpgrade(request, socket, head);
    });
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  get deviceCount(): number {
    return [...this.#clients.values()].filter((c) => c.role === 'device').length;
  }

  get viewerCount(): number {
    return [...this.#clients.values()].filter((c) => c.role === 'viewer').length;
  }

  /** Start heartbeat and session reaping. */
  start(): void {
    this.#heartbeatTimer = setInterval(() => this.#beat(), this.#heartbeatMs);
    // Unref so a pending timer never holds the process open on shutdown.
    this.#heartbeatTimer.unref?.();

    this.#reapTimer = setInterval(() => {
      this.#sessions.reap(this.#now());
    }, this.#heartbeatMs);
    this.#reapTimer.unref?.();

    this.#log.info('Signaling server started', { path: this.#path });
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;

    if (this.#heartbeatTimer) clearInterval(this.#heartbeatTimer);
    if (this.#reapTimer) clearInterval(this.#reapTimer);

    this.#sessions.terminateAll('server_shutdown');

    for (const client of [...this.#clients.values()]) {
      client.ws.close(1001, 'server shutting down');
    }
    this.#clients.clear();

    await new Promise<void>((resolve) => this.#wss.close(() => resolve()));
    this.#log.info('Signaling server stopped');
  }

  /* ---------------------------------------------------------------- *
   * Connection handling
   * ---------------------------------------------------------------- */

  #handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const url = new URL(request.url ?? '/', 'http://localhost');

    if (url.pathname !== this.#path) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const roleParam = url.searchParams.get('role');
    const role: ClientRole = roleParam === 'viewer' ? 'viewer' : 'device';

    this.#wss.handleUpgrade(request, socket, head, (ws) => {
      this.#wss.emit('connection', ws, request);
      this.#onConnection(ws, role);
    });
  }

  #onConnection(ws: WebSocket, role: ClientRole): void {
    const client: ClientConnection = {
      id: randomUUID(),
      role,
      ws,
      connectedAt: this.#now(),
      alive: true,
      missedPongs: 0,
    };
    this.#clients.set(client.id, client);

    this.#log.info(role === 'viewer' ? 'Viewer connected' : 'Device socket connected', {
      clientId: client.id,
    });

    ws.on('message', (data, isBinary) => {
      void this.#onMessage(client, data, isBinary);
    });

    ws.on('pong', () => {
      client.alive = true;
      client.missedPongs = 0;
    });

    ws.on('close', (code) => {
      this.#onClose(client, code);
    });

    ws.on('error', (error: Error) => {
      this.#log.warn('Socket error', { clientId: client.id, error: error.message });
    });

    // A viewer gets the current state immediately so a freshly opened dashboard
    // is not blank until the next device event.
    if (role === 'viewer') this.#sendViewerSnapshot(client);
  }

  #onClose(client: ClientConnection, code: number): void {
    this.#clients.delete(client.id);

    if (client.role === 'device' && client.sessionId) {
      this.#sessions.terminate(client.sessionId, 'client_disconnected');
      this.#log.info('Device disconnected', {
        sessionId: client.sessionId,
        deviceId: client.deviceId,
        code,
      });
      this.#broadcastState();
    } else {
      this.#log.info('Viewer disconnected', { clientId: client.id, code });
    }
  }

  /* ---------------------------------------------------------------- *
   * Message handling
   * ---------------------------------------------------------------- */

  async #onMessage(client: ClientConnection, data: unknown, isBinary: boolean): Promise<void> {
    // The protocol is JSON text. A binary frame cannot be valid.
    if (isBinary) {
      this.#sendError(client, 'BAD_MESSAGE');
      return;
    }

    const raw = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
    const parsed = parseSignalingMessage(raw);

    if (!parsed.ok) {
      this.#log.warn('Rejected message', {
        clientId: client.id,
        code: parsed.code,
        issues: parsed.issues.join('; '),
      });
      this.#sendError(client, parsed.code);
      return;
    }

    const message = parsed.message;

    // Envelope-level authorisation, before any handler runs.
    if (requiresRegistration(message.type) && !client.sessionId) {
      this.#sendError(client, 'NOT_REGISTERED');
      return;
    }

    if (requiresSessionId(message.type)) {
      const declared = (message as { sessionId?: string }).sessionId;
      if (client.sessionId && declared !== client.sessionId) {
        // A client may only act on its own session.
        this.#sendError(client, 'SESSION_NOT_FOUND');
        return;
      }
    }

    client.alive = true;
    client.missedPongs = 0;

    try {
      await this.#route(client, message);
    } catch (error) {
      // A handler bug must not take the server down.
      this.#log.error('Handler failed', {
        clientId: client.id,
        type: message.type,
        error: error instanceof Error ? error.message : String(error),
      });
      try {
        this.#sendError(client, 'BAD_MESSAGE');
      } catch (sendError) {
        // The error path itself failed; log and move on rather than rejecting.
        this.#log.error('Failed to send error response', {
          clientId: client.id,
          error: sendError instanceof Error ? sendError.message : String(sendError),
        });
      }
    }
  }

  async #route(client: ClientConnection, message: SignalingMessage): Promise<void> {
    const now = this.#now();

    switch (message.type) {
      case 'ping': {
        this.#send(client, buildMessage<HeartbeatMessage>({ type: 'pong', t: message.t }));
        return;
      }

      case 'pong': {
        client.alive = true;
        client.missedPongs = 0;
        return;
      }

      case 'register': {
        this.#handleRegister(client, message.deviceId, message.deviceName, now);
        return;
      }

      case 'session_accept': {
        this.#handleSessionAccept(client, message.token, now);
        return;
      }

      case 'offer':
      case 'answer':
      case 'ice_candidate': {
        this.#relayToCounterparties(client, message);
        return;
      }

      case 'start_stream': {
        this.#handleStartStream(client, message);
        return;
      }

      case 'stop_stream': {
        this.#handleStopStream(client, message, now);
        return;
      }

      case 'connection_state': {
        this.#handleConnectionState(client, message, now);
        return;
      }

      // Host-generated messages must never be accepted from a client: letting a
      // client forge them would let it mint sessions or spoof errors.
      case 'session_created':
      case 'session_accepted':
      case 'error': {
        this.#sendError(client, 'ILLEGAL_STATE');
        return;
      }
    }
  }

  #handleRegister(
    client: ClientConnection,
    deviceId: string,
    deviceName: string,
    now: number,
  ): void {
    if (client.role !== 'device') {
      this.#sendError(client, 'ILLEGAL_STATE');
      return;
    }
    if (client.sessionId) {
      // Duplicate registration on one socket.
      this.#sendError(client, 'ILLEGAL_STATE');
      return;
    }

    const created = this.#sessions.create({ deviceId, deviceName });
    client.sessionId = created.session.sessionId;
    client.deviceId = deviceId;

    this.#log.info('Device connected', { deviceId, deviceName });

    this.#send(
      client,
      buildMessage<SessionCreatedMessage>({
        type: 'session_created',
        sessionId: created.session.sessionId,
        token: created.token,
        expiresAt: created.expiresAt,
        serverTime: now,
      }),
    );
  }

  #handleSessionAccept(client: ClientConnection, token: string, now: number): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) {
      this.#sendError(client, 'SESSION_NOT_FOUND');
      return;
    }

    if (!session.verifyToken(token, now)) {
      this.#log.warn('Token validation failed', { sessionId: session.sessionId });
      this.#sendError(client, 'TOKEN_INVALID', session.sessionId);
      return;
    }

    session.markAuthenticated();
    if (!session.transition('CONNECTED', now)) {
      this.#sendError(client, 'ILLEGAL_STATE', session.sessionId);
      return;
    }

    this.#log.info('Session accepted', {
      sessionId: session.sessionId,
      deviceId: session.deviceId,
    });

    // The token is never echoed back, to the device or to any viewer.
    const accepted = buildMessage<SessionAcceptedMessage>({
      type: 'session_accepted',
      sessionId: session.sessionId,
      device: {
        deviceId: session.deviceId,
        deviceName: session.deviceName,
        platform: 'android' as const,
      },
      state: session.state,
    });

    this.#send(client, accepted);
    this.#broadcastToViewers(accepted);
  }

  #handleStartStream(client: ClientConnection, message: StartStreamMessage): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session || !message.sessionId) {
      this.#sendError(client, 'SESSION_NOT_FOUND');
      return;
    }

    if (client.role === 'viewer') {
      // The viewer requests; the device decides. Forward to the device.
      const device = this.#findDeviceForSession(session.sessionId);
      if (!device) {
        this.#sendError(client, 'SESSION_NOT_FOUND', session.sessionId);
        return;
      }
      this.#log.info('Start stream requested', { sessionId: session.sessionId });
      this.#send(device, message);
      return;
    }

    this.#sendError(client, 'ILLEGAL_STATE', session.sessionId);
  }

  #handleStopStream(client: ClientConnection, message: StopStreamMessage, now: number): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session || !message.sessionId) {
      this.#sendError(client, 'SESSION_NOT_FOUND');
      return;
    }

    // Relay first so the other side can tear down, then update state.
    this.#relayToCounterparties(client, message);

    if (client.role === 'device' && session.state === 'STREAMING') {
      session.transition('STOPPED', now);
    }

    this.#log.info('Stream stopped', {
      sessionId: session.sessionId,
      reason: message.reason,
      state: session.state,
    });

    this.#broadcastState();
  }

  #handleConnectionState(
    client: ClientConnection,
    message: ConnectionStateMessage,
    now: number,
  ): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) return;

    // Drive the session state machine from what the device actually reports,
    // but never let a report move it somewhere illegal.
    const target = message.state;
    if (target !== session.state && session.canTransitionTo(target)) {
      session.transition(target, now);
    }
    session.touch(now);

    if (target === 'STREAMING') {
      this.#log.info('Streaming started', { sessionId: session.sessionId });
    }

    this.#broadcastToViewers(message);
  }

  /* ---------------------------------------------------------------- *
   * Relaying
   * ---------------------------------------------------------------- */

  #findDeviceForSession(sessionId: string): ClientConnection | undefined {
    for (const client of this.#clients.values()) {
      if (client.role === 'device' && client.sessionId === sessionId) return client;
    }
    return undefined;
  }

  #findViewersForSession(sessionId: string): ClientConnection[] {
    return [...this.#clients.values()].filter(
      (client) => client.role === 'viewer' && client.sessionId === sessionId,
    );
  }

  /**
   * Send a signaling message to the other side of the session.
   *
   * Device → viewers, viewer → device. The payload is forwarded exactly as
   * parsed: SDP is never rewritten.
   */
  #relayToCounterparties(client: ClientConnection, message: SignalingMessage): void {
    if (!message.sessionId) return;

    const targets: ClientConnection[] = [];
    if (client.role === 'device') {
      targets.push(...this.#findViewersForSession(message.sessionId));
    } else {
      const device = this.#findDeviceForSession(message.sessionId);
      if (device) targets.push(device);
    }

    if (targets.length === 0) {
      this.#log.debug('No counterparties for relay', {
        sessionId: message.sessionId,
        type: message.type,
      });
      return;
    }

    for (const target of targets) this.#send(target, message);
  }

  /* ---------------------------------------------------------------- *
   * Heartbeat
   * ---------------------------------------------------------------- */

  #beat(): void {
    for (const client of [...this.#clients.values()]) {
      if (client.ws.readyState !== client.ws.OPEN) {
        this.#clients.delete(client.id);
        continue;
      }

      if (!client.alive) {
        client.missedPongs += 1;
      }

      if (client.missedPongs >= HEARTBEAT.missedBeforeReap) {
        this.#log.info('Reaping unresponsive connection', {
          clientId: client.id,
          role: client.role,
          missed: client.missedPongs,
        });
        client.ws.terminate();
        this.#clients.delete(client.id);
        if (client.sessionId) {
          this.#sessions.terminate(client.sessionId, 'client_disconnected');
          this.#broadcastState();
        }
        continue;
      }

      client.alive = false;
      client.ws.ping();
    }
  }

  /* ---------------------------------------------------------------- *
   * Sending
   * ---------------------------------------------------------------- */

  #send(client: ClientConnection, message: SignalingMessage): void {
    if (client.ws.readyState !== client.ws.OPEN) return;
    client.ws.send(JSON.stringify(message));
  }

  #broadcastToViewers(message: SignalingMessage): void {
    for (const client of this.#clients.values()) {
      if (client.role === 'viewer') this.#send(client, message);
    }
  }

  #sendError(client: ClientConnection, code: ErrorCode, sessionId?: string): void {
    const fatal = isFatalErrorCode(code);
    this.#send(
      client,
      buildMessage<ErrorMessage>({
        type: 'error',
        ...(sessionId ? { sessionId } : {}),
        code,
        // ERROR_MESSAGES supplies the sentence; a stack trace never goes here.
        message: ERROR_MESSAGES[code],
        fatal,
      }),
    );

    // This is the only place that closes on error. Closing a socket that is
    // already CLOSING can stall the handshake, so callers must not close again.
    if (fatal && client.ws.readyState === client.ws.OPEN) {
      client.ws.close(CLOSE_CODES[code] ?? 4000, code);
    }
  }

  /**
   * Tell a newly connected viewer what is already true.
   *
   * Without this, a dashboard opened after the phone connected would sit on
   * "Waiting for Android device" until the next event.
   */
  #sendViewerSnapshot(client: ClientConnection): void {
    const session = this.#sessions.primary(this.#now());
    if (!session || !session.authenticated) return;

    client.sessionId = session.sessionId;
    this.#send(
      client,
      buildMessage<SessionAcceptedMessage>({
        type: 'session_accepted',
        sessionId: session.sessionId,
        device: {
          deviceId: session.deviceId,
          deviceName: session.deviceName,
          platform: 'android' as const,
        },
        state: session.state,
      }),
    );
  }

  /** Push current session state to every viewer. */
  #broadcastState(): void {
    const session = this.#sessions.primary(this.#now());

    for (const client of this.#clients.values()) {
      if (client.role !== 'viewer') continue;
      client.sessionId = session?.sessionId;

      if (!session) {
        // No session id is sent: inventing one would put a fake identifier on
        // the wire. An absent sessionId means "no active session".
        this.#send(
          client,
          buildMessage<ConnectionStateMessage>({ type: 'connection_state', state: 'WAITING' }),
        );
        continue;
      }

      this.#send(
        client,
        buildMessage<ConnectionStateMessage>({
          type: 'connection_state',
          sessionId: session.sessionId,
          state: session.state,
        }),
      );
    }
  }
}
