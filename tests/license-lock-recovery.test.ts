import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as license from '@/packages/cli/src/license';
import { licenseCacheFile, licenseLockFile, readLicenseCache, writeLicenseCache, writeLicenseCacheIfUnchanged, type LicenseCache } from '@/packages/cli/src/license';
import { blockNetwork } from './network-guard';

/**
 * A11Y-R99 data consistency in stale-lock recovery. Regression test for this interleaving:
 *  1. writer R judges the current lock stale (same host, dead pid);
 *  2. before R acts, that dead lock is removed by someone else and a NEW live lock is taken by holder H
 *     (a stale refresh that got a 503, paused after its compare, about to rename `valid:true` back);
 *  3. (old code) R renamed H's LIVE lock aside -> no lock file for a moment;
 *  4. writer W (refund path) takes the lock in that window and persists `valid:false`;
 *  5. (old code) R linked H's lock back, H's stillHeld() passed and H restored `valid:true` over W's record.
 * The fs wrapper below only adds pause points for the old rename-aside / link-back path (so the test can be
 * run against ef1fba2's license.ts); the current code reaches the pause via the `afterStaleLockJudged` seam.
 */

const gates = vi.hoisted(() => ({
  lockPath: '',
  /** Pause for R between "judged stale" and its first recovery step (null: no pause). */
  judged: null as null | (() => Promise<void>),
  /** Pause inside the old code's window: H's lock moved aside, not linked back yet. */
  window: null as null | (() => Promise<void>),
  /** Called once the old code linked a lock back. */
  linkedBack: null as null | (() => void),
  movedAside: 0,
}));

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const rename: typeof actual.rename = async (from, to) => {
    if (gates.lockPath && String(from) === gates.lockPath) {
      gates.movedAside += 1;
      const pause = gates.judged;
      gates.judged = null;
      await pause?.();
    }
    return actual.rename(from, to);
  };
  const link: typeof actual.link = async (from, to) => {
    if (!gates.lockPath || String(to) !== gates.lockPath) return actual.link(from, to);
    await gates.window?.();
    try {
      return await actual.link(from, to);
    } finally {
      gates.linkedBack?.();
    }
  };
  return { ...actual, default: { ...actual, rename, link }, rename, link };
});

const DAY = 24 * 60 * 60 * 1000;
const KEY = 'AAAA1111-BBBB2222-CCCC3333-REPT';

function record(overrides: Partial<LicenseCache> = {}): LicenseCache {
  return {
    schemaVersion: 1, key: KEY, productId: 'prod-report', tier: 'report',
    verifiedAt: new Date(Date.now() - 2 * DAY).toISOString(), valid: true,
    subscription: { cancelledAt: null, failedAt: null, endedAt: null }, ...overrides,
  };
}

function gate() {
  let open!: () => void;
  let reached!: () => void;
  const opened = new Promise<void>(resolve => { open = resolve; });
  const hit = new Promise<void>(resolve => { reached = resolve; });
  return { open, hit, pause: async () => { reached(); await opened; } };
}

async function deadPid(): Promise<number> {
  const proc = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const pid = proc.pid as number;
  await new Promise(resolve => proc.on('close', resolve));
  return pid;
}

let dir: string;
let env: NodeJS.ProcessEnv;
let guard: ReturnType<typeof blockNetwork>;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-license-recovery-'));
  env = { XDG_CONFIG_HOME: dir } as unknown as NodeJS.ProcessEnv;
  guard = blockNetwork();
  gates.lockPath = licenseLockFile({ env });
  gates.judged = null;
  gates.window = null;
  gates.linkedBack = null;
  gates.movedAside = 0;
});
afterEach(async () => {
  expect(guard.attempts).toEqual([]);
  guard.restore();
  gates.lockPath = '';
  await rm(dir, { recursive: true, force: true });
});

describe('license stale-lock recovery (A11Y-R99)', () => {
  it('a recoverer that judged a dead lock stale never lets a stale refresh holder overwrite a later revocation', async () => {
    const lock = licenseLockFile({ env });
    await writeLicenseCache(record(), { env });
    const raw0 = await readFile(licenseCacheFile({ env }), 'utf8');
    const dead = `${await deadPid()} ${new Date().toISOString()} nonce ${os.hostname()}\n`;
    await writeFile(lock, dead, { mode: 0o600 });

    // 1. R (any writer; its own compare never matches, so R itself never writes) judges the dead lock stale.
    const rGate = gate();
    let rPaused = false;
    const rPause = async () => { if (!rPaused) { rPaused = true; await rGate.pause(); } };
    gates.judged = rPause;
    const r = writeLicenseCacheIfUnchanged(record({ verifiedAt: new Date().toISOString() }), 'never-matches', {
      env, lockWaitMs: 300, afterStaleLockJudged: rPause,
    });
    await rGate.hit;

    // 2. The dead lock is removed by someone else; H (503 refresh) takes a NEW live lock and pauses after its compare.
    await unlink(lock);
    const hGate = gate();
    const h = writeLicenseCacheIfUnchanged(record({ lastAttemptAt: new Date().toISOString() }), raw0, { env, afterCacheCompare: hGate.pause });
    await hGate.hit;
    const hLock = await readFile(lock, 'utf8');
    expect(hLock).not.toBe(dead);

    // 3. Release R. Old code: moves H's live lock aside and stops in the window before linking it back.
    const windowGate = gate();
    gates.window = windowGate.pause;
    rGate.open();
    const windowOpened = await Promise.race([windowGate.hit.then(() => true), r.then(() => false)]);

    // 4. W (refund path) persists valid:false, retrying its compare-and-swap against the bytes on disk.
    const w = (async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const current = await readFile(licenseCacheFile({ env }), 'utf8');
        const revoked = { ...JSON.parse(current), valid: false, invalidReason: 'this purchase was refunded' } as LicenseCache;
        if (await writeLicenseCacheIfUnchanged(revoked, current, { env, lockWaitMs: 5_000 })) return true;
      }
      return false;
    })();
    if (windowOpened) {
      expect(await w).toBe(true); // old code: W wrote while H's live lock was aside
      const linked = new Promise<void>(resolve => { gates.linkedBack = resolve; });
      windowGate.open(); // 5. old code links H's lock back
      await linked;
    } else {
      // Current code: R never moved H's lock; H still holds it and W waits for it.
      expect(await readFile(lock, 'utf8')).toBe(hLock);
    }
    hGate.open();
    await h;
    expect(await w).toBe(true);
    expect(await r).toBe(false);

    // End state: the revocation stands; the stale refresh holder never wrote over it.
    expect(await readLicenseCache({ env })).toMatchObject({ valid: false, invalidReason: 'this purchase was refunded' });
    expect(gates.movedAside).toBe(0);
    expect(existsSync(lock)).toBe(false);
    expect((await readdir(path.dirname(lock))).filter(name => name.includes('.recover.') || name.includes('.stale.'))).toEqual([]);
  }, 30_000);

  it('a dead lock whose recovery claim holder is dead (same host) is recovered; a live claim holder is never overridden', async () => {
    const lock = licenseLockFile({ env });
    await mkdir(path.dirname(lock), { recursive: true });
    const dead = `${await deadPid()} ${new Date().toISOString()} nonce ${os.hostname()}\n`;
    const claim = license.licenseLockRecoveryFile(lock, dead);
    expect(path.dirname(claim)).toBe(path.dirname(lock));
    expect(path.basename(claim)).toMatch(/^license\.json\.lock\.recover\.[0-9a-f]{16}$/);

    // Live claim holder (this process): the writer waits and gives up; nothing is removed.
    const liveClaim = `${process.pid} ${new Date().toISOString()} nonce ${os.hostname()}\n`;
    await writeFile(lock, dead, { mode: 0o600 });
    await writeFile(claim, liveClaim, { mode: 0o600 });
    expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 })).toBe(false);
    expect(await readFile(lock, 'utf8')).toBe(dead);
    expect(await readFile(claim, 'utf8')).toBe(liveClaim);
    expect(existsSync(licenseCacheFile({ env }))).toBe(false);

    // Claim from another host with a dead pid: also never overridden.
    const otherHostClaim = `${await deadPid()} ${new Date().toISOString()} nonce other-host-${os.hostname()}\n`;
    await writeFile(claim, otherHostClaim, { mode: 0o600 });
    expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 })).toBe(false);
    expect(await readFile(lock, 'utf8')).toBe(dead);

    // Dead claim holder on this host: the claim is recovered, then the dead lock, and the write goes through.
    await writeFile(claim, `${await deadPid()} ${new Date().toISOString()} nonce ${os.hostname()}\n`, { mode: 0o600 });
    expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 2_000 })).toBe(true);
    expect(await readLicenseCache({ env })).toMatchObject({ key: KEY, valid: true });
    expect(existsSync(lock)).toBe(false);
    expect((await readdir(path.dirname(lock))).filter(name => name.includes('.recover.'))).toEqual([]);
  }, 30_000);

  it('recovery under the claim re-verifies the exact dead token: a lock replaced after the judgement is left alone', async () => {
    const lock = licenseLockFile({ env });
    await mkdir(path.dirname(lock), { recursive: true });
    const dead = `${await deadPid()} ${new Date().toISOString()} nonce ${os.hostname()}\n`;
    await writeFile(lock, dead, { mode: 0o600 });
    const live = `${process.pid} ${new Date().toISOString()} nonce-live ${os.hostname()}\n`;
    let judged: string | undefined;
    const ok = await writeLicenseCacheIfUnchanged(record(), undefined, {
      env, lockWaitMs: 200,
      afterStaleLockJudged: async (content: string) => {
        judged ??= content;
        await unlink(lock);
        await writeFile(lock, live, { mode: 0o600 });
      },
    });
    expect(judged).toBe(dead);
    expect(ok).toBe(false);
    expect(await readFile(lock, 'utf8')).toBe(live);
  });
});
