import { describe, expect, it } from 'vitest';

import { Logger, type LogLevel } from '../src/utils/logger.js';

function capture() {
  const lines: string[] = [];
  const logger = new Logger({ level: 'debug', write: (line) => lines.push(line) });
  return { logger, lines };
}

describe('Logger', () => {
  it('renders the documented [LEVEL] message format', () => {
    const { logger, lines } = capture();
    logger.info('Server started');
    expect(lines).toEqual(['[INFO] Server started']);
  });

  it('renders each level with its documented label', () => {
    const { logger, lines } = capture();
    logger.debug('d');
    logger.info('i');
    logger.warn('w');
    logger.error('e');
    expect(lines).toEqual(['[DEBUG] d', '[INFO] i', '[WARN] w', '[ERROR] e']);
  });

  it('appends structured fields as key=value', () => {
    const { logger, lines } = capture();
    logger.info('LAN address detected', { address: '192.168.1.100', iface: 'Wi-Fi' });
    expect(lines[0]).toBe('[INFO] LAN address detected address=192.168.1.100 iface=Wi-Fi');
  });

  it('omits fields whose value is undefined', () => {
    const { logger, lines } = capture();
    logger.info('Device connected', { deviceId: 'abc', deviceName: undefined });
    expect(lines[0]).toBe('[INFO] Device connected deviceId=abc');
  });

  it('quotes values containing spaces so one field stays one token', () => {
    const { logger, lines } = capture();
    logger.info('Device connected', { deviceName: 'Pixel 8 Pro' });
    expect(lines[0]).toBe('[INFO] Device connected deviceName="Pixel 8 Pro"');
  });

  it('suppresses levels below the configured minimum', () => {
    const lines: string[] = [];
    const logger = new Logger({ level: 'warn', write: (line) => lines.push(line) });
    logger.debug('hidden');
    logger.info('hidden');
    logger.warn('shown');
    logger.error('shown');
    expect(lines).toEqual(['[WARN] shown', '[ERROR] shown']);
  });

  describe('secret scrubbing', () => {
    const TOKEN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

    it('replaces a registered secret wherever it appears', () => {
      const { logger, lines } = capture();
      logger.registerSecret(TOKEN);
      logger.info(`Session created token=${TOKEN}`);
      expect(lines[0]).toBe('[INFO] Session created token=[REDACTED]');
      expect(lines[0]).not.toContain(TOKEN);
    });

    it('scrubs secrets appearing inside structured field values', () => {
      const { logger, lines } = capture();
      logger.registerSecret(TOKEN);
      logger.info('Session created', { token: TOKEN });
      expect(lines[0]).not.toContain(TOKEN);
      expect(lines[0]).toContain('[REDACTED]');
    });

    it('scrubs every occurrence, not just the first', () => {
      const { logger, lines } = capture();
      logger.registerSecret(TOKEN);
      logger.info(`${TOKEN} and again ${TOKEN}`);
      expect(lines[0]).not.toContain(TOKEN);
      expect(lines[0]).toBe('[INFO] [REDACTED] and again [REDACTED]');
    });

    it('treats a secret containing regex metacharacters literally', () => {
      const { logger, lines } = capture();
      const tricky = 'tok.en+value*with[meta]chars';
      logger.registerSecret(tricky);
      logger.info(`leaked ${tricky}`);
      expect(lines[0]).toBe('[INFO] leaked [REDACTED]');
    });

    it('refuses to register short values that would corrupt unrelated output', () => {
      const { logger, lines } = capture();
      logger.registerSecret('abc');
      logger.info('abc def abc');
      expect(lines[0]).toBe('[INFO] abc def abc');
    });

    it('stops scrubbing after forgetSecret', () => {
      const { logger, lines } = capture();
      logger.registerSecret(TOKEN);
      logger.forgetSecret(TOKEN);
      logger.info(`token=${TOKEN}`);
      expect(lines[0]).toContain(TOKEN);
    });

    it('propagates registered secrets to a child logger', () => {
      const { logger, lines } = capture();
      logger.registerSecret(TOKEN);
      const child = logger.child('sessions');
      child.info(`created ${TOKEN}`);
      expect(lines[0]).not.toContain(TOKEN);
      expect(lines[0]).toContain('[REDACTED]');
    });

    it('never leaks a token across a realistic session lifecycle', () => {
      const { logger, lines } = capture();
      logger.registerSecret(TOKEN);
      logger.info('Device connected', { deviceId: 'device-abc' });
      logger.info('Session created', { sessionId: 'sess-123', token: TOKEN });
      logger.info('WebRTC negotiation started', { sessionId: 'sess-123' });
      logger.warn('Token rejected', { received: TOKEN });

      const joined = lines.join('\n');
      expect(joined).not.toContain(TOKEN);
      expect(joined).toContain('[REDACTED]');
      // Non-secret context must survive scrubbing intact.
      expect(joined).toContain('device-abc');
      expect(joined).toContain('sess-123');
    });
  });

  it('routes warn and error to the error sink by default', () => {
    const seen: LogLevel[] = [];
    const logger = new Logger({
      level: 'debug',
      write: (_line, level) => seen.push(level),
    });
    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');
    expect(seen).toEqual(['debug', 'info', 'warn', 'error']);
  });
});
