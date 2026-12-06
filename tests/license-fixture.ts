import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TIERS_CONFIG, type TiersConfig } from '@/packages/cli/src/license-config';
import type { LicenseCache } from '@/packages/cli/src/license';

/**
 * Test helpers so no test depends on the shipped `enforcementEnabled` value (A11Y-R99): flipping it in
 * config/pricing-tiers.json must not need a test edit.
 */

/** In-process `run()` tests of gated commands inject this so they test the command, not the license gate. */
export const ENFORCEMENT_OFF: { config: TiersConfig } = { config: { ...TIERS_CONFIG, enforcementEnabled: false } };

/** Preload that makes a spawned CLI exit 97 with a loud marker instead of fetching any non-localhost URL. */
export const NO_EXTERNAL_NETWORK_PRELOAD = pathToFileURL(path.resolve(__dirname, '..', 'scripts', 'no-external-network.mjs')).href;

/**
 * Tests that spawn the bundled CLI cannot inject a config, so they get a freshly verified Pro license
 * (all tiers) in a private config dir instead: the CLI reads it without any network call when enforcement
 * is on, and ignores it when enforcement is off. `verifiedAt` must be "now" as the spawned CLI sees it
 * (pass the fixed clock when the child runs with one). Returns the env to merge into the child process env:
 * it also preloads scripts/no-external-network.mjs, so a child that ever tried to verify against Gumroad
 * would exit 97 with A11YGATE_EXTERNAL_NETWORK_BLOCKED instead of reaching the network, and drops
 * A11YGATE_LICENSE_KEY so an outer key can never win over the seeded record.
 * `dir` must be a directory the caller already cleans up.
 */
export function seedProLicense(dir: string, verifiedAt: Date = new Date()): { XDG_CONFIG_HOME: string; NODE_OPTIONS: string; A11YGATE_LICENSE_KEY: string } {
  const pro = TIERS_CONFIG.tiers.find(t => t.id === 'pro');
  if (!pro) throw new Error('config/pricing-tiers.json has no pro tier');
  const record: LicenseCache = {
    schemaVersion: 1, key: 'TEST0000-TEST0000-TEST0000-PRO0', productId: pro.gumroadProductId, tier: 'pro',
    verifiedAt: verifiedAt.toISOString(), valid: true, subscription: { cancelledAt: null, failedAt: null, endedAt: null },
  };
  const configHome = path.join(dir, '.a11ygate-test-config');
  mkdirSync(path.join(configHome, 'a11ygate'), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(configHome, 'a11ygate', 'license.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  const nodeOptions = [process.env.NODE_OPTIONS, `--import=${NO_EXTERNAL_NETWORK_PRELOAD}`].filter(Boolean).join(' ');
  return { XDG_CONFIG_HOME: configHome, NODE_OPTIONS: nodeOptions, A11YGATE_LICENSE_KEY: '' };
}

/** Enforcement ON with test product ids (never the shipped ones), for in-process "what if enforcement were on" checks. */
export const ENFORCEMENT_ON_TEST_CONFIG: TiersConfig = {
  ...TIERS_CONFIG,
  enforcementEnabled: true,
  tiers: TIERS_CONFIG.tiers.map(t => ({ ...t, gumroadProductId: `test-product-${t.id}`, checkoutUrl: `https://seller.example/l/${t.id}` })),
};

/**
 * Runs a CI template's CLI argv in-process through `run()` with enforcement ON (test config), either with no
 * license at all (`licensed: false`) or with a fresh Pro record (`licensed: true`). A fetch is never allowed.
 */
export async function runWithEnforcementOn(argv: readonly string[], cwd: string, configHome: string, licensed: boolean): Promise<{ code: number; stdout: string; stderr: string }> {
  const { run } = await import('@/packages/cli/src/run');
  if (licensed) {
    const pro = ENFORCEMENT_ON_TEST_CONFIG.tiers.find(t => t.id === 'pro')!;
    const record: LicenseCache = {
      schemaVersion: 1, key: 'TEST0000-TEST0000-TEST0000-PRO0', productId: pro.gumroadProductId, tier: 'pro',
      verifiedAt: new Date().toISOString(), valid: true, subscription: { cancelledAt: null, failedAt: null, endedAt: null },
    };
    mkdirSync(path.join(configHome, 'a11ygate'), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(configHome, 'a11ygate', 'license.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  }
  let stdout = '';
  let stderr = '';
  const code = await run(argv, {
    cwd, env: { XDG_CONFIG_HOME: configHome, NODE_ENV: 'test' } as NodeJS.ProcessEnv,
    stdout: c => { stdout += c; }, stderr: c => { stderr += c; },
    license: { config: ENFORCEMENT_ON_TEST_CONFIG, fetch: (async () => { throw new Error('no license verify expected'); }) as typeof fetch },
  });
  return { code, stdout, stderr };
}
