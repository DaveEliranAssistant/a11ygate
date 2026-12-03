import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const reported = new Set<string>();

export function chromiumAvailable(testFileUrl: string): boolean {
  try {
    if (existsSync(chromium.executablePath())) return true;
  } catch {
    // An unresolved executable path has the same effect as a missing binary.
  }

  const file = path.relative(process.cwd(), fileURLToPath(testFileUrl)).split(path.sep).join('/');
  if (!reported.has(file)) {
    reported.add(file);
    const message = `A11YGATE: skipping Chromium-only tests in ${file} (Playwright Chromium executable missing). Install with: npx playwright install chromium.`;
    process.stderr.write(`${message}\n`);
    if (process.env.GITHUB_ACTIONS !== undefined) {
      process.stdout.write(`::notice::${message}\n`);
    }
  }
  return false;
}
