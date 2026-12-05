import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TIERS_CONFIG, type TiersConfig } from '@/packages/cli/src/license-config';
import type { LicenseCache } from '@/packages/cli/src/license';

/**
 * Test helpers so no test depends on the shipped `enforcementEnabled` value (A11Y-R99): flipping it in
 * config/pricing-tiers.json must not need a test edit.
 */

/** In-process `run()` tests of gated commands inject this so they test the command, not the license gate. */
export const ENFORCEMENT_OFF: { config: TiersConfig } = { config: { ...TIERS_CONFIG, enforcementEnabled: false } };

/**
 * Tests that spawn the bundled CLI cannot inject a config, so they get a freshly verified Pro license
 * (all tiers) in a private config dir instead: the CLI reads it without any network call when enforcement
 * is on, and ignores it when enforcement is off. Returns the env to merge into the child process env.
 * `dir` must be a directory the caller already cleans up.
 */
export function seedProLicense(dir: string): { XDG_CONFIG_HOME: string } {
  const pro = TIERS_CONFIG.tiers.find(t => t.id === 'pro');
  if (!pro) throw new Error('config/pricing-tiers.json has no pro tier');
  const record: LicenseCache = {
    schemaVersion: 1, key: 'TEST0000-TEST0000-TEST0000-PRO0', productId: pro.gumroadProductId, tier: 'pro',
    verifiedAt: new Date().toISOString(), valid: true, subscription: { cancelledAt: null, failedAt: null, endedAt: null },
  };
  const configHome = path.join(dir, '.a11ygate-test-config');
  mkdirSync(path.join(configHome, 'a11ygate'), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(configHome, 'a11ygate', 'license.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  return { XDG_CONFIG_HOME: configHome };
}
