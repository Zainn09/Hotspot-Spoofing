import { createServer, type Server as HttpServer } from 'node:http';

import { LocalNetworkProvider } from '../network/LocalNetworkProvider.js';
import { SignalingServer } from '../signaling/SignalingServer.js';
import { SessionManager } from '../sessions/SessionManager.js';
import { Logger, logger as defaultLogger } from '../utils/logger.js';
import { createHttpApp } from './http.js';

/**
 * Startup and shutdown.
 *
 * Binds to 0.0.0.0 by default so the Android device can reach the host over the
 * LAN. Binding to 127.0.0.1 would make the dashboard work on the PC and fail on
 * the phone, which is the single most confusing failure this app could have.
 */

export interface HostOptions {
  port?: number;
  /** Bind address. Default `0.0.0.0`. */
  bindAddress?: string;
  logger?: Logger;
  /** Pin the advertised LAN address, bypassing detection. */
  pinnedAddress?: string;
  /** Pin to one interface for detection. */
  preferredInterface?: string;
  now?: () => number;
}

export interface Host {
  httpServer: HttpServer;
  sessions: SessionManager;
  signaling: SignalingServer;
  network: LocalNetworkProvider;
  /** Resolves once the server is listening. */
  started: Promise<void>;
  stop(): Promise<void>;
}

export const DEFAULT_PORT = 3000;
export const DEFAULT_BIND_ADDRESS = '0.0.0.0';

export function startHost(options: HostOptions = {}): Host {
  const port = options.port ?? DEFAULT_PORT;
  const bindAddress = options.bindAddress ?? DEFAULT_BIND_ADDRESS;
  const log = options.logger ?? defaultLogger;
  const now = options.now ?? (() => Date.now());

  const sessions = new SessionManager({ logger: log, now });
  const network = new LocalNetworkProvider({
    port,
    pinnedAddress: options.pinnedAddress,
    preferredInterface: options.preferredInterface,
  });

  const app = createHttpApp({ sessions, now });
  const httpServer = createServer(app);
  const signaling = new SignalingServer({ httpServer, sessions, logger: log, now });

  const started = new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, bindAddress, () => resolve());
  });

  void started.then(async () => {
    signaling.start();

    log.info('Server started', { port, bindAddress });

    const endpoints = await network.getEndpoints();

    for (const endpoint of endpoints) {
      log.info('LAN address detected', { address: endpoint.address, iface: endpoint.iface });
    }

    // Every candidate with its reason, so a wrong-address report is answered by
    // reading one log line instead of guessing.
    for (const candidate of network.inspect()) {
      if (!candidate.usable) {
        log.debug('Ignored interface', {
          iface: candidate.iface,
          address: candidate.address,
          reason: candidate.reason,
        });
      }
    }

    log.info('Waiting for Android device');
    printBanner({ port, endpoints: endpoints.map((e) => e.address), log });
  });

  return {
    httpServer,
    sessions,
    signaling,
    network,
    started,
    async stop() {
      await signaling.stop();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      log.info('Host stopped');
    },
  };
}

/** Human-readable startup banner. Goes straight to stdout, not through the logger. */
export function printBanner(input: {
  port: number;
  endpoints: string[];
  log: Logger;
}): string {
  const lines: string[] = [
    '',
    '  Screen Mirror Host',
    '',
    '  Local:',
    `    http://localhost:${input.port}`,
    '',
  ];

  if (input.endpoints.length === 0) {
    lines.push(
      '  LAN:',
      '    no usable address detected — is the network connected?',
      '',
      '  Set SCREEN_MIRROR_HOST to override.',
      '',
    );
  } else {
    lines.push('  LAN:');
    for (const address of input.endpoints) {
      lines.push(`    http://${address}:${input.port}`);
    }
    lines.push('');
  }

  const banner = lines.join('\n');
  process.stdout.write(`${banner}\n`);
  return banner;
}

/**
 * Install signal handlers for a clean shutdown.
 *
 * Returns the handler so tests can invoke it directly instead of signalling the
 * process.
 */
export function installShutdownHandlers(host: Host, log: Logger): () => Promise<void> {
  let stopping = false;

  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    log.info('Shutting down');
    await host.stop();
  };

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      void shutdown().then(() => process.exit(0));
    });
  }

  return shutdown;
}
