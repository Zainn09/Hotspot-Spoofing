import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express, { type Express, type Request, type Response } from 'express';

import type { SessionManager } from '../sessions/SessionManager.js';

/**
 * HTTP layer.
 *
 * Deliberately thin: a static dashboard, a health probe, and a state endpoint
 * the dashboard reads once on load. There is no media path here and never will
 * be — video flows peer-to-peer.
 */

/**
 * The dashboard directory.
 *
 * Resolved relative to this module so it works both from `src/` under tsx and
 * from `dist/` after a build, since both sit two levels below the host root.
 */
const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');

export interface HttpAppOptions {
  sessions: SessionManager;
  now?: () => number;
}

export function createHttpApp(options: HttpAppOptions): Express {
  const { sessions } = options;
  const now = options.now ?? (() => Date.now());

  const app = express();

  // Behind nothing by default; set this if it is ever put behind a proxy.
  app.disable('x-powered-by');

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({ status: 'ok' });
  });

  /**
   * Current state, for the dashboard's first paint.
   *
   * Contains no credentials: session ids and device names only.
   */
  app.get('/api/state', (_req: Request, res: Response) => {
    const active = sessions.listActive(now());
    const primary = sessions.primary(now());

    res.status(200).json({
      status: 'ok',
      activeSessions: active.length,
      session: primary
        ? {
            sessionId: primary.sessionId,
            deviceId: primary.deviceId,
            deviceName: primary.deviceName,
            state: primary.state,
          }
        : null,
    });
  });

  app.use(express.static(WEB_DIR, { index: 'index.html', fallthrough: true }));

  return app;
}

export { WEB_DIR };
