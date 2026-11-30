import fs from 'node:fs';
import path from 'node:path';
import { sanitizeLogMeta } from '../security/redaction.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const MAX_LOG_BYTES = 5 * 1024 * 1024;

export class Logger {
  private readonly minRank: number;
  private readonly logFilePath?: string;

  constructor(level: LogLevel = 'info', logFilePath?: string) {
    this.minRank = LEVEL_RANK[level];
    this.logFilePath = logFilePath;
  }

  private write(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_RANK[level] < this.minRank) return;

    const entry: Record<string, unknown> = {
      ts: new Date().toISOString(),
      service: 'vanjar',
      level,
      msg: message,
    };

    if (meta && Object.keys(meta).length > 0) {
      entry.meta = sanitizeLogMeta(meta);
    }

    const line = `${JSON.stringify(entry)}\n`;
    // Always write to stderr so MCP stdio transport on stdout is never corrupted.
    process.stderr.write(line);

    if (this.logFilePath) {
      this.appendRotatingLog(line);
    }
  }

  private appendRotatingLog(line: string): void {
    if (!this.logFilePath) return;
    try {
      fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true, mode: 0o700 });
      if (fs.existsSync(this.logFilePath)) {
        const stat = fs.statSync(this.logFilePath);
        if (stat.size >= MAX_LOG_BYTES) {
          fs.renameSync(this.logFilePath, `${this.logFilePath}.1`);
        }
      }
      fs.appendFileSync(this.logFilePath, line, { mode: 0o600 });
    } catch {
      // Never crash MCP server on log file write failure
    }
  }

  debug(message: string, meta?: Record<string, unknown>): void {
    this.write('debug', message, meta);
  }

  info(message: string, meta?: Record<string, unknown>): void {
    this.write('info', message, meta);
  }

  warn(message: string, meta?: Record<string, unknown>): void {
    this.write('warn', message, meta);
  }

  error(message: string, meta?: Record<string, unknown>): void {
    this.write('error', message, meta);
  }
}
