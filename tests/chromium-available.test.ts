import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);
const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const gatedFiles = ['tests/optional-engines.test.ts', 'tests/report-html-v2.test.ts', 'tests/report-pdf.test.ts'];
// GitHub Actions colours child Vitest output even with FORCE_COLOR=0 (tinyrainbow treats any FORCE_COLOR as "on"),
// so the child also gets NO_COLOR=1 and every assertion runs on ANSI-stripped text.
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const stripAnsi = (text: string): string => text.replace(ANSI, '');

it('strips ANSI colour codes from child Vitest output', () => {
  expect(stripAnsi('\u001b[2m\u001b[90m↓\u001b[39m\u001b[22m tests/a.test.ts\u001b[2m > \u001b[22mcase'))
    .toBe('↓ tests/a.test.ts > case');
  expect(stripAnsi('\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m')).toBe(' FAIL ');
  expect(stripAnsi('plain')).toBe('plain');
});

it.each([false, true])('skips missing Chromium and reports each affected file (GitHub Actions: %s)', async (actions) => {
  const browsersPath = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-no-chromium-'));
  try {
    // PLAYWRIGHT_BROWSERS_PATH points at an empty dir, so the child never finds Chromium,
    // whether or not the parent (local or CI) has it installed.
    const env: NodeJS.ProcessEnv = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath, NO_COLOR: '1', FORCE_COLOR: '0' };
    if (actions) env.GITHUB_ACTIONS = 'true';
    else delete env.GITHUB_ACTIONS;

    // execFile rejects on a nonzero exit, including a browser launch failure.
    const child = await run(process.execPath, [
      vitest, 'run', '--reporter=verbose', ...gatedFiles,
    ], { env, timeout: 15_000 });
    const stdout = stripAnsi(child.stdout);
    const stderr = stripAnsi(child.stderr);

    const messages = gatedFiles.map(file =>
      `A11YGATE: skipping Chromium-only tests in ${file} (Playwright Chromium executable missing). Install with: npx playwright install chromium.`);
    expect(stderr.split('\n').filter(line => line.includes('A11YGATE:')).sort()).toEqual(messages);
    expect(stdout.split('\n').filter(line => line.startsWith('::notice::')).sort())
      .toEqual(actions ? messages.map(message => `::notice::${message}`) : []);
    expect(stdout).toMatch(/^\s*↓ tests\/optional-engines\.test\.ts > .*htmlcs finds a known issue/m);
    expect(stdout).toMatch(/^\s*↓ tests\/report-pdf\.test\.ts > .*is deterministic apart from timestamps/m);
    expect(stdout).toMatch(/\b[1-9]\d* skipped\b/);
    expect(stdout).toMatch(/^\s*✓ tests\/report-pdf\.test\.ts > .*help and errors exit 0 and 2/m);
  } finally {
    await rm(browsersPath, { recursive: true, force: true });
  }
}, 20_000);
