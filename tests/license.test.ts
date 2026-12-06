import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { parsePricingFlag } from '@/lib/billing-env.mjs';
import { displayTiers } from '@/lib/paid-tiers';
import { PaidTiers } from '@/components/PaidTiers';
import { checkEntitlement, gatedFeature } from '@/packages/cli/src/entitlements';
import {
  licenseCacheFile, maskKey, readLicenseCache, resolveLicense, runLicense, subscriptionActive, verifyLicense, writeLicenseCache, type LicenseCache,
} from '@/packages/cli/src/license';
import { GUMROAD_VERIFY_URL, TIERS_CONFIG, isConfigured, isEnforced, type TiersConfig } from '@/packages/cli/src/license-config';
import { helpText } from '@/packages/cli/src/help';
import { run } from '@/packages/cli/src/run';
import { blockNetwork } from './network-guard';
import { NO_EXTERNAL_NETWORK_PRELOAD, seedProLicense } from './license-fixture';
import { spawnSync } from 'node:child_process';

/** Explicit test config with enforcement switched on (the shipped config keeps it off). */
const LIVE: TiersConfig = {
  currency: 'USD',
  enforcementEnabled: true,
  tiers: TIERS_CONFIG.tiers.map(t => ({ ...t, gumroadProductId: `prod-${t.id}`, checkoutUrl: `https://seller.example/l/${t.id}` })),
};

/** The pre-fill placeholders, injected explicitly now that the shipped config has the real products. */
const PLACEHOLDERS: TiersConfig = {
  currency: 'USD',
  enforcementEnabled: true,
  tiers: [
    { ...TIERS_CONFIG.tiers[0]!, gumroadProductId: 'REPLACE_WITH_GUMROAD_PRODUCT_ID_REPORT', checkoutUrl: 'https://REPLACE_ME.gumroad.com/l/REPLACE_REPORT' },
    { ...TIERS_CONFIG.tiers[1]!, gumroadProductId: 'REPLACE_WITH_GUMROAD_PRODUCT_ID_PRO', checkoutUrl: 'https://REPLACE_ME.gumroad.com/l/REPLACE_PRO' },
  ],
};

const REPORT_KEY = 'AAAA1111-BBBB2222-CCCC3333-REPT';
const PRO_KEY = 'AAAA1111-BBBB2222-CCCC3333-PROK';
const NOW = new Date('2026-12-05T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

type Call = { url: string; params: URLSearchParams };
type Purchase = Record<string, unknown>;

/** Fake Gumroad: `keys` maps product id -> key -> purchase (undefined = unknown key). */
function gumroad(keys: Record<string, Record<string, Purchase>>, calls: Call[] = [], mode: 'ok' | 'network' | '5xx' | 'timeout' = 'ok'): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const params = new URLSearchParams(String(init?.body));
    calls.push({ url: String(url), params });
    if (mode === 'network') throw new TypeError('fetch failed');
    if (mode === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    if (mode === '5xx') return new Response('bad gateway', { status: 502 });
    const purchase = keys[params.get('product_id') ?? '']?.[params.get('license_key') ?? ''];
    if (!purchase) return Response.json({ success: false, message: 'That license does not exist for the provided product.' }, { status: 404 });
    return Response.json({ success: true, uses: 0, purchase: { refunded: false, chargebacked: false, ...purchase } });
  }) as typeof fetch;
}

const SELLER = gumroad({ 'prod-report': { [REPORT_KEY]: {} }, 'prod-pro': { [PRO_KEY]: { subscription_cancelled_at: null } } });

let dir: string;
let env: NodeJS.ProcessEnv;
let guard: ReturnType<typeof blockNetwork>;
beforeEach(async () => {
  guard = blockNetwork();
  dir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-license-'));
  env = { XDG_CONFIG_HOME: dir } as unknown as NodeJS.ProcessEnv;
});
afterEach(async () => {
  expect(guard.attempts).toEqual([]);
  guard.restore();
  await rm(dir, { recursive: true, force: true });
});

function cli(argv: string[], options: { fetch?: typeof fetch; config?: TiersConfig; now?: Date; env?: NodeJS.ProcessEnv } = {}) {
  let stdout = '';
  let stderr = '';
  const done = run(argv, {
    cwd: dir,
    env: options.env ?? env,
    now: () => options.now ?? NOW,
    stdout: c => { stdout += c; },
    stderr: c => { stderr += c; },
    license: { fetch: options.fetch ?? SELLER, config: options.config ?? LIVE },
  });
  return done.then(code => ({ code, stdout, stderr }));
}

const cacheRecord = (over: Partial<LicenseCache> = {}): LicenseCache => ({
  schemaVersion: 1, key: REPORT_KEY, productId: 'prod-report', tier: 'report', verifiedAt: NOW.toISOString(), valid: true,
  subscription: { cancelledAt: null, failedAt: null, endedAt: null }, ...over,
});

describe('shipped config shape (A11Y-R99)', () => {
  // Values are read FROM config/pricing-tiers.json; flipping enforcementEnabled or replacing the products
  // must not need a test edit. Tests that depend on enforcement inject their own config.
  it('each tier has a real product id, an https checkout URL and the approved price', () => {
    expect(TIERS_CONFIG.currency).toBe('USD');
    expect(TIERS_CONFIG.tiers.map(t => [t.id, t.priceUsd, t.billing])).toEqual([
      ['report', 19, 'one-time'],
      ['pro', 9, 'monthly'],
    ]);
    for (const tier of TIERS_CONFIG.tiers) {
      expect(tier.gumroadProductId.trim(), tier.id).not.toBe('');
      expect(tier.gumroadProductId, tier.id).not.toMatch(/REPLACE/i);
      expect(new URL(tier.checkoutUrl).protocol, tier.id).toBe('https:');
      expect(tier.checkoutUrl, tier.id).not.toMatch(/REPLACE/i);
    }
    expect(typeof TIERS_CONFIG.enforcementEnabled).toBe('boolean');
    expect(isConfigured()).toBe(true);
    expect(isEnforced()).toBe(TIERS_CONFIG.enforcementEnabled === true);
  });

  it('enforcement needs real ids AND enforcementEnabled === true', () => {
    expect(isEnforced(LIVE)).toBe(true);
    expect(isEnforced({ ...LIVE, enforcementEnabled: false })).toBe(false);
    // Only the boolean true switches it on (a string or a missing field keeps it off).
    expect(isEnforced({ ...LIVE, enforcementEnabled: 'true' as unknown as boolean })).toBe(false);
    const missing: Partial<TiersConfig> = { ...LIVE };
    delete missing.enforcementEnabled;
    expect(isEnforced(missing as TiersConfig)).toBe(false);
    expect(isEnforced({ ...TIERS_CONFIG, enforcementEnabled: true })).toBe(true);
  });

  it('real ids with enforcementEnabled=false: every gated command stays free, no license lookup', async () => {
    const calls: Call[] = [];
    for (const argv of [['report', 'pdf', 'x.json'], ['evidence', 'pack'], ['ci', '--projects', 'p.yml'], ['trend', 'packs']]) {
      expect(await checkEntitlement(argv, { env, config: { ...TIERS_CONFIG, enforcementEnabled: false }, fetch: gumroad({}, calls) }), argv.join(' ')).toEqual({ allowed: true });
      expect(await checkEntitlement(argv, { env, config: { ...LIVE, enforcementEnabled: false }, fetch: gumroad({}, calls) })).toEqual({ allowed: true });
    }
    const result = await cli(['report', 'pdf', path.join(dir, 'missing.json')], { config: { ...TIERS_CONFIG, enforcementEnabled: false }, fetch: gumroad({}, calls) });
    expect(result.stderr).not.toContain('license activate');
    expect(calls).toEqual([]);
  });

  it('license activate works before enforcement is on, so the owner can verify one real key', async () => {
    const calls: Call[] = [];
    const off = { ...LIVE, enforcementEnabled: false };
    const result = await cli(['license', 'activate', REPORT_KEY], { config: off, fetch: gumroad({ 'prod-report': { [REPORT_KEY]: {} } }, calls) });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Activated Full report license ****REPT.');
    expect(calls).toHaveLength(1);
    const status = await cli(['license', 'status'], { config: off });
    expect(status.stdout).toContain('Enforcement: off (enforcementEnabled is false');
    expect((await cli(['license', 'status'])).stdout).toContain('Enforcement: on');
  });
});

describe('config placeholders (A11Y-R99)', () => {
  it('placeholders keep enforcement disabled even with enforcementEnabled=true', () => {
    expect(isConfigured(PLACEHOLDERS)).toBe(false);
    expect(isEnforced(PLACEHOLDERS)).toBe(false);
    expect(isConfigured(LIVE)).toBe(true);
    expect(isEnforced({ ...LIVE, tiers: [LIVE.tiers[0]!, PLACEHOLDERS.tiers[1]!] })).toBe(false);
  });

  it('placeholder config: gated commands pass straight through without any license lookup', async () => {
    const calls: Call[] = [];
    expect(await checkEntitlement(['report', 'pdf', 'x.json'], { env, config: PLACEHOLDERS, fetch: gumroad({}, calls) })).toEqual({ allowed: true });
    expect(await checkEntitlement(['trend', 'packs'], { env, config: PLACEHOLDERS, fetch: gumroad({}, calls) })).toEqual({ allowed: true });
    expect(calls).toEqual([]);
    const result = await cli(['trend', path.join(dir, 'missing')], { config: PLACEHOLDERS, fetch: gumroad({}, calls) });
    expect(result.stderr).not.toContain('license activate');
    expect(calls).toEqual([]);
  });

  it('license activate with placeholder config stores nothing and makes no request', async () => {
    const calls: Call[] = [];
    const result = await cli(['license', 'activate', REPORT_KEY], { config: PLACEHOLDERS, fetch: gumroad({}, calls) });
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('every command is free');
    expect(calls).toEqual([]);
    expect(await readLicenseCache({ env })).toBeUndefined();
  });
});

describe('Gumroad verification', () => {
  it('valid report key: posts product_id, license_key and increment_uses_count=false', async () => {
    const calls: Call[] = [];
    const result = await verifyLicense(REPORT_KEY, { fetch: gumroad({ 'prod-report': { [REPORT_KEY]: {} } }, calls), config: LIVE });
    expect(result).toMatchObject({ kind: 'ok', tier: 'report', productId: 'prod-report' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(GUMROAD_VERIFY_URL);
    expect(Object.fromEntries(calls[0]!.params)).toEqual({ product_id: 'prod-report', license_key: REPORT_KEY, increment_uses_count: 'false' });
  });

  it('valid pro key: report product first, then pro', async () => {
    const calls: Call[] = [];
    const result = await verifyLicense(PRO_KEY, { fetch: gumroad({ 'prod-pro': { [PRO_KEY]: {} } }, calls), config: LIVE });
    expect(result).toMatchObject({ kind: 'ok', tier: 'pro', productId: 'prod-pro' });
    expect(calls.map(c => c.params.get('product_id'))).toEqual(['prod-report', 'prod-pro']);
  });

  it.each([
    ['refunded', { refunded: true }, 'refunded'],
    ['chargebacked', { chargebacked: true }, 'charged back'],
  ])('%s purchase is invalid', async (_label, purchase, reason) => {
    const result = await verifyLicense(REPORT_KEY, { fetch: gumroad({ 'prod-report': { [REPORT_KEY]: purchase } }), config: LIVE });
    expect(result).toEqual({ kind: 'invalid', reason: expect.stringContaining(reason) });
  });

  it('unknown key is invalid', async () => {
    expect(await verifyLicense('NOPE-NOPE-NOPE', { fetch: SELLER, config: LIVE })).toMatchObject({ kind: 'invalid', reason: expect.stringContaining('does not exist') });
  });

  it.each(['network', '5xx', 'timeout'] as const)('%s is unavailable, never invalid', async (mode) => {
    expect(await verifyLicense(REPORT_KEY, { fetch: gumroad({}, [], mode), config: LIVE })).toMatchObject({ kind: 'unavailable' });
  });

  it('subscription state: failed is inactive at once; ended_at past is inactive; cancelled keeps the paid period', () => {
    const base = { cancelledAt: null, failedAt: null, endedAt: null };
    expect(subscriptionActive(base, NOW)).toBe(true);
    expect(subscriptionActive({ ...base, failedAt: '2026-12-01T00:00:00Z' }, NOW)).toBe(false);
    expect(subscriptionActive({ ...base, endedAt: '2026-12-01T00:00:00Z' }, NOW)).toBe(false);
    // Cancelled with a future ended_at: active until ended_at.
    expect(subscriptionActive({ ...base, cancelledAt: '2026-11-20T00:00:00Z', endedAt: '2026-12-20T00:00:00Z' }, NOW)).toBe(true);
    expect(subscriptionActive({ ...base, cancelledAt: '2026-11-20T00:00:00Z', endedAt: '2026-12-20T00:00:00Z' }, new Date('2026-12-20T00:00:01Z'))).toBe(false);
    // Cancelled in the past without ended_at: active until cancelled_at + 35 days (was: cut off at once).
    expect(subscriptionActive({ ...base, cancelledAt: '2026-12-01T00:00:00Z' }, NOW)).toBe(true);
    expect(subscriptionActive({ ...base, cancelledAt: '2026-11-01T00:00:00Z' }, new Date('2026-12-05T23:59:59Z'))).toBe(true);
    expect(subscriptionActive({ ...base, cancelledAt: '2026-11-01T00:00:00Z' }, new Date('2026-12-06T00:00:00Z'))).toBe(false);
    expect(subscriptionActive({ ...base, cancelledAt: '2026-12-20T00:00:00Z' }, NOW)).toBe(true);
    // failed_at wins over a recent cancellation; unparseable dates are inactive.
    expect(subscriptionActive({ ...base, cancelledAt: '2026-12-01T00:00:00Z', failedAt: '2026-12-02T00:00:00Z' }, NOW)).toBe(false);
    expect(subscriptionActive({ ...base, cancelledAt: 'not a date' }, NOW)).toBe(false);
  });

  it('a refund on one product wins over an outage (503) on the other product', async () => {
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const product = new URLSearchParams(String(init?.body)).get('product_id');
      return product === 'prod-report'
        ? Response.json({ success: true, purchase: { refunded: true } })
        : new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    expect(await verifyLicense(REPORT_KEY, { fetch: fetchImpl, config: LIVE })).toEqual({ kind: 'invalid', reason: 'this purchase was refunded' });
    // Same with the outage first (report 503, pro chargeback).
    const reversed = (async (_url: string | URL | Request, init?: RequestInit) => {
      const product = new URLSearchParams(String(init?.body)).get('product_id');
      return product === 'prod-pro'
        ? Response.json({ success: true, purchase: { chargebacked: true } })
        : new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    expect(await verifyLicense(PRO_KEY, { fetch: reversed, config: LIVE })).toEqual({ kind: 'invalid', reason: 'this purchase was charged back' });
    // A previously valid cache is cleared by the definitive answer, not kept through offline grace.
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const result = await resolveLicense({ env, config: LIVE, fetch: fetchImpl, now: () => NOW });
    expect(result).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('refunded') });
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: false, invalidReason: 'this purchase was refunded' });
  });

  it('"unknown key" on one product plus an outage on the other stays unavailable', async () => {
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const product = new URLSearchParams(String(init?.body)).get('product_id');
      return product === 'prod-report'
        ? Response.json({ success: false }, { status: 404 })
        : new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    expect(await verifyLicense(PRO_KEY, { fetch: fetchImpl, config: LIVE })).toMatchObject({ kind: 'unavailable' });
  });

  it('cached report key: report product HTTP 404 + pro product 503 revokes at once (no grace) and clears the cache', async () => {
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const product = new URLSearchParams(String(init?.body)).get('product_id');
      return product === 'prod-report'
        ? Response.json({ success: false, message: 'That license does not exist for the provided product.' }, { status: 404 })
        : new Response('unavailable', { status: 503 });
    }) as typeof fetch;
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const result = await resolveLicense({ env, config: LIVE, fetch: fetchImpl, now: () => NOW });
    expect(result).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('does not exist') });
    expect(result).not.toHaveProperty('offline');
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: false });
    // Also through the CLI gate and with success:false on HTTP 200 / other hard 4xx codes.
    for (const status of [400, 401, 403]) {
      await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
      const hard = (async (_url: string | URL | Request, init?: RequestInit) => new URLSearchParams(String(init?.body)).get('product_id') === 'prod-report'
        ? new Response('{}', { status }) : new Response('down', { status: 503 })) as typeof fetch;
      const blocked = await cli(['report', 'pdf', 'scan.json'], { fetch: hard });
      expect(blocked.code, String(status)).toBe(2);
      expect(blocked.stderr).toContain('needs the Full report tier');
      expect(await readLicenseCache({ env })).toMatchObject({ valid: false });
    }
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const soft = (async (_url: string | URL | Request, init?: RequestInit) => new URLSearchParams(String(init?.body)).get('product_id') === 'prod-report'
      ? Response.json({ success: false }) : new Response('down', { status: 503 })) as typeof fetch;
    expect(await resolveLicense({ env, config: LIVE, fetch: soft, now: () => NOW })).toMatchObject({ kind: 'not-entitled' });
  });

  it('cached pro key: pro product 404 + report product network error revokes at once', async () => {
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      if (new URLSearchParams(String(init?.body)).get('product_id') === 'prod-report') throw new TypeError('fetch failed');
      return Response.json({ success: false }, { status: 404 });
    }) as typeof fetch;
    await writeLicenseCache(cacheRecord({ key: PRO_KEY, tier: 'pro', productId: 'prod-pro', verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    expect(await resolveLicense({ env, config: LIVE, fetch: fetchImpl, now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('does not exist') });
    expect(await readLicenseCache({ env })).toMatchObject({ key: PRO_KEY, valid: false });
  });

  it.each([
    ['{"success":true} without purchase', () => Response.json({ success: true })],
    ['{"success":true,"purchase":null}', () => Response.json({ success: true, purchase: null })],
    ['JSON null', () => Response.json(null)],
    ['JSON array', () => Response.json([])],
    ['JSON string', () => Response.json('ok')],
    ['no success field', () => Response.json({ purchase: {} })],
    ['unreadable body', () => new Response('<html>', { status: 200 })],
  ])('malformed answer (%s) never grants access and never throws', async (_label, answer) => {
    const fetchImpl = (async () => answer()) as typeof fetch;
    await expect(verifyLicense(REPORT_KEY, { fetch: fetchImpl, config: LIVE })).resolves.toMatchObject({ kind: 'unavailable' });
    // Never verified: not entitled. Fresh (< 7 days) cache: offline grace applies.
    expect(await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY }, config: LIVE, fetch: fetchImpl, now: () => NOW })).toMatchObject({ kind: 'not-entitled' });
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    expect(await resolveLicense({ env, config: LIVE, fetch: fetchImpl, now: () => NOW })).toMatchObject({ kind: 'entitled', offline: true });
    // activate does not store anything and exits 2.
    await writeFile(licenseCacheFile({ env }), '');
    const activate = await cli(['license', 'activate', REPORT_KEY], { fetch: fetchImpl });
    expect(activate.code).toBe(2);
    expect(activate.stderr).toContain('Try again later');
    expect(await readLicenseCache({ env })).toBeUndefined();
  });
});

describe('a11ygate license', () => {
  it('activate stores a 0600 cache under XDG_CONFIG_HOME and masks the key', async () => {
    const result = await cli(['license', 'activate', REPORT_KEY]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Activated Full report license ****REPT.');
    expect(`${result.stdout}${result.stderr}`).not.toContain(REPORT_KEY);
    const file = path.join(dir, 'a11ygate', 'license.json');
    expect(licenseCacheFile({ env })).toBe(file);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ key: REPORT_KEY, productId: 'prod-report', tier: 'report', verifiedAt: NOW.toISOString(), valid: true });
  });

  it('activate pro, status, deactivate', async () => {
    expect((await cli(['license', 'activate', PRO_KEY])).stdout).toContain('Activated Pro license ****PROK.');
    const status = await cli(['license', 'status']);
    expect(status.stdout).toContain('Tier: Pro');
    expect(status.stdout).toContain('Subscription: active');
    expect(status.stdout).not.toContain(PRO_KEY);
    expect((await cli(['license', 'deactivate'])).stdout).toContain('Removed the stored license');
    expect(await readLicenseCache({ env })).toBeUndefined();
    expect((await cli(['license', 'status'])).stdout).toContain('License: none');
  });

  it('activate refuses refunded keys and stores nothing', async () => {
    const result = await cli(['license', 'activate', REPORT_KEY], { fetch: gumroad({ 'prod-report': { [REPORT_KEY]: { refunded: true } } }) });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('refunded');
    expect(await readLicenseCache({ env })).toBeUndefined();
  });

  it('reactivating a now-refunded key overwrites its previously valid cache', async () => {
    expect((await cli(['license', 'activate', REPORT_KEY])).code).toBe(0);
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: true });
    const later = new Date(NOW.getTime() + 60 * 1000);
    const result = await cli(['license', 'activate', REPORT_KEY], { fetch: gumroad({ 'prod-report': { [REPORT_KEY]: { refunded: true } } }), now: later });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('refunded');
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: false, invalidReason: 'this purchase was refunded' });
    // Within the 24 h TTL the gate must not honour the old valid record.
    const blocked = await cli(['report', 'pdf', 'scan.json'], { now: later });
    expect(blocked.code).toBe(2);
    expect(blocked.stderr).toContain('refunded');
  });

  it('activate, status and deactivate output always ends with the disclaimer (success and failure)', async () => {
    const last = (text: string) => text.trimEnd().split('\n').at(-1);
    const outputs = [
      await cli(['license', 'activate', REPORT_KEY]),
      await cli(['license', 'status']),
      await cli(['license', 'deactivate']),
      await cli(['license', 'deactivate']),
      await cli(['license', 'status']),
    ];
    for (const result of outputs) {
      expect(result.code).toBe(0);
      expect(last(result.stdout)).toBe(AUTOMATED_TESTING_DISCLAIMER);
    }
    const failures = [
      await cli(['license', 'activate', 'NOPE-NOPE-NOPE-NOPE']),
      await cli(['license', 'activate', REPORT_KEY], { fetch: gumroad({}, [], 'network') }),
      await cli(['license', 'activate']),
      await cli(['license', 'bogus']),
    ];
    for (const result of failures) {
      expect(result.code).toBe(2);
      expect(last(result.stderr)).toBe(AUTOMATED_TESTING_DISCLAIMER);
    }
    const placeholder = await cli(['license', 'activate', REPORT_KEY], { config: PLACEHOLDERS });
    expect(last(placeholder.stdout)).toBe(AUTOMATED_TESTING_DISCLAIMER);
    const envOnly = await cli(['license', 'status'], { env: { ...env, A11YGATE_LICENSE_KEY: PRO_KEY } });
    expect(last(envOnly.stdout)).toBe(AUTOMATED_TESTING_DISCLAIMER);
  });

  it('a pasted key without a subcommand (or any unknown subcommand) is never echoed', async () => {
    for (const argv of [['license', 'ABCDEF-1234'], ['license', 'ABCDEF-1234', 'extra'], ['license', 'Activate', 'ABCDEF-1234'], ['license', 'xABCDEF-1234y']]) {
      const result = await cli(argv);
      expect(result.code, argv.join(' ')).toBe(2);
      const output = result.stdout + result.stderr;
      expect(output).not.toContain('ABCDEF-1234');
      expect(output).not.toContain('1234');
      expect(result.stderr).toContain('a11ygate license activate <key>');
      expect(result.stderr.trimEnd().split('\n').at(-1)).toBe(AUTOMATED_TESTING_DISCLAIMER);
    }
  });

  it('key masking never reveals more than four characters', () => {
    expect(maskKey(REPORT_KEY)).toBe('****REPT');
    expect(maskKey('short')).toBe('****');
  });

  it('config dir respects APPDATA on Windows and HOME otherwise', () => {
    expect(licenseCacheFile({ env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } as unknown as NodeJS.ProcessEnv, platform: 'win32' })).toContain(path.join('a11ygate', 'license.json'));
    expect(licenseCacheFile({ env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } as unknown as NodeJS.ProcessEnv, platform: 'win32' }).startsWith('C:\\Users\\u\\AppData\\Roaming')).toBe(true);
    expect(licenseCacheFile({ env: { HOME: '/home/u' } as unknown as NodeJS.ProcessEnv, platform: 'linux' })).toBe(path.join('/home/u', '.config', 'a11ygate', 'license.json'));
  });

  it('a corrupt cache file reads as no license', async () => {
    await mkdir(path.join(dir, 'a11ygate'), { recursive: true });
    await writeFile(path.join(dir, 'a11ygate', 'license.json'), '{not json');
    expect(await readLicenseCache({ env })).toBeUndefined();
    expect(await resolveLicense({ env, config: LIVE, fetch: SELLER })).toEqual({ kind: 'none' });
    const blocked = await cli(['report', 'pdf', 'scan.json']);
    expect(blocked.code).toBe(2);
    expect(blocked.stderr).toContain('No license is active');
  });
});

describe('resolveLicense cache, grace and precedence', () => {
  it('uses a cache younger than 24 h without a request', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000).toISOString() }), { env });
    const calls: Call[] = [];
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}, calls), now: () => NOW })).toMatchObject({ kind: 'entitled', tier: 'report' });
    expect(calls).toEqual([]);
  });

  it('network error with a fresh (< 7 days) cache: grace', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 3 * DAY).toISOString() }), { env });
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}, [], 'network'), now: () => NOW })).toMatchObject({ kind: 'entitled', tier: 'report', offline: true });
  });

  it('network error with a stale (> 7 days) cache: not entitled', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 8 * DAY).toISOString() }), { env });
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}, [], 'network'), now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('older than 7 days') });
  });

  it('5xx with a stale cache is not entitled; 5xx with a fresh cache is grace', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}, [], '5xx'), now: () => NOW })).toMatchObject({ kind: 'entitled', offline: true });
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 10 * DAY).toISOString() }), { env });
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}, [], '5xx'), now: () => NOW })).toMatchObject({ kind: 'not-entitled' });
  });

  it('a hard 4xx (refunded) invalidates an expired cache immediately', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const result = await resolveLicense({ env, config: LIVE, fetch: gumroad({ 'prod-report': { [REPORT_KEY]: { refunded: true } } }), now: () => NOW });
    expect(result).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('refunded') });
    expect(await readLicenseCache({ env })).toMatchObject({ valid: false });
  });

  it('after a failed refresh the grace cache is used without another request for 24 h, then retried once', async () => {
    // Spec: re-verify at most once per 24 h. (The previous assertion expected a retry after 1 h, which was the defect.)
    const verifiedAt = new Date(NOW.getTime() - 2 * DAY).toISOString();
    await writeLicenseCache(cacheRecord({ verifiedAt }), { env });
    const calls: Call[] = [];
    const down = gumroad({}, calls, '5xx');
    expect(await resolveLicense({ env, config: LIVE, fetch: down, now: () => NOW })).toMatchObject({ kind: 'entitled', offline: true });
    expect(calls.length).toBeGreaterThan(0);
    expect(await readLicenseCache({ env })).toMatchObject({ lastAttemptAt: NOW.toISOString(), verifiedAt });
    // +1 h, +12 h, +23 h 59 min: zero network calls, still entitled through grace.
    for (const offset of [60 * 60 * 1000, 12 * 60 * 60 * 1000, DAY - 60 * 1000]) {
      calls.length = 0;
      const at = new Date(NOW.getTime() + offset);
      expect(await resolveLicense({ env, config: LIVE, fetch: down, now: () => at })).toMatchObject({ kind: 'entitled', offline: true });
      expect(calls, `offset ${offset}`).toEqual([]);
    }
    // Same through the CLI gate.
    const viaCli = await cli(['report', 'pdf', '--out', 'x.pdf', 'missing.json'], { fetch: down, now: new Date(NOW.getTime() + 60 * 60 * 1000) });
    expect(viaCli.stderr).not.toContain('needs the');
    expect(calls).toEqual([]);
    // At +24 h the server is asked again (exactly one request); a recovered server clears lastAttemptAt.
    const later = new Date(NOW.getTime() + DAY);
    const upCalls: Call[] = [];
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({ 'prod-report': { [REPORT_KEY]: {} } }, upCalls), now: () => later })).toMatchObject({ kind: 'entitled', tier: 'report' });
    expect(upCalls.length).toBe(1);
    const refreshed = await readLicenseCache({ env });
    expect(refreshed?.verifiedAt).toBe(later.toISOString());
    expect(refreshed?.lastAttemptAt).toBeUndefined();
  });

  it('after the grace expired, a failed refresh is also retried at most once per 24 h (not entitled meanwhile)', async () => {
    const verifiedAt = new Date(NOW.getTime() - 10 * DAY).toISOString();
    await writeLicenseCache(cacheRecord({ verifiedAt }), { env });
    const calls: Call[] = [];
    const down = gumroad({}, calls, 'network');
    expect(await resolveLicense({ env, config: LIVE, fetch: down, now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('older than 7 days') });
    expect(calls.length).toBeGreaterThan(0);
    expect(await readLicenseCache({ env })).toMatchObject({ lastAttemptAt: NOW.toISOString(), verifiedAt });
    for (const offset of [60 * 60 * 1000, 12 * 60 * 60 * 1000, DAY - 60 * 1000]) {
      calls.length = 0;
      const at = new Date(NOW.getTime() + offset);
      expect(await resolveLicense({ env, config: LIVE, fetch: down, now: () => at })).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('older than 7 days') });
      expect(calls, `offset ${offset}`).toEqual([]);
    }
    const blocked = await cli(['report', 'pdf', 'scan.json'], { fetch: down, now: new Date(NOW.getTime() + 60 * 60 * 1000) });
    expect(blocked.code).toBe(2);
    expect(blocked.stderr).toContain('license server was unavailable at the last check');
    expect(calls).toEqual([]);
    // At +24 h exactly one request (the report product answers, so the pro product is not asked).
    const upCalls: Call[] = [];
    const later = new Date(NOW.getTime() + DAY);
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({ 'prod-report': { [REPORT_KEY]: {} } }, upCalls), now: () => later })).toMatchObject({ kind: 'entitled', tier: 'report' });
    expect(upCalls.length).toBe(1);
    // An explicit activate always verifies, even inside the backoff.
    await writeLicenseCache(cacheRecord({ verifiedAt, lastAttemptAt: NOW.toISOString() }), { env });
    const activateCalls: Call[] = [];
    const activated = await cli(['license', 'activate', REPORT_KEY], { fetch: gumroad({ 'prod-report': { [REPORT_KEY]: {} } }, activateCalls), now: new Date(NOW.getTime() + 60 * 60 * 1000) });
    expect(activated.code).toBe(0);
    expect(activateCalls).toHaveLength(1);
  });

  it('network error and never verified: not entitled with a clear reason', async () => {
    const result = await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY }, config: LIVE, fetch: gumroad({}, [], 'network'), now: () => NOW });
    expect(result).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('never been verified') });
  });

  it('A11YGATE_LICENSE_KEY wins over the stored key', async () => {
    await writeLicenseCache(cacheRecord(), { env });
    const calls: Call[] = [];
    const result = await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: PRO_KEY }, config: LIVE, fetch: gumroad({ 'prod-pro': { [PRO_KEY]: {} } }, calls), now: () => NOW });
    expect(result).toMatchObject({ kind: 'entitled', tier: 'pro', source: 'env' });
    expect(calls.map(c => c.params.get('license_key'))).toContain(PRO_KEY);
    // The stored report license is left as it was.
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY });
    const status = await cli(['license', 'status'], { env: { ...env, A11YGATE_LICENSE_KEY: PRO_KEY } });
    expect(status.stdout).toContain('****PROK (A11YGATE_LICENSE_KEY)');
  });

  it('cancelled or failed Pro subscription is not entitled', async () => {
    for (const purchase of [{ subscription_cancelled_at: '2026-11-01T00:00:00Z', subscription_ended_at: '2026-12-01T00:00:00Z' }, { subscription_failed_at: '2026-12-01T00:00:00Z' }]) {
      const result = await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: PRO_KEY }, config: LIVE, fetch: gumroad({ 'prod-pro': { [PRO_KEY]: purchase } }), now: () => NOW });
      expect(result).toMatchObject({ kind: 'not-entitled', reason: expect.stringContaining('subscription') });
    }
  });
});

describe('resolveLicense never overwrites a newer cache state (A11Y-R99)', () => {
  /** A fake Gumroad whose answer is held until `release` is called. */
  const heldGumroadNow = (answer: () => Response) => (async () => answer()) as unknown as typeof fetch;

  function heldGumroad(answer: () => Response) {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let started!: () => void;
    const inFlight = new Promise<void>(resolve => { started = resolve; });
    const calls: Call[] = [];
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), params: new URLSearchParams(String(init?.body)) });
      started();
      await gate;
      return answer();
    }) as typeof fetch;
    return { fetchFn, release, inFlight, calls };
  }

  const answers: Array<[string, () => Response]> = [
    ['200 valid', () => Response.json({ success: true, purchase: { refunded: false, chargebacked: false } })],
    ['503', () => new Response('unavailable', { status: 503 })],
    ['404 invalid', () => Response.json({ success: false, message: 'That license does not exist for the provided product.' }, { status: 404 })],
  ];

  it.each(answers)('deactivate during an in-flight verify wins (%s)', async (_label, answer) => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const held = heldGumroad(answer);
    const pending = resolveLicense({ env, config: LIVE, fetch: held.fetchFn, now: () => NOW });
    await held.inFlight;
    const out = await cli(['license', 'deactivate']);
    expect(out.stdout).toContain('Removed the stored license');
    held.release();
    expect(await pending).toEqual({ kind: 'none' });
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}), now: () => NOW })).toEqual({ kind: 'none' });
  });

  it.each(answers)('a newer record written during verify is not overwritten (%s)', async (_label, answer) => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const held = heldGumroad(answer);
    const pending = resolveLicense({ env, config: LIVE, fetch: held.fetchFn, now: () => NOW });
    await held.inFlight;
    // Another process revoked the key meanwhile (newer record).
    const newer = cacheRecord({ verifiedAt: new Date(NOW.getTime() - 60 * 1000).toISOString(), valid: false, invalidReason: 'this purchase was refunded' });
    await writeLicenseCache(newer, { env });
    held.release();
    expect(await pending).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
    expect(await readLicenseCache({ env })).toEqual(newer);
  });

  it('env key + matching cache: a revocation written during verify wins over offline grace on a 503', async () => {
    const envKeyEnv = { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY };
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const held = heldGumroad(() => new Response('unavailable', { status: 503 }));
    const pending = resolveLicense({ env: envKeyEnv, config: LIVE, fetch: held.fetchFn, now: () => NOW });
    await held.inFlight;
    const revoked = cacheRecord({ verifiedAt: new Date(NOW.getTime() - 60 * 1000).toISOString(), valid: false, invalidReason: 'this purchase was refunded' });
    await writeLicenseCache(revoked, { env });
    held.release();
    expect(await pending).toMatchObject({ kind: 'not-entitled', source: 'env', reason: 'this purchase was refunded' });
    expect(await readLicenseCache({ env })).toEqual(revoked);
  });

  it('env key + matching cache deleted during verify: a 503 gives no grace', async () => {
    const envKeyEnv = { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY };
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const held = heldGumroad(() => new Response('unavailable', { status: 503 }));
    const pending = resolveLicense({ env: envKeyEnv, config: LIVE, fetch: held.fetchFn, now: () => NOW });
    await held.inFlight;
    expect((await cli(['license', 'deactivate'])).stdout).toContain('Removed the stored license');
    held.release();
    const result = await pending;
    expect(result).toMatchObject({ kind: 'not-entitled', source: 'env' });
    expect((result as { reason: string }).reason).toContain('no verified record on this machine');
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
  });

  it('env key + matching cache deleted during verify: a fresh 200 still entitles (nothing written)', async () => {
    const envKeyEnv = { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY };
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const held = heldGumroad(() => Response.json({ success: true, purchase: { refunded: false, chargebacked: false } }));
    const pending = resolveLicense({ env: envKeyEnv, config: LIVE, fetch: held.fetchFn, now: () => NOW });
    await held.inFlight;
    await cli(['license', 'deactivate']);
    held.release();
    expect(await pending).toMatchObject({ kind: 'entitled', tier: 'report', source: 'env' });
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
  });

  it('license activate never recreates the cache after a concurrent deactivate', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const held = heldGumroad(() => Response.json({ success: true, purchase: { refunded: false, chargebacked: false } }));
    const pending = cli(['license', 'activate', REPORT_KEY], { fetch: held.fetchFn });
    await held.inFlight;
    expect((await cli(['license', 'deactivate'])).stdout).toContain('Removed the stored license');
    held.release();
    const out = await pending;
    expect(out.code).toBe(2);
    expect(out.stderr).toContain('The license file changed during activation');
    expect(out.stderr).toContain('Re-run a11ygate license activate <key>');
    expect(`${out.stdout}${out.stderr}`).not.toContain(REPORT_KEY);
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
  });

  it('license activate with no prior file and no concurrent change still stores the license', async () => {
    const held = heldGumroad(() => Response.json({ success: true, purchase: { refunded: false, chargebacked: false } }));
    const pending = cli(['license', 'activate', REPORT_KEY], { fetch: held.fetchFn });
    await held.inFlight;
    held.release();
    expect((await pending).code).toBe(0);
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, tier: 'report', valid: true });
  });

  it('license activate starting with NO cache file never stores a license after a concurrent deactivate', async () => {
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
    const held = heldGumroad(() => Response.json({ success: true, purchase: { refunded: false, chargebacked: false } }));
    const pending = cli(['license', 'activate', REPORT_KEY], { fetch: held.fetchFn });
    await held.inFlight;
    expect((await cli(['license', 'deactivate'])).stdout).toContain('No stored license on this machine');
    held.release();
    const out = await pending;
    expect(out.code).toBe(2);
    expect(out.stderr).toContain('The license file changed during activation');
    expect(`${out.stdout}${out.stderr}`).not.toContain(REPORT_KEY);
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
    expect(await readLicenseCache({ env })).toBeUndefined();
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}), now: () => NOW })).toEqual({ kind: 'none' });
    expect((await cli(['license', 'status'])).stdout).toContain('License: none.');
    // A later, non-concurrent activate still stores the key.
    expect((await cli(['license', 'activate', REPORT_KEY])).code).toBe(0);
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, tier: 'report', valid: true });
  });

  const definitiveNegatives: Array<[string, () => Response, string]> = [
    ['refunded', () => Response.json({ success: true, purchase: { refunded: true, chargebacked: false } }), 'this purchase was refunded'],
    ['chargebacked', () => Response.json({ success: true, purchase: { refunded: false, chargebacked: true } }), 'this purchase was charged back'],
    ['404', () => Response.json({ success: false, message: 'That license does not exist for the provided product.' }, { status: 404 }), 'this license key does not exist for this product'],
  ];

  it.each(definitiveNegatives)('a definitive negative (%s) revokes even after a concurrent 503 wrote lastAttemptAt', async (_label, answer, reason) => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const invalid = heldGumroad(answer);
    const unavailable = heldGumroad(() => new Response('unavailable', { status: 503 }));
    const pendingInvalid = resolveLicense({ env, config: LIVE, fetch: invalid.fetchFn, now: () => NOW });
    const pendingUnavailable = resolveLicense({ env, config: LIVE, fetch: unavailable.fetchFn, now: () => NOW });
    await Promise.all([invalid.inFlight, unavailable.inFlight]);
    unavailable.release();
    expect(await pendingUnavailable).toMatchObject({ kind: 'entitled', offline: true });
    expect(await readLicenseCache({ env })).toMatchObject({ valid: true, lastAttemptAt: NOW.toISOString() });
    invalid.release();
    const result = await pendingInvalid;
    expect(result).toEqual({ kind: 'not-entitled', key: REPORT_KEY, source: 'stored', reason });
    const onDisk = await readLicenseCache({ env });
    expect(onDisk).toMatchObject({ key: REPORT_KEY, valid: false, invalidReason: reason });
    expect(onDisk?.lastAttemptAt).toBeUndefined();
  });

  it.each(definitiveNegatives)('license activate with a definitive negative (%s) revokes after a concurrent 503 wrote lastAttemptAt', async (_label, answer, reason) => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    const invalid = heldGumroad(answer);
    const unavailable = heldGumroad(() => new Response('unavailable', { status: 503 }));
    const pendingActivate = cli(['license', 'activate', REPORT_KEY], { fetch: invalid.fetchFn });
    const pendingUnavailable = resolveLicense({ env, config: LIVE, fetch: unavailable.fetchFn, now: () => NOW });
    await Promise.all([invalid.inFlight, unavailable.inFlight]);
    unavailable.release();
    await pendingUnavailable;
    expect(await readLicenseCache({ env })).toMatchObject({ valid: true, lastAttemptAt: NOW.toISOString() });
    invalid.release();
    const out = await pendingActivate;
    expect(out.code).toBe(2);
    expect(out.stderr).toContain(reason);
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: false, invalidReason: reason });
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}), now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason });
  });

  it('compare-and-swap at rename time: a paused 503 write never restores a refunded license', async () => {
    await writeLicenseCache(cacheRecord({ verifiedAt: new Date(NOW.getTime() - 2 * DAY).toISOString() }), { env });
    let reached!: () => void;
    const atRename = new Promise<void>(resolve => { reached = resolve; });
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    // The 503 refresh writes its temp file, then pauses right before the rename (after its earlier re-read).
    const pendingUnavailable = resolveLicense({
      env, config: LIVE, fetch: gumroad({}, [], '5xx'), now: () => NOW,
      beforeCacheRename: async () => { reached(); await paused; },
    });
    await atRename;
    expect(await readLicenseCache({ env })).toMatchObject({ valid: true });
    expect((await readLicenseCache({ env }))?.lastAttemptAt).toBeUndefined();
    // A refund lands while the 503 write is paused.
    const refunded = gumroad({ 'prod-report': { [REPORT_KEY]: { refunded: true } } });
    expect(await resolveLicense({ env, config: LIVE, fetch: refunded, now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
    resume();
    expect(await pendingUnavailable).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
    const onDisk = await readLicenseCache({ env });
    expect(onDisk).toMatchObject({ key: REPORT_KEY, valid: false, invalidReason: 'this purchase was refunded' });
    expect(onDisk?.lastAttemptAt).toBeUndefined();
    const calls: Call[] = [];
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}, calls), now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
    expect(calls).toEqual([]);
  });

  it('compare-and-swap at rename time: a paused first-time activate never undoes a deactivate', async () => {
    let reached!: () => void;
    const atRename = new Promise<void>(resolve => { reached = resolve; });
    let resume!: () => void;
    const paused = new Promise<void>(resolve => { resume = resolve; });
    let out = '';
    let err = '';
    const pending = runLicense(['activate', REPORT_KEY], {
      env, config: LIVE, fetch: SELLER, now: () => NOW, stdout: c => { out += c; }, stderr: c => { err += c; },
      beforeCacheRename: async () => { reached(); await paused; },
    });
    await atRename;
    expect((await cli(['license', 'deactivate'])).code).toBe(0);
    resume();
    expect(await pending).toBe(2);
    expect(err).toContain('The license file changed during activation');
    expect(`${out}${err}`).not.toContain(REPORT_KEY);
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
  });

  it('env-key lookup starting with NO cache revokes a valid record for that key stored while verifying', async () => {
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
    const held = heldGumroad(() => Response.json({ success: true, purchase: { refunded: true, chargebacked: false } }));
    const pending = resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY }, config: LIVE, fetch: held.fetchFn, now: () => NOW });
    await held.inFlight;
    // Meanwhile `license activate` stores a valid record for the same key.
    expect((await cli(['license', 'activate', REPORT_KEY])).code).toBe(0);
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: true });
    held.release();
    expect(await pending).toMatchObject({ kind: 'not-entitled', source: 'env', reason: 'this purchase was refunded' });
    expect(await readLicenseCache({ env })).toMatchObject({ key: REPORT_KEY, valid: false, invalidReason: 'this purchase was refunded' });
    expect(await resolveLicense({ env, config: LIVE, fetch: gumroad({}), now: () => NOW })).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
  });

  it('env-key lookup with a refund never creates a file or replaces another key\'s record', async () => {
    const answer = () => Response.json({ success: true, purchase: { refunded: true, chargebacked: false } });
    expect(await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY }, config: LIVE, fetch: heldGumroadNow(answer), now: () => NOW })).toMatchObject({ kind: 'not-entitled' });
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
    await writeLicenseCache(cacheRecord({ key: PRO_KEY, tier: 'pro', productId: 'prod-pro' }), { env });
    expect(await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY }, config: LIVE, fetch: heldGumroadNow(answer), now: () => NOW })).toMatchObject({ kind: 'not-entitled' });
    expect(await readLicenseCache({ env })).toMatchObject({ key: PRO_KEY, valid: true });
  });

  it('an env-only key with no cache is still never written to disk', async () => {
    const result = await resolveLicense({ env: { ...env, A11YGATE_LICENSE_KEY: REPORT_KEY }, config: LIVE, fetch: SELLER, now: () => NOW });
    expect(result).toMatchObject({ kind: 'entitled', source: 'env' });
    await expect(stat(licenseCacheFile({ env }))).rejects.toThrow();
  });
});

describe('spawned CLI test seeding (A11Y-R99)', () => {
  it('the no-external-network preload exits 97 with a loud marker before any non-localhost fetch is sent', () => {
    // blocked.invalid never resolves; the preload exits before the real fetch runs anyway.
    const blocked = spawnSync(process.execPath, ['--import', NO_EXTERNAL_NETWORK_PRELOAD, '-e', "fetch('https://blocked.invalid/v2/licenses/verify').then(() => process.exit(0), () => process.exit(3))"], { encoding: 'utf8' });
    expect(blocked.status).toBe(97);
    expect(blocked.stderr).toContain('A11YGATE_EXTERNAL_NETWORK_BLOCKED: refused fetch to blocked.invalid');
    // Localhost stays allowed (connection refused on a closed port is a normal fetch error, exit 3).
    const local = spawnSync(process.execPath, ['--import', NO_EXTERNAL_NETWORK_PRELOAD, '-e', "fetch('http://127.0.0.1:9/').then(() => process.exit(0), () => process.exit(3))"], { encoding: 'utf8' });
    expect(local.status).toBe(3);
  });

  it('seedProLicense writes a record that is fresh at the given clock and preloads the guard', async () => {
    const seeded = seedProLicense(dir, NOW);
    expect(seeded.NODE_OPTIONS).toContain(`--import=${NO_EXTERNAL_NETWORK_PRELOAD}`);
    expect(seeded.A11YGATE_LICENSE_KEY).toBe('');
    const pro = TIERS_CONFIG.tiers.find(t => t.id === 'pro')!;
    const seededEnv = { XDG_CONFIG_HOME: seeded.XDG_CONFIG_HOME, A11YGATE_LICENSE_KEY: '' } as unknown as NodeJS.ProcessEnv;
    const calls: Call[] = [];
    const result = await resolveLicense({
      env: seededEnv, config: { ...TIERS_CONFIG, enforcementEnabled: true }, fetch: gumroad({}, calls), now: () => NOW,
    });
    expect(result).toMatchObject({ kind: 'entitled', tier: 'pro', source: 'stored' });
    expect(calls).toEqual([]);
    expect((await readLicenseCache({ env: seededEnv }))?.productId).toBe(pro.gumroadProductId);
  });
});

describe('gating (configured products)', () => {
  it('only report pdf, evidence pack, ci --projects and trend are gated', () => {
    expect(gatedFeature(['report', 'pdf', 'x'])?.tier).toBe('report');
    expect(gatedFeature(['evidence', 'pack', '--from', 'x'])?.tier).toBe('report');
    expect(gatedFeature(['ci', '--projects', 'p.yml'])?.tier).toBe('pro');
    expect(gatedFeature(['ci', '--projects=p.yml'])?.tier).toBe('pro');
    expect(gatedFeature(['trend', 'dir'])?.tier).toBe('pro');
    for (const free of [['report', 'x.json'], ['scan', 'http://localhost'], ['ci', '--current', 'a.json'], ['--current', 'a.json'], ['baseline', 'create'], ['review', 'x'], ['export', 'tickets', 'x'], ['estimate', 'x'], ['prospect', 'x'], ['doctor'], ['init'], ['config', 'validate'], ['report', 'pdf', '--help'], ['trend', '-h']]) {
      expect(gatedFeature(free), free.join(' ')).toBeUndefined();
    }
  });

  it('gated command without a license: exit 2 with tier, price, buy URL and activate hint', async () => {
    const result = await cli(['report', 'pdf', 'scan.json']);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('needs the Full report tier ($19 one-time');
    expect(result.stderr).toContain('Buy: https://seller.example/l/report');
    expect(result.stderr).toContain('a11ygate license activate <key>');
    expect(result.stderr).toContain(AUTOMATED_TESTING_DISCLAIMER);
    expect(result.stderr).not.toMatch(/compliant|certified|guarantee|conformant/i);
    const trend = await cli(['trend', 'packs']);
    expect(trend.code).toBe(2);
    expect(trend.stderr).toContain('needs the Pro tier ($9/month)');
  });

  it('report tier unlocks report pdf / evidence pack but not Pro commands', async () => {
    await writeLicenseCache(cacheRecord(), { env });
    expect(await checkEntitlement(['report', 'pdf', 'x'], { env, config: LIVE, now: () => NOW })).toEqual({ allowed: true });
    expect(await checkEntitlement(['evidence', 'pack', '--from', 'x'], { env, config: LIVE, now: () => NOW })).toEqual({ allowed: true });
    const blocked = await checkEntitlement(['trend', 'x'], { env, config: LIVE, now: () => NOW });
    expect(blocked).toMatchObject({ allowed: false, message: expect.stringContaining('The active license is Full report.') });
  });

  it('pro tier unlocks everything gated', async () => {
    await writeLicenseCache(cacheRecord({ key: PRO_KEY, tier: 'pro', productId: 'prod-pro' }), { env });
    for (const argv of [['report', 'pdf', 'x'], ['evidence', 'pack'], ['ci', '--projects', 'p.yml'], ['trend', 'x']]) {
      expect(await checkEntitlement(argv, { env, config: LIVE, now: () => NOW }), argv.join(' ')).toEqual({ allowed: true });
    }
  });

  it('free commands are unaffected and never verify a license', async () => {
    const calls: Call[] = [];
    const result = await cli(['report', '--help'], { fetch: gumroad({}, calls) });
    expect(result.code).toBe(0);
    const gate = await cli(['--current', path.join(dir, 'missing.json')], { fetch: gumroad({}, calls) });
    expect(gate.stderr).toContain('file not found');
    expect(gate.stderr).not.toContain('license activate');
    expect(calls).toEqual([]);
  });
});

describe('help and site', () => {
  it('--help lists license and license --help prints the disclaimer', async () => {
    expect(helpText()).toContain('a11ygate license activate <key> | status | deactivate');
    const result = await cli(['license', '--help']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('a11ygate license activate <key>');
    expect(result.stdout).toContain(AUTOMATED_TESTING_DISCLAIMER);
  });

  it('pricing flag stays off by default', () => {
    expect(parsePricingFlag({})).toBe(false);
    expect(parsePricingFlag({ A11YGATE_PRICING_ENABLED: '1' })).toBe(true);
  });

  it('the shipped config renders its Gumroad buy links', () => {
    const html = renderToStaticMarkup(createElement(PaidTiers));
    expect(html).toContain('Free');
    expect(html).toContain('$19 one-time');
    expect(html).toContain('$9 per month');
    for (const tier of TIERS_CONFIG.tiers) expect(html).toContain(`href="${tier.checkoutUrl}"`);
    expect(html).not.toContain('coming soon');
    expect(html).toContain('a11ygate license activate &lt;key&gt;');
    // The pricing page that hosts the tiers prints the disclaimer once.
    const page = readFileSync('app/pricing/page.tsx', 'utf8');
    expect(page).toContain('<PaidTiers />');
    expect(page).toContain('{AUTOMATED_TESTING_DISCLAIMER}');
  });

  it('placeholder checkout URLs render disabled "coming soon" buttons, never a link', () => {
    const html = renderToStaticMarkup(createElement(PaidTiers, { tiers: displayTiers(PLACEHOLDERS) }));
    expect(html).toContain('<button type="button" disabled="">Buy Full report: coming soon</button>');
    expect(html).toContain('<button type="button" disabled="">Buy Pro: coming soon</button>');
    expect(html).not.toContain('REPLACE');
    expect(html).not.toContain('<a ');
  });

  it('configured checkout URLs render buy links', () => {
    const html = renderToStaticMarkup(createElement(PaidTiers, { tiers: displayTiers(LIVE) }));
    expect(html).toContain('href="https://seller.example/l/report"');
    expect(html).toContain('href="https://seller.example/l/pro"');
    expect(html).not.toContain('disabled');
  });
});
