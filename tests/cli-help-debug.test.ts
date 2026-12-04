// A11Y-R87: `--debug` / A11YGATE_DEBUG=1 is listed in the top-level help and in a subcommand help.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { run } from '@/packages/cli/src/run';
import { blockNetwork } from './network-guard';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const CLI = path.join(repoRoot, 'packages/cli/dist/cli.mjs');

let guard: ReturnType<typeof blockNetwork>;
beforeEach(() => { guard = blockNetwork(); });
afterEach(() => { expect(guard.attempts).toEqual([]); guard.restore(); });

async function helpText(args: string[]): Promise<string> {
  let stdout = '';
  const code = await run(args, { env: {} as NodeJS.ProcessEnv, stdout: chunk => { stdout += chunk; }, stderr: () => {} });
  expect(code).toBe(0);
  return stdout;
}

describe('--debug in --help (A11Y-R87)', () => {
  it.each([[['--help']], [['-h']], [['ci', '--help']], [['doctor', '--help']]])('a11ygate %j lists --debug and A11YGATE_DEBUG=1', async (args) => {
    const text = await helpText(args);
    expect(text).toMatch(/(?<![\w-])--debug(?![\w-])/);
    expect(text).toContain('A11YGATE_DEBUG=1');
    expect(text).toMatch(/stack trace of an unexpected error/);
    expect(text).toMatch(/default:? off/i);
  });

  it('the built bundle lists --debug in the top-level and doctor help', () => {
    expect(existsSync(CLI), 'run npm run cli:build first').toBe(true);
    for (const args of [['--help'], ['doctor', '--help']]) {
      const out = execFileSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' }, timeout: 30_000 });
      expect(out, args.join(' ')).toContain('--debug');
      expect(out, args.join(' ')).toContain('A11YGATE_DEBUG=1');
    }
  }, 60_000);
});
