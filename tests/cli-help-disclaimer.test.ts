import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { run } from '@/packages/cli/src/run';
import { blockNetwork } from './network-guard';

let guard: ReturnType<typeof blockNetwork>;
beforeEach(() => { guard = blockNetwork(); });
afterEach(() => { expect(guard.attempts).toEqual([]); guard.restore(); });

// AC-30: every command's --help must print the exact automated-testing disclaimer.
const invocations: string[][] = [
  ['--help'],
  ['-h'],
  ['ci', '--help'],
  ['init', '--help'],
  ['doctor', '--help'],
  ['doctor', '-h'],
  ['config', '--help'],
  ['baseline', '--help'],
  ['review', '--help'],
  ['report', '--help'],
  ['report', 'pdf', '--help'],
  ['prospect', '--help'],
  ['estimate', '--help'],
  ['export', '--help'],
  ['scan', '--help'],
  ['evidence', '--help'],
  ['outreach', '--help'],
  ['pilot', 'report', '--help'],
  ['trend', '--help'],
  ['license', '--help'],
];

describe('CLI --help disclaimer (AC-30)', () => {
  it('uses the exact disclaimer wording', () => {
    expect(AUTOMATED_TESTING_DISCLAIMER).toBe('Automated testing only. Not a WCAG audit, certification or legal advice.');
  });
  it.each(invocations.map(args => [args.join(' '), args] as const))('a11ygate %s prints the disclaimer', async (_label, args) => {
    let stdout = '';
    let stderr = '';
    const code = await run(args, { env: {} as NodeJS.ProcessEnv, stdout: chunk => { stdout += chunk; }, stderr: chunk => { stderr += chunk; } });
    expect(code, stderr).toBe(0);
    expect(stdout).toContain(AUTOMATED_TESTING_DISCLAIMER);
  });
});

it('lists both authorization flags together in each prospect usage line', async () => {
  let stdout = '';
  const code = await run(['prospect', '--help'], { stdout: chunk => { stdout += chunk; } });
  expect(code).toBe(0);
  const usage = stdout.split('\n').filter(line => /^(Usage: |\s+)a11ygate prospect /.test(line));
  expect(usage).toHaveLength(2);
  for (const line of usage) {
    expect(line).toContain('[--authorized-by <name> --authorization-note <text>]');
  }
});
