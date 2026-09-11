/**
 * Structured logging.
 *
 * Output format is `[LEVEL] message key=value …`, matching the event set
 * documented in docs/protocol.md and FEATURES.md §6.
 *
 * Secrets are scrubbed by value, not by convention: any string registered via
 * {@link Logger.registerSecret} is replaced wherever it appears in a rendered
 * line. That makes "never log a token" a mechanism with a test, rather than a
 * habit that fails on the first careless call site.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const LEVEL_LABEL: Record<LogLevel, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
};

export type LogFields = Readonly<Record<string, string | number | boolean | undefined>>;

export interface LoggerOptions {
  /** Minimum level that is emitted. Default `info`. */
  level?: LogLevel;
  /** Prefix applied to every line, e.g. `[host]`. */
  prefix?: string;
  /** Sink for rendered lines. Defaults to stdout for info+, stderr for warn+. */
  write?: (line: string, level: LogLevel) => void;
  /** Include an ISO timestamp. Default false, to match the documented format. */
  timestamps?: boolean;
}

const REDACTION = '[REDACTED]';

/** Escape a value so it stays inside one `key=value` token. */
function formatValue(value: string | number | boolean): string {
  const text = String(value);
  return /[\s"]/.test(text) ? `"${text.replace(/"/g, '\\"')}"` : text;
}

export class Logger {
  readonly #level: LogLevel;
  readonly #prefix: string;
  readonly #write: (line: string, level: LogLevel) => void;
  readonly #timestamps: boolean;
  readonly #secrets = new Set<string>();

  constructor(options: LoggerOptions = {}) {
    this.#level = options.level ?? 'info';
    this.#prefix = options.prefix ?? '';
    this.#timestamps = options.timestamps ?? false;
    this.#write =
      options.write ??
      ((line, level) => {
        const stream = level === 'warn' || level === 'error' ? process.stderr : process.stdout;
        stream.write(`${line}\n`);
      });
  }

  /**
   * Register a value that must never appear in a log line.
   *
   * Values shorter than 8 characters are ignored: redacting a short string
   * would corrupt unrelated output, and a real token is never that short.
   */
  registerSecret(value: string): void {
    if (typeof value === 'string' && value.length >= 8) {
      this.#secrets.add(value);
    }
  }

  forgetSecret(value: string): void {
    this.#secrets.delete(value);
  }

  /** Apply redaction to an already-rendered line. */
  #scrub(line: string): string {
    if (this.#secrets.size === 0) return line;
    let out = line;
    for (const secret of this.#secrets) {
      // split/join rather than replace with a string pattern: the secret may
      // contain regex metacharacters and must be matched literally.
      out = out.split(secret).join(REDACTION);
    }
    return out;
  }

  #emit(level: LogLevel, message: string, fields?: LogFields): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.#level]) return;

    const parts: string[] = [];
    if (this.#timestamps) parts.push(new Date().toISOString());
    if (this.#prefix) parts.push(this.#prefix);
    parts.push(`[${LEVEL_LABEL[level]}]`);
    parts.push(message);

    if (fields) {
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) parts.push(`${key}=${formatValue(value)}`);
      }
    }

    this.#write(this.#scrub(parts.join(' ')), level);
  }

  debug(message: string, fields?: LogFields): void {
    this.#emit('debug', message, fields);
  }

  info(message: string, fields?: LogFields): void {
    this.#emit('info', message, fields);
  }

  warn(message: string, fields?: LogFields): void {
    this.#emit('warn', message, fields);
  }

  error(message: string, fields?: LogFields): void {
    this.#emit('error', message, fields);
  }

  /** Derive a logger that shares this logger's secrets and sink. */
  child(prefix: string): Logger {
    const child = new Logger({
      level: this.#level,
      prefix: this.#prefix ? `${this.#prefix} ${prefix}` : prefix,
      write: this.#write,
      timestamps: this.#timestamps,
    });
    for (const secret of this.#secrets) child.registerSecret(secret);
    return child;
  }
}

/** Process-wide default logger. */
export const logger = new Logger({
  level: (process.env['LOG_LEVEL'] as LogLevel | undefined) ?? 'info',
});
