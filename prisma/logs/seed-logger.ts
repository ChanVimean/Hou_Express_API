export class SeedCommandError extends Error {}

export function truncate(
  value: string | null | undefined,
  maxLength = 24,
): string {
  if (!value) return value ?? '-';

  return value.length > maxLength
    ? `${value.slice(0, maxLength - 3)}...`
    : value;
}

export function logHeader(title: string) {
  console.info('\n========================================');
  console.info(`  ${title.toUpperCase()}`);
  console.info('========================================\n');
}

export function logSection(title: string) {
  console.info(`\n[ ${title.toUpperCase()} ]`);
}

export function logSuccess(message: string) {
  console.info(`  PASS ${message}`);
}

export function logFailure(message: string) {
  console.error(`  FAIL ${message}`);
}

export function logSummary(
  passed: number,
  failed: number,
  duration?: number,
  skipped = 0,
) {
  console.info('\n----------------------------------------');
  console.info(`Passed: ${passed}`);
  console.info(`Failed: ${failed}`);

  if (skipped) console.warn(`Skipped: ${skipped}`);
  if (duration !== undefined) {
    console.info(`Duration: ${(duration / 1000).toFixed(2)}s`);
  }

  console.info('----------------------------------------');

  if (skipped && !failed) {
    console.warn('COMPLETED WITH SKIPPED STEPS');
  } else if (failed === 0) {
    console.info('ALL OPERATIONS COMPLETED SUCCESSFULLY\n');
  } else {
    console.error('SOME OPERATIONS FAILED\n');
  }
}

export class SeedReport {
  private readonly started = Date.now();
  private passed = 0;
  private skipped = 0;
  private failed = 0;

  constructor(title: string) {
    logHeader(title);
  }

  record(ok: boolean, message: string) {
    if (ok) {
      this.passed++;
      logSuccess(message);
    } else {
      this.failed++;
      logFailure(message);
    }
  }

  skip(message: string) {
    this.skipped++;
    console.warn(`  SKIP ${message}`);
  }

  finish() {
    logSummary(
      this.passed,
      this.failed,
      Date.now() - this.started,
      this.skipped,
    );
    if (this.failed) process.exitCode = 1;
  }
}
