import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  LIMITS,
  PROTOCOL_NAME,
  PROTOCOL_VERSION,
  type ErrorCode,
  type SignalingMessage,
} from '@screen-mirror/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { SignalingServer } from '../src/signaling/SignalingServer.js';
import { SessionManager } from '../src/sessions/SessionManager.js';
import { Logger } from '../src/utils/logger.js';

const DEVICE = { deviceId: 'dev-aaa-111', deviceName: 'Pixel 8' };
/** A complete, valid register payload. `platform` is required by the schema. */
const REGISTER = { type: 'register', ...DEVICE, platform: 'android' as const };
const SDP = 'v=0\r\no=- 46117 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';

let httpServer: HttpServer;
let signaling: SignalingServer;
let sessions: SessionManager;
let logLines: string[];
let baseUrl: string;
const sockets: WebSocket[] = [];

function quietLogger() {
  logLines = [];
  return new Logger({ level: 'debug', write: (line) => logLines.push(line) });
}

/** A WebSocket client that records every message it receives. */
class TestClient {
  readonly received: SignalingMessage[] = [];
  readonly errors: Error[] = [];
  closeCode: number | undefined;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      try {
        this.received.push(JSON.parse(String(data)) as SignalingMessage);
      } catch (error) {
        this.errors.push(error as Error);
      }
    });
    ws.on('close', (code) => {
      this.closeCode = code;
    });
    ws.on('error', (error) => this.errors.push(error));
  }

  send(message: Record<string, unknown>): void {
    this.ws.send(JSON.stringify({ version: PROTOCOL_VERSION, protocol: PROTOCOL_NAME, ...message }));
  }

  sendRaw(text: string): void {
    this.ws.send(text);
  }

  /** Wait until a received message matches, or fail with what did arrive. */
  async waitFor(
    predicate: (m: SignalingMessage) => boolean,
    label: string,
    timeoutMs = 2000,
  ): Promise<SignalingMessage> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = this.received.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(
      `timed out waiting for ${label}; received: ${JSON.stringify(
        this.received.map((m) => m.type),
      )}`,
    );
  }

  errorWith(code: ErrorCode): SignalingMessage | undefined {
    return this.received.find((m) => m.type === 'error' && m.code === code);
  }

  /**
   * Wait for the socket to close.
   *
   * Polls the recorded code rather than awaiting the event: the server sends
   * the error and the close frame back to back, so the close can land before a
   * listener registered after waitFor() would ever be attached.
   */
  async waitForClose(timeoutMs = 2000): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.closeCode !== undefined) return this.closeCode;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`timed out waiting for close; readyState=${this.ws.readyState}`);
  }

  close(): void {
    this.ws.close();
  }
}

async function connect(role: 'device' | 'viewer'): Promise<TestClient> {
  const ws = new WebSocket(`${baseUrl}?role=${role}`);
  sockets.push(ws);
  // Listeners must be attached before awaiting 'open': the server sends a
  // viewer its session snapshot the moment the upgrade completes, and a frame
  // that arrives with no listener attached is dropped.
  const client = new TestClient(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return client;
}

/** Register a device and return it once its session is accepted. */
async function registerDevice(): Promise<{ client: TestClient; sessionId: string; token: string }> {
  const client = await connect('device');
  client.send(REGISTER);

  const created = (await client.waitFor(
    (m) => m.type === 'session_created',
    'session_created',
  )) as { sessionId: string; token: string };

  client.send({ type: 'session_accept', sessionId: created.sessionId, token: created.token });
  await client.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

  return { client, sessionId: created.sessionId, token: created.token };
}

beforeEach(async () => {
  httpServer = createServer();
  sessions = new SessionManager({ logger: quietLogger() });
  signaling = new SignalingServer({
    httpServer,
    sessions,
    logger: quietLogger(),
    heartbeatMs: 50,
  });
  signaling.start();

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address() as AddressInfo;
  baseUrl = `ws://127.0.0.1:${port}/ws`;
});

afterEach(async () => {
  for (const ws of sockets) ws.terminate();
  sockets.length = 0;
  await signaling.stop();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('device registration', () => {
  it('issues a session on register', async () => {
    const client = await connect('device');
    client.send(REGISTER);

    const created = (await client.waitFor(
      (m) => m.type === 'session_created',
      'session_created',
    )) as { sessionId: string; token: string; expiresAt: number };

    expect(created.sessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(created.token).toMatch(/^[0-9a-f]{64}$/);
    expect(created.expiresAt).toBeGreaterThan(Date.now());
    expect(sessions.size).toBe(1);
  });

  it('completes the accept round trip and reaches CONNECTED', async () => {
    const { sessionId } = await registerDevice();
    const session = sessions.get(sessionId);

    expect(session?.state).toBe('CONNECTED');
    expect(session?.authenticated).toBe(true);
  });

  it('never sends the token back in session_accepted', async () => {
    const { client, token } = await registerDevice();
    const accepted = await client.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    expect(JSON.stringify(accepted)).not.toContain(token);
    expect(accepted).not.toHaveProperty('token');
  });

  it('rejects a session-scoped message sent before registering', async () => {
    const client = await connect('device');
    client.send({ type: 'offer', sessionId: 'whatever', sdp: SDP });

    await client.waitFor((m) => m.type === 'error' && m.code === 'NOT_REGISTERED', 'NOT_REGISTERED');
  });

  it('rejects a duplicate registration on the same socket', async () => {
    const { client, sessionId } = await registerDevice();
    client.send(REGISTER);

    await client.waitFor((m) => m.type === 'error' && m.code === 'ILLEGAL_STATE', 'ILLEGAL_STATE');
    expect(sessions.get(sessionId)?.state).toBe('CONNECTED');
  });

  it('rejects a wrong token and closes the socket', async () => {
    const client = await connect('device');
    client.send(REGISTER);
    const created = (await client.waitFor(
      (m) => m.type === 'session_created',
      'session_created',
    )) as { sessionId: string };

    client.send({ type: 'session_accept', sessionId: created.sessionId, token: 'f'.repeat(64) });

    const error = await client.waitFor((m) => m.type === 'error', 'error');
    expect(error).toMatchObject({ code: 'TOKEN_INVALID', fatal: true });

    expect(await client.waitForClose()).toBe(4001);
  });

  it('refuses a client that forges a host-generated message', async () => {
    const { client, sessionId } = await registerDevice();
    client.send({
      type: 'session_created',
      sessionId,
      token: 'a'.repeat(64),
      expiresAt: Date.now() + 1000,
      serverTime: Date.now(),
    });

    await client.waitFor((m) => m.type === 'error' && m.code === 'ILLEGAL_STATE', 'ILLEGAL_STATE');
  });
});

describe('viewer connection', () => {
  it('receives the current session immediately on connect', async () => {
    const { sessionId } = await registerDevice();

    const viewer = await connect('viewer');
    const accepted = (await viewer.waitFor(
      (m) => m.type === 'session_accepted',
      'session_accepted',
    )) as { sessionId: string; device: { deviceName: string } };

    expect(accepted.sessionId).toBe(sessionId);
    expect(accepted.device.deviceName).toBe('Pixel 8');
  });

  it('is told when the device disconnects', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    device.close();

    const state = (await viewer.waitFor(
      (m) => m.type === 'connection_state' && m.state === 'WAITING',
      'WAITING state',
    )) as { sessionId?: string };

    // No placeholder id is invented when there is no session.
    expect(state.sessionId).toBeUndefined();
    expect(sessions.get(sessionId)?.state).toBe('DISCONNECTED');
  });
});

describe('SDP and ICE relay', () => {
  it('forwards an offer from device to viewer unmodified', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    device.send({ type: 'offer', sessionId, sdp: SDP });

    const offer = (await viewer.waitFor((m) => m.type === 'offer', 'offer')) as { sdp: string };
    expect(offer.sdp).toBe(SDP);
  });

  it('forwards an answer from viewer to device unmodified', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    viewer.send({ type: 'answer', sessionId, sdp: SDP });

    const answer = (await device.waitFor((m) => m.type === 'answer', 'answer')) as { sdp: string };
    expect(answer.sdp).toBe(SDP);
  });

  it('trickles ICE candidates in both directions', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    const candidate = {
      candidate: 'candidate:1 1 udp 2122260223 192.168.1.42 51234 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    };

    device.send({ type: 'ice_candidate', sessionId, candidate });
    viewer.send({ type: 'ice_candidate', sessionId, candidate });

    const toViewer = (await viewer.waitFor(
      (m) => m.type === 'ice_candidate',
      'candidate to viewer',
    )) as { candidate: typeof candidate };
    const toDevice = (await device.waitFor(
      (m) => m.type === 'ice_candidate',
      'candidate to device',
    )) as { candidate: typeof candidate };

    expect(toViewer.candidate.candidate).toBe(candidate.candidate);
    expect(toDevice.candidate.candidate).toBe(candidate.candidate);
  });

  it('supports a null candidate signalling end-of-candidates', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    device.send({ type: 'ice_candidate', sessionId, candidate: null });
    const relayed = (await viewer.waitFor(
      (m) => m.type === 'ice_candidate',
      'null candidate',
    )) as { candidate: null };
    expect(relayed.candidate).toBeNull();
  });

  it('refuses to let a client act on somebody else\'s session', async () => {
    const { client: device } = await registerDevice();
    await registerDevice();

    device.send({ type: 'offer', sessionId: 'someone-elses-session', sdp: SDP });
    await device.waitFor((m) => m.type === 'error' && m.code === 'SESSION_NOT_FOUND', 'SESSION_NOT_FOUND');
  });
});

describe('stream lifecycle', () => {
  it('routes start_stream from the viewer to the device', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    viewer.send({
      type: 'start_stream',
      sessionId,
      options: { width: 720, height: 1280, fps: 30, bitrateKbps: 3000, codec: 'H264' },
    });

    const start = (await device.waitFor((m) => m.type === 'start_stream', 'start_stream')) as {
      options?: { width: number };
    };
    expect(start.options?.width).toBe(720);
  });

  it('drives the session to STREAMING from a device state report', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    viewer.send({ type: 'start_stream', sessionId });
    await device.waitFor((m) => m.type === 'start_stream', 'start_stream');

    device.send({ type: 'connection_state', sessionId, state: 'PAIRING' });
    device.send({ type: 'connection_state', sessionId, state: 'READY' });
    device.send({
      type: 'connection_state',
      sessionId,
      state: 'STREAMING',
      peerState: 'connected',
      iceState: 'connected',
      media: { width: 720, height: 1280, fps: 30, codec: 'H264', bitrateKbps: 3100 },
    });

    const streamed = await viewer.waitFor(
      (m) => m.type === 'connection_state' && m.state === 'STREAMING',
      'STREAMING state',
    );
    expect(streamed).toMatchObject({ iceState: 'connected' });
    expect(sessions.get(sessionId)?.state).toBe('STREAMING');
  });

  it('stops the stream and returns the session to STOPPED', async () => {
    const { client: device, sessionId } = await registerDevice();
    const viewer = await connect('viewer');
    await viewer.waitFor((m) => m.type === 'session_accepted', 'session_accepted');

    for (const state of ['PAIRING', 'READY', 'STREAMING'] as const) {
      device.send({ type: 'connection_state', sessionId, state });
    }
    await viewer.waitFor((m) => m.type === 'connection_state' && m.state === 'STREAMING', 'STREAMING');

    device.send({ type: 'stop_stream', sessionId, reason: 'user_stopped' });

    await viewer.waitFor((m) => m.type === 'stop_stream', 'stop_stream relayed');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sessions.get(sessionId)?.state).toBe('STOPPED');
  });

  it('ignores an illegal state report rather than coercing it', async () => {
    const { client: device, sessionId } = await registerDevice();
    // CONNECTED cannot jump straight to STREAMING.
    device.send({ type: 'connection_state', sessionId, state: 'STREAMING' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sessions.get(sessionId)?.state).toBe('CONNECTED');
  });
});

describe('input validation', () => {
  it('rejects malformed JSON without crashing', async () => {
    const client = await connect('device');
    client.sendRaw('{not json at all');
    await client.waitFor((m) => m.type === 'error' && m.code === 'BAD_MESSAGE', 'BAD_MESSAGE');
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('rejects an unknown message type', async () => {
    const client = await connect('device');
    client.send({ type: 'not_a_real_type' });
    await client.waitFor((m) => m.type === 'error' && m.code === 'UNKNOWN_TYPE', 'UNKNOWN_TYPE');
  });

  it('rejects a wrong protocol version', async () => {
    const client = await connect('device');
    client.sendRaw(JSON.stringify({ version: 99, protocol: PROTOCOL_NAME, type: 'ping' }));
    await client.waitFor((m) => m.type === 'error' && m.code === 'BAD_MESSAGE', 'BAD_MESSAGE');
  });

  it('rejects a register with a bad platform', async () => {
    const client = await connect('device');
    client.send({ type: 'register', deviceId: 'dev-1', deviceName: 'X', platform: 'ios' });
    await client.waitFor((m) => m.type === 'error' && m.code === 'BAD_MESSAGE', 'BAD_MESSAGE');
  });

  it('rejects an unexpected extra field', async () => {
    const client = await connect('device');
    client.send({ type: 'register', ...DEVICE, isAdmin: true });
    await client.waitFor((m) => m.type === 'error' && m.code === 'BAD_MESSAGE', 'BAD_MESSAGE');
  });

  it('closes the socket on an oversized frame', async () => {
    const client = await connect('device');
    const huge = JSON.stringify({
      version: PROTOCOL_VERSION,
      protocol: PROTOCOL_NAME,
      type: 'offer',
      sessionId: 'x',
      sdp: 'a'.repeat(LIMITS.maxFrameBytes),
    });

    client.sendRaw(huge);

    // 1009 = message too big.
    expect(await client.waitForClose()).toBe(1009);
  });

  it('survives a flood of garbage', async () => {
    const client = await connect('device');
    for (let i = 0; i < 50; i += 1) client.sendRaw(`garbage-${i}`);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(client.ws.readyState).toBe(WebSocket.OPEN);
    expect(client.received.filter((m) => m.type === 'error')).toHaveLength(50);
  });
});

describe('heartbeat', () => {
  it('answers an application-level ping with a pong', async () => {
    const client = await connect('device');
    client.send({ type: 'ping', t: 12345 });

    const pong = (await client.waitFor((m) => m.type === 'pong', 'pong')) as { t?: number };
    expect(pong.t).toBe(12345);
  });

  it('reaps a client that never answers a ping', async () => {
    // ws replies to pings automatically, so the dead client has to be built
    // with autoPong disabled — removing listeners would not stop it.
    const dead = new WebSocket(`${baseUrl}?role=device`, { autoPong: false });
    sockets.push(dead);
    dead.on('error', () => undefined);
    await new Promise<void>((resolve) => dead.once('open', () => resolve()));

    expect(signaling.clientCount).toBe(1);
    // heartbeatMs is 50 and three misses are allowed, so ~150ms to reap.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(signaling.clientCount).toBe(0);
  });
});

describe('logging', () => {
  it('logs the documented event set without leaking a token', async () => {
    const { token } = await registerDevice();

    const joined = logLines.join('\n');
    expect(joined).toContain('Device connected');
    expect(joined).toContain('Session created');
    expect(joined).toContain('Session accepted');
    expect(joined).not.toContain(token);
  });
});
