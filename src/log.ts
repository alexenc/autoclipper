import fs from 'node:fs';
import path from 'node:path';

type Level = 'debug' | 'info' | 'warn' | 'error';

/** Append-only per-video log at work/<video_id>/run.log. */
export class RunLogger {
  constructor(readonly file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }

  private write(level: Level, msg: string): void {
    fs.appendFileSync(this.file, `${new Date().toISOString()} [${level}] ${msg}\n`);
  }

  debug(msg: string): void {
    this.write('debug', msg);
  }
  info(msg: string): void {
    this.write('info', msg);
  }
  warn(msg: string): void {
    this.write('warn', msg);
  }
  error(msg: string): void {
    this.write('error', msg);
  }
}
