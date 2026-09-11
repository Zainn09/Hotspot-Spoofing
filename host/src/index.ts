import {
  DEFAULT_BIND_ADDRESS,
  DEFAULT_PORT,
  installShutdownHandlers,
  startHost,
} from './server/bootstrap.js';
import { logger } from './utils/logger.js';

/**
 * Entry point.
 *
 * Configuration is environment-only, so the same build runs unchanged on any
 * machine and no address is ever baked into the source.
 */

function readPort(): number {
  const raw = process.env['PORT'];
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    logger.error('Invalid PORT, falling back to default', { received: raw, using: DEFAULT_PORT });
    return DEFAULT_PORT;
  }
  return parsed;
}

const host = startHost({
  port: readPort(),
  bindAddress: process.env['SCREEN_MIRROR_BIND'] ?? DEFAULT_BIND_ADDRESS,
  pinnedAddress: process.env['SCREEN_MIRROR_HOST'],
  preferredInterface: process.env['SCREEN_MIRROR_INTERFACE'],
  logger,
});

installShutdownHandlers(host, logger);

host.started.catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  logger.error('Failed to start host', { error: message });

  if (message.includes('EADDRINUSE')) {
    logger.error('Port already in use', {
      hint: 'Set PORT to a free port, or stop the process using it.',
    });
  }

  process.exit(1);
});
