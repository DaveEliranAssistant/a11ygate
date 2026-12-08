import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { blockNetwork } from './network-guard';

const root = realpathSync('.');
const script = 'scripts/go-live-preflight.mjs';

function permissionFlags(version: string, ...readPaths: string[]) {
  const [major, minor] = version.split('.').map(Number);
  const stable = major > 22 || (major === 22 && minor >= 13);
  return [
    stable ? '--permission' : '--experimental-permission',
    ...readPaths.map((path) => `--allow-fs-read=${path}`),
  ];
}

function run(env: Record<string, string> = {}, args: string[] = []) {
  const result = spawnSync(process.execPath, [...args, script], {
    cwd: root,
    env: { NODE_ENV: 'test', ...env },
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (result.error) throw result.error;
  expect(result.stdout).toContain(AUTOMATED_TESTING_DISCLAIMER);
  return result;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([
  ['A11YGATE_CHECKOUT_URL', 'http://checkout.example.test/token'],
  ['A11YGATE_CHECKOUT_URL', 'https://user:password@checkout.example.test/buy'],
  ['A11YGATE_CHECKOUT_URL', 'javascript:alert(1)'],
  ['A11YGATE_PRICING_ENABLED', 'yes'],
])('returns an error for invalid %s (%s) even when the offer is off', (key, value) => {
  const result = run({ [key]: value });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Error: ${key}`);
  expect(result.stdout + result.stderr).not.toContain(value);
});

// A11Y-R99 judge RERUN: the web pages no longer use A11YGATE_PILOT_REQUEST_URL, so an invalid value is a note, not a failure.
it.each([
  'http://forms.example.test/pilot',
  'https://user:password@forms.example.test/pilot',
  'javascript:alert(1)',
  'mailto:?subject=pilot',
  '/relative/path',
])('only notes an invalid A11YGATE_PILOT_REQUEST_URL (%s) and still passes', (value) => {
  for (const flag of ['', '1']) {
    const result = run({ A11YGATE_PRICING_ENABLED: flag, A11YGATE_PILOT_REQUEST_URL: value });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Note: A11YGATE_PILOT_REQUEST_URL');
    expect(result.stderr).toContain('It no longer affects / or /pricing.');
    expect(result.stderr).not.toContain('Error:');
    expect(result.stdout + result.stderr).not.toContain(value);
  }
});

it('still fails on an invalid A11YGATE_CHECKOUT_URL next to an invalid pilot URL', () => {
  const result = run({ A11YGATE_CHECKOUT_URL: 'javascript:alert(1)', A11YGATE_PILOT_REQUEST_URL: '/relative/path' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Error: A11YGATE_CHECKOUT_URL');
  expect(result.stderr).toContain('Note: A11YGATE_PILOT_REQUEST_URL');
  expect(result.stderr).not.toContain('Error: A11YGATE_PILOT_REQUEST_URL');
});

it('describes today’s flag-off state with no shell values', () => {
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('offer hidden');
  expect(result.stdout).toContain('404 (pricing disabled)');
  expect(result.stdout).toContain('invoice on request');
  expect(result.stdout).not.toContain('$');
});

const TIERS_LINE = 'Free; Full report $19 one-time → HTTPS (eliranbardavid.gumroad.com); Pro $9 per month → HTTPS (eliranbardavid.gumroad.com) (USD)';
const OLD_OFFER = /990|per year|\/year|week pilot|Pilot request form|pilot CTA/i;

it('describes the enabled offer as the tiers from config/pricing-tiers.json with the ordinary waitlist', () => {
  const result = run({ A11YGATE_PRICING_ENABLED: '1' });
  expect(result.status).toBe(0);
  expect(result.stdout.split(TIERS_LINE)).toHaveLength(3); // Home offer and /pricing
  expect(result.stdout).toMatch(/Home form\s*│\s*'Waitlist'/);
  expect(result.stdout).not.toMatch(OLD_OFFER);
  expect(result.stdout).toContain('invoice on request');
});

it('accepts a mailto pilot URL without exposing it; the web offer no longer links to it', () => {
  const result = run({
    A11YGATE_PRICING_ENABLED: 'true',
    A11YGATE_PILOT_REQUEST_URL: 'mailto:private@example.test?subject=private-subject',
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(TIERS_LINE);
  expect(result.stdout).not.toContain('mailto');
  expect(result.stdout + result.stderr).not.toContain('private');
});

it.each(['true', 'false'])('describes HTTPS destinations and keeps the quote independent of the %s flag', (flag) => {
  const result = run({
    A11YGATE_PRICING_ENABLED: flag,
    A11YGATE_PILOT_REQUEST_URL: 'https://forms.example.test/private-path?token=private-token',
    A11YGATE_CHECKOUT_URL: 'https://checkout.example.test/private-path?token=private-token',
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Checkout link → HTTPS (checkout.example.test)');
  if (flag === 'true') {
    expect(result.stdout).toContain(TIERS_LINE);
    expect(result.stdout).not.toContain('forms.example.test');
    expect(result.stdout).not.toMatch(OLD_OFFER);
  } else {
    expect(result.stdout).toContain('offer hidden');
    expect(result.stdout).toContain('404 (pricing disabled)');
  }
  expect(result.stdout + result.stderr).not.toContain('private');
});

it.each([
  ['20.19.6', '--experimental-permission'],
  ['22.12.0', '--experimental-permission'],
  ['22.13.0', '--permission'],
  ['24.22.1', '--permission'],
])('uses the documented permission flags on Node %s', (version, flag) => {
  expect(permissionFlags(version, `${root}/*`)).toEqual([flag, `--allow-fs-read=${root}/*`]);
});

it('runs under Node filesystem permissions with read access limited to the repository', () => {
  const result = run({
    A11YGATE_PRICING_ENABLED: '1',
    A11YGATE_PILOT_REQUEST_URL: 'https://forms.example.test/pilot',
    A11YGATE_CHECKOUT_URL: 'https://checkout.example.test/buy',
  }, permissionFlags(process.versions.node, `${root}/*`));
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toContain('ERR_ACCESS_DENIED');
});

it('denies the preflight pricing read when config is outside the allowlist', () => {
  const result = run({}, permissionFlags(process.versions.node, `${root}/scripts/*`, `${root}/lib/*`));
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain('ERR_ACCESS_DENIED');
  expect(result.stderr).toContain('FileSystemRead');
  expect(result.stderr).toContain('pricing-tiers.json');
});

it('makes no network calls with both HTTPS destinations configured', async () => {
  vi.stubEnv('A11YGATE_PRICING_ENABLED', '1');
  vi.stubEnv('A11YGATE_PILOT_REQUEST_URL', 'https://forms.example.test/pilot');
  vi.stubEnv('A11YGATE_CHECKOUT_URL', 'https://checkout.example.test/buy');
  const table = vi.spyOn(console, 'table').mockImplementation(() => {});
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const guard = blockNetwork();
  try {
    // Vite loads the actual script in this process so the network spies apply.
    const entry = '../scripts/go-live-preflight.mjs';
    await import(entry);
    expect(guard.attempts).toEqual([]);
    expect(table).toHaveBeenCalledOnce();
  } finally {
    guard.restore();
    table.mockRestore();
    log.mockRestore();
  }
});

it('lists only implemented env names in the order Eliran should flip them', () => {
  const runbook = readFileSync('docs/pilot/owner-runbook.md', 'utf8');
  const checklist = runbook.split('## Flip the switch\n')[1]?.split('\n## ')[0] ?? '';
  const names = [...checklist.matchAll(/`(A11YGATE_[A-Z_]+)`/g)].map((match) => match[1]);
  const billing = readFileSync('lib/billing-env.mjs', 'utf8');
  expect(names).toEqual([
    'A11YGATE_PILOT_REQUEST_URL',
    'A11YGATE_PRICING_ENABLED',
    'A11YGATE_CHECKOUT_URL',
  ]);
  for (const name of names) expect(billing).toContain(`env.${name}`);
  const steps = checklist.match(/^\d\. \[ \].+$/gm) ?? [];
  expect(steps).toHaveLength(names.length);
  for (const step of steps) {
    expect(step).toContain('npm run go-live:preflight');
  }
});
