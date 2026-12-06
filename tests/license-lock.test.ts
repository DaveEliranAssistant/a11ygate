import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  LICENSE_LOCK_STALE_MS, licenseCacheFile, licenseLockFile, readLicenseCache, removeLicenseCache, resolveLicense, runLicense,
  writeLicenseCache, writeLicenseCacheIfUnchanged, type LicenseCache,
} from '@/packages/cli/src/license';
import { blockNetwork } from './network-guard';
import { NO_EXTERNAL_NETWORK_PRELOAD } from './license-fixture';

/**
 * A11Y-R99: the compare-and-swap of license.json is serialized across processes by license.json.lock, so a
 * revocation (refund) can never be overwritten by a concurrent 503 `lastAttemptAt` refresh from another process.
 */

const repoRoot = path.resolve(__dirname, '..');
const DAY = 24 * 60 * 60 * 1000;
const KEY = 'AAAA1111-BBBB2222-CCCC3333-REPT';

function record(overrides: Partial<LicenseCache> = {}): LicenseCache {
  return {
    schemaVersion: 1, key: KEY, productId: 'prod-report', tier: 'report',
    verifiedAt: new Date(Date.now() - 2 * DAY).toISOString(), valid: true,
    subscription: { cancelledAt: null, failedAt: null, endedAt: null }, ...overrides,
  };
}

let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-license-lock-'));
  env = { XDG_CONFIG_HOME: dir } as unknown as NodeJS.ProcessEnv;
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('license lock (single process)', () => {
  let guard: ReturnType<typeof blockNetwork>;
  beforeEach(() => { guard = blockNetwork(); });
  afterEach(() => {
    expect(guard.attempts).toEqual([]);
    guard.restore();
  });

  it('the lock file is removed after a write and never contains the key', async () => {
    let seenLock = '';
    const ok = await writeLicenseCacheIfUnchanged(record(), undefined, { env }, async () => {
      seenLock = await readFile(licenseLockFile({ env }), 'utf8');
      expect((await stat(licenseLockFile({ env }))).mode & 0o777).toBe(0o600);
      return true;
    });
    expect(ok).toBe(true);
    expect(seenLock).toMatch(new RegExp(`^${process.pid} \\d{4}-`));
    expect(seenLock).not.toContain(KEY);
    expect(existsSync(licenseLockFile({ env }))).toBe(false);
    expect(await readLicenseCache({ env })).toMatchObject({ key: KEY, valid: true });
  });

  it('the lock file is removed after an error inside the locked section', async () => {
    await expect(writeLicenseCacheIfUnchanged(record(), undefined, { env }, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(existsSync(licenseLockFile({ env }))).toBe(false);
    expect(existsSync(licenseCacheFile({ env }))).toBe(false);
    // No temp files are left behind either.
    expect((await readdir(path.dirname(licenseCacheFile({ env })))).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('a held fresh lock makes a writer give up without writing (revocation kept)', async () => {
    const revoked = record({ valid: false, invalidReason: 'this purchase was refunded' });
    await writeLicenseCache(revoked, { env });
    const raw = await readFile(licenseCacheFile({ env }), 'utf8');
    await writeFile(licenseLockFile({ env }), 'other-process\n', { mode: 0o600 });
    const started = Date.now();
    const ok = await writeLicenseCacheIfUnchanged(record({ lastAttemptAt: new Date().toISOString() }), raw, { env, lockWaitMs: 200 });
    expect(ok).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(await readFile(licenseCacheFile({ env }), 'utf8')).toBe(raw);
    // Another process's lock is never removed by the writer that gave up.
    expect(await readFile(licenseLockFile({ env }), 'utf8')).toBe('other-process\n');
  });

  it('a held fresh lock makes deactivate change nothing and exit 2', async () => {
    await writeLicenseCache(record(), { env });
    await writeFile(licenseLockFile({ env }), 'other-process\n', { mode: 0o600 });
    expect(await removeLicenseCache({ env, lockWaitMs: 100 })).toBe('locked');
    let err = '';
    const code = await runLicense(['deactivate'], { env, lockWaitMs: 100, stdout: () => {}, stderr: c => { err += c; } });
    expect(code).toBe(2);
    expect(err).toContain('locked by another a11ygate process');
    expect(await readLicenseCache({ env })).toMatchObject({ key: KEY, valid: true });
  });

  it('a stale lock (older than LICENSE_LOCK_STALE_MS) is taken over', async () => {
    await mkdir(path.dirname(licenseLockFile({ env })), { recursive: true });
    await writeFile(licenseLockFile({ env }), 'crashed-process\n', { mode: 0o600 });
    const old = new Date(Date.now() - LICENSE_LOCK_STALE_MS - 5_000);
    await utimes(licenseLockFile({ env }), old, old);
    const ok = await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 });
    expect(ok).toBe(true);
    expect(existsSync(licenseLockFile({ env }))).toBe(false);
    expect(await readLicenseCache({ env })).toMatchObject({ key: KEY });
    expect((await readdir(path.dirname(licenseLockFile({ env })))).filter(name => name.includes('.stale.'))).toEqual([]);
  });

  async function deadPid(): Promise<number> {
    const proc = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    const pid = proc.pid as number;
    await new Promise(resolve => proc.on('close', resolve));
    return pid;
  }

  async function plantLock(content: string, ageMs = 60 * 60 * 1000) {
    await mkdir(path.dirname(licenseLockFile({ env })), { recursive: true });
    await writeFile(licenseLockFile({ env }), content, { mode: 0o600 });
    const old = new Date(Date.now() - ageMs);
    await utimes(licenseLockFile({ env }), old, old);
  }

  it('a lock left by a dead pid on this host is taken over (however young)', async () => {
    await plantLock(`${await deadPid()} ${new Date().toISOString()} nonce ${os.hostname()}\n`, 0);
    const ok = await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 });
    expect(ok).toBe(true);
    expect(existsSync(licenseLockFile({ env }))).toBe(false);
    expect(await readLicenseCache({ env })).toMatchObject({ key: KEY });
  });

  it('a lock held by a live pid is never taken over, however old', async () => {
    const revoked = record({ valid: false, invalidReason: 'this purchase was refunded' });
    await writeLicenseCache(revoked, { env });
    const raw = await readFile(licenseCacheFile({ env }), 'utf8');
    const content = `${process.pid} ${new Date().toISOString()} nonce ${os.hostname()}\n`;
    await plantLock(content);
    expect(await writeLicenseCacheIfUnchanged(record({ lastAttemptAt: new Date().toISOString() }), raw, { env, lockWaitMs: 200 })).toBe(false);
    expect(await readFile(licenseCacheFile({ env }), 'utf8')).toBe(raw);
    expect(await readFile(licenseLockFile({ env }), 'utf8')).toBe(content);
  });

  it('a lock from another hostname is never taken over (even with a dead pid); deactivate names the lock file', async () => {
    await writeLicenseCache(record(), { env });
    const raw = await readFile(licenseCacheFile({ env }), 'utf8');
    const content = `${await deadPid()} ${new Date().toISOString()} nonce other-host-${os.hostname()}\n`;
    await plantLock(content);
    expect(await writeLicenseCacheIfUnchanged(record({ valid: false, invalidReason: 'x' }), raw, { env, lockWaitMs: 200 })).toBe(false);
    let err = '';
    const code = await runLicense(['deactivate'], { env, lockWaitMs: 100, stdout: () => {}, stderr: c => { err += c; } });
    expect(code).toBe(2);
    expect(err).toContain(licenseLockFile({ env }));
    expect(err).toContain('If no other a11ygate process is running');
    expect(await readFile(licenseCacheFile({ env }), 'utf8')).toBe(raw);
    expect(await readFile(licenseLockFile({ env }), 'utf8')).toBe(content);
  });

  it('a holder whose lock token was replaced does not rename', async () => {
    const revoked = record({ valid: false, invalidReason: 'this purchase was refunded' });
    await writeLicenseCache(revoked, { env });
    const raw = await readFile(licenseCacheFile({ env }), 'utf8');
    const ok = await writeLicenseCacheIfUnchanged(record({ lastAttemptAt: new Date().toISOString() }), raw, {
      env, afterCacheCompare: async () => { await writeFile(licenseLockFile({ env }), 'someone-else\n'); },
    });
    expect(ok).toBe(false);
    expect(await readFile(licenseCacheFile({ env }), 'utf8')).toBe(raw);
    // The other holder's lock is left alone, and no temp file is left behind.
    expect(await readFile(licenseLockFile({ env }), 'utf8')).toBe('someone-else\n');
    expect((await readdir(path.dirname(licenseCacheFile({ env })))).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('deactivate takes and releases the lock', async () => {
    await writeLicenseCache(record(), { env });
    expect(await removeLicenseCache({ env })).toBe(true);
    expect(existsSync(licenseCacheFile({ env }))).toBe(false);
    expect(existsSync(licenseLockFile({ env }))).toBe(false);
  });
});

describe('license lock across processes', () => {
  let bundleDir: string;
  let bundle: string;
  beforeAll(async () => {
    bundleDir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-license-bundle-'));
    bundle = path.join(bundleDir, 'license.mjs');
    await build({
      entryPoints: [path.join(repoRoot, 'packages/cli/src/license.ts')],
      bundle: true, platform: 'node', format: 'esm', target: 'node20', outfile: bundle, logLevel: 'warning',
      plugins: [{
        name: 'at-alias',
        setup(ctx) {
          ctx.onResolve({ filter: /^@\// }, args => {
            const base = path.join(repoRoot, args.path.slice(2));
            return { path: existsSync(`${base}.ts`) ? `${base}.ts` : base };
          });
        },
      }],
    });
  });
  afterAll(async () => {
    await rm(bundleDir, { recursive: true, force: true });
  });

  function child(mode: 'refund' | '503' | '503-paused', barrier: string) {
    const proc: ChildProcess = spawn(process.execPath, [
      '--import', NO_EXTERNAL_NETWORK_PRELOAD, path.join(repoRoot, 'tests/fixtures/license/cache-writer-child.mjs'), bundle, mode, dir, barrier,
    ], { env: { PATH: process.env.PATH ?? '' } as unknown as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout?.on('data', (c: Buffer) => { stdout += c; });
    proc.stderr?.on('data', (c: Buffer) => { stderr += c; });
    return new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
      proc.on('close', (code: number | null) => resolve({ code, stdout, stderr }));
    });
  }

  it('a refund write and a concurrent 503 refresh released together: the revoked record always wins', async () => {
    const ITERATIONS = 30;
    let overwritten = 0;
    for (let i = 0; i < ITERATIONS; i += 1) {
      await rm(path.join(dir, 'a11ygate'), { recursive: true, force: true });
      await writeLicenseCache(record(), { env });
      const barrier = path.join(dir, `barrier-${i}`);
      await mkdir(barrier);
      const refund = child('refund', barrier);
      const outage = child('503', barrier);
      const deadline = Date.now() + 10_000;
      while (!(existsSync(path.join(barrier, 'ready-refund')) && existsSync(path.join(barrier, 'ready-503')))) {
        if (Date.now() > deadline) throw new Error('children never reached the final check');
        await new Promise(resolve => setTimeout(resolve, 1));
      }
      await writeFile(path.join(barrier, 'go'), '');
      const [r, o] = await Promise.all([refund, outage]);
      expect(r.stderr).not.toContain('A11YGATE_EXTERNAL_NETWORK_BLOCKED');
      expect(o.stderr).not.toContain('A11YGATE_EXTERNAL_NETWORK_BLOCKED');
      expect(r.code, r.stderr).toBe(0);
      expect(o.code, o.stderr).toBe(0);
      expect(JSON.parse(r.stdout)).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
      const onDisk = await readLicenseCache({ env });
      if (onDisk?.valid !== false || onDisk.invalidReason !== 'this purchase was refunded') overwritten += 1;
      expect(existsSync(licenseLockFile({ env }))).toBe(false);
    }
    expect(overwritten).toBe(0);
  }, 30_000);

  it('judge repro: a 503 refresh paused inside the lock with an aged lock file is never taken over by a refund', async () => {
    await writeLicenseCache(record(), { env });
    const barrier = path.join(dir, 'barrier-paused');
    await mkdir(barrier);
    const outage = child('503-paused', barrier);
    const deadline = Date.now() + 10_000;
    while (!existsSync(path.join(barrier, 'ready-503-paused'))) {
      if (Date.now() > deadline) throw new Error('503 child never reached the locked section');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    // A holds the lock, passed its compare and has not renamed yet. Age its lock far past any threshold.
    const heldLock = await readFile(licenseLockFile({ env }), 'utf8');
    const old = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await utimes(licenseLockFile({ env }), old, old);
    const before = await readFile(licenseCacheFile({ env }), 'utf8');
    const config = {
      currency: 'USD' as const, enforcementEnabled: true,
      tiers: [
        { id: 'report' as const, name: 'Full report', priceUsd: 19, billing: 'one-time' as const, gumroadProductId: 'prod-report', checkoutUrl: 'https://seller.example/l/report', unlocks: [] },
        { id: 'pro' as const, name: 'Pro', priceUsd: 9, billing: 'monthly' as const, gumroadProductId: 'prod-pro', checkoutUrl: 'https://seller.example/l/pro', unlocks: [] },
      ],
    };
    const refundFetch = (async (_url: unknown, init?: RequestInit) => (new URLSearchParams(String(init?.body)).get('product_id') === 'prod-report'
      ? Response.json({ success: true, purchase: { refunded: true, chargebacked: false } })
      : Response.json({ success: false }, { status: 404 }))) as typeof fetch;
    try {
      // B (refund) while A is paused: B never takes over A's live lock and never reports a persisted write.
      const revoked = { ...record(), valid: false, invalidReason: 'this purchase was refunded' } as LicenseCache;
      expect(await writeLicenseCacheIfUnchanged(revoked, before, { env, lockWaitMs: 150 })).toBe(false);
      const b = await resolveLicense({ env, config: config as never, fetch: refundFetch, lockWaitMs: 50 });
      expect(b).toMatchObject({ kind: 'not-entitled', reason: 'this purchase was refunded' });
      expect(await readFile(licenseLockFile({ env }), 'utf8')).toBe(heldLock);
      expect(await readFile(licenseCacheFile({ env }), 'utf8')).toBe(before);
    } finally {
      await writeFile(path.join(barrier, 'go'), '');
    }
    const a = await outage;
    expect(a.code, a.stderr).toBe(0);
    expect(existsSync(licenseLockFile({ env }))).toBe(false);
    // A finished its refresh (lastAttemptAt only). The refund writer retries its compare-and-swap against the
    // bytes now on disk and persists the revocation; nothing can restore valid:true after that.
    expect(await readLicenseCache({ env })).toMatchObject({ valid: true });
    const current = await readFile(licenseCacheFile({ env }), 'utf8');
    const revokedNow = { ...JSON.parse(current), valid: false, invalidReason: 'this purchase was refunded' } as LicenseCache;
    expect(await writeLicenseCacheIfUnchanged(revokedNow, current, { env })).toBe(true);
    expect(await readLicenseCache({ env })).toMatchObject({ valid: false, invalidReason: 'this purchase was refunded' });
  }, 30_000);
});
