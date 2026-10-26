import chalk from 'chalk';

type ProgressListener = (label: string, fraction: number) => void;
let listener: ProgressListener | null = null;

/** Mirror every progress update (e.g. to the review UI's job status). Pass null to stop. */
export function setProgressListener(fn: ProgressListener | null): void {
  listener = fn;
}

/** Single-line progress bar on a TTY; on pipes it prints only the final line. */
export class ProgressBar {
  private last = -1;
  private readonly tty = Boolean(process.stdout.isTTY);
  private readonly started = Date.now();

  constructor(private readonly label: string) {}

  update(fraction: number): void {
    listener?.(this.label, Math.min(1, Math.max(0, fraction)));
    const pct = Math.floor(Math.min(1, Math.max(0, fraction)) * 100);
    if (pct === this.last || !this.tty) return;
    this.last = pct;
    const width = 24;
    const filled = Math.round((pct / 100) * width);
    process.stdout.write(`\r  ${this.label} [${'#'.repeat(filled)}${'.'.repeat(width - filled)}] ${pct}%`);
  }

  done(summary: string): number {
    const wallS = (Date.now() - this.started) / 1000;
    if (this.tty) process.stdout.write('\r\x1b[K');
    console.log(`  ${chalk.green('✓')} ${this.label} ${summary} ${chalk.dim(`${wallS.toFixed(1)}s`)}`);
    return wallS;
  }
}
