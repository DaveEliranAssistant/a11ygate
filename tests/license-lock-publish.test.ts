import { spawn } from 'node:child_process';
import { existsSync, promises as fsCore } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as license from '@/packages/cli/src/license';
import {
  LICENSE_LOCK_STALE_MS, licenseCacheFile, licenseLockFile, readLicenseCache, writeLicenseCache,
  writeLicenseCacheIfUnchanged, type LicenseCache,
} from '@/packages/cli/src/license';
import { blockNetwork } from './network-guard';

/**
 * A11Y-R99 data consistency: lock and recovery-claim files must never be visible empty or partial.
 * Regression test for this interleaving (reproduced on 01a888e, where the lock was `open(lock, 'wx')` + write):
 *  1. refresh writer A creates the lock and pauses before its token is visible for longer than
 *     LICENSE_LOCK_STALE_MS (simulated by ageing the lock's mtime);
 *  2. recoverer B judges the empty lock stale, takes the claim for content "", re-verifies "" and pauses
 *     right before unlinking the lock;
 *  3. A's token becomes visible, A compares, passes stillHeld() and pauses right before its cache rename;
 *  4. B unlinks A's now-live lock, takes the lock itself and persists the refund (`valid:false`);
 *  5. A resumes and renames `valid:true` over the refund.
 * The fs wrapper only adds pause points (open 'wx' for the old create path, unlink, rename); the current code
 * reaches A's pause through the `afterLockFilePublished` seam instead (its lock is visible only complete).
 */

const hooks = vi.hoisted(() => ({
  /** Called right after a file is opened with 'wx' (old lock create path, and the current temp files). */
  afterOpenWx: null as null | ((file: string) => Promise<void>),
  beforeUnlink: null as null | ((file: string) => Promise<void>),
  beforeRename: null as null | ((from: string, to: string) => Promise<void>),
}));

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open = (async (file: Parameters<typeof actual.open>[0], flags?: string | number, mode?: number) => {
    const handle = await actual.open(file, flags, mode);
    if (flags === 'wx') await hooks.afterOpenWx?.(String(file));
    return handle;
  }) as typeof actual.open;
  const unlink: typeof actual.unlink = async file => {
    await hooks.beforeUnlink?.(String(file));
    return actual.unlink(file);
  };
  const rename: typeof actual.rename = async (from, to) => {
    await hooks.beforeRename?.(String(from), String(to));
    return actual.rename(from, to);
  };
  return { ...actual, default: { ...actual, open, unlink, rename }, open, unlink, rename };
});

const DAY = 24 * 60 * 60 * 1000;
const KEY = 'AAAA1111-BBBB2222-CCCC3333-REPT';

/**
 * A complete token written by this process: `<pid> <ISO time> <nonce> <hostname>\n`, checked through the
 * production parser so any real hostname (spaces, non-ASCII) is accepted, compared exactly to os.hostname().
 */
function expectCompleteToken(content: string | undefined): void {
  expect(content).toBeTypeOf('string');
  expect(content?.endsWith('\n')).toBe(true);
  const parsed = license.parseLockToken(content as string);
  expect(parsed).toMatchObject({ pid: process.pid, hostname: os.hostname() });
  expect(parsed?.nonce).toMatch(/^\S+$/);
  expect(content).toBe(`${parsed?.pid} ${parsed?.time} ${parsed?.nonce} ${parsed?.hostname}\n`);
}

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

const aged = () => new Date(Date.now() - 2 * LICENSE_LOCK_STALE_MS);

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
  dir = await mkdtemp(path.join(os.tmpdir(), 'a11ygate-license-publish-'));
  env = { XDG_CONFIG_HOME: dir } as unknown as NodeJS.ProcessEnv;
  guard = blockNetwork();
  hooks.afterOpenWx = null;
  hooks.beforeUnlink = null;
  hooks.beforeRename = null;
});
afterEach(async () => {
  expect(guard.attempts).toEqual([]);
  guard.restore();
  hooks.afterOpenWx = null;
  hooks.beforeUnlink = null;
  hooks.beforeRename = null;
  await rm(dir, { recursive: true, force: true });
});

describe('license lock publish (A11Y-R99)', () => {
  it('a refresh writer paused while creating its lock can never have it removed by age-based recovery (refund stands)', async () => {
    const lock = licenseLockFile({ env });
    const cache = licenseCacheFile({ env });
    await writeLicenseCache(record(), { env });
    const raw0 = await readFile(cache, 'utf8');

    // 1. A pauses while creating its lock (old code: lock visible empty; current code: visible complete).
    //    Its mtime is aged past LICENSE_LOCK_STALE_MS to stand for a long pause.
    const aCreate = gate();
    let aCreating = true;
    const pauseA = async () => {
      if (!aCreating) return;
      aCreating = false;
      await utimes(lock, aged(), aged());
      await aCreate.pause();
    };
    hooks.afterOpenWx = async file => { if (file === lock) await pauseA(); };
    // 3. A pauses right before its cache rename (after its compare and stillHeld()).
    const aRename = gate();
    let aRenamePending = true;
    hooks.beforeRename = async (_from, to) => {
      if (to === cache && aRenamePending) { aRenamePending = false; await aRename.pause(); }
    };
    const a = writeLicenseCacheIfUnchanged(record({ verifiedAt: new Date().toISOString() }), raw0, {
      env, afterLockFilePublished: async file => { if (file === lock) await pauseA(); },
    });
    await aCreate.hit;
    const contentWhileCreating = await readFile(lock, 'utf8');

    // 2. B (refund writer) tries the lock. Old code: judges the empty aged lock stale, claims "", re-verifies,
    //    and pauses right before unlinking the lock.
    const bUnlink = gate();
    let bUnlinkedLiveLock = false;
    hooks.beforeUnlink = async file => {
      if (file === lock && !bUnlinkedLiveLock && aRenamePending === false) return; // A's own release
      if (file === lock && !bUnlinkedLiveLock) { bUnlinkedLiveLock = true; await bUnlink.pause(); }
    };
    const revoked = { ...JSON.parse(raw0), valid: false, invalidReason: 'this purchase was refunded' } as LicenseCache;
    const b = writeLicenseCacheIfUnchanged(revoked, raw0, { env, lockWaitMs: 3_000 });
    const bReachedUnlink = await Promise.race([bUnlink.hit.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 500))]);

    // 3. A's token becomes visible; A compares, passes stillHeld() and pauses before its rename.
    aCreate.open();
    await aRename.hit;
    if (bReachedUnlink) {
      // 4. (old code) B removes A's live lock, takes the lock and persists the refund.
      bUnlink.open();
      expect(await b).toBe(true);
    }
    // 5. A resumes.
    aRename.open();
    const aResult = await a;
    const bResult = await b;

    // Whatever B reports, a refund it persisted is never overwritten by the stale refresh.
    if (bResult) expect(await readLicenseCache({ env })).toMatchObject({ valid: false });
    // Current code: the lock was complete from the moment it was visible, nothing removed it, and B just waited.
    expectCompleteToken(contentWhileCreating);
    expect(bReachedUnlink).toBe(false);
    expect(aResult).toBe(true);
    expect(existsSync(lock)).toBe(false);
    expect((await readdir(path.dirname(lock))).filter(name => /\.(recover|tmp)\./.test(name))).toEqual([]);
  }, 30_000);

  it('a lock or recovery claim file is never observed empty or partial: it is visible only with its full token', async () => {
    const lock = licenseLockFile({ env });
    await mkdir(path.dirname(lock), { recursive: true });
    // A dead same-host lock forces a recovery claim as well as a fresh lock.
    await writeFile(lock, `${await deadPid()} ${new Date().toISOString()} nonce ${os.hostname()}\n`, { mode: 0o600 });
    const seen: Array<{ file: string; content: string }> = [];
    const observe = async (file: string) => {
      if (file === lock || (file.startsWith(`${lock}.recover.`) && !file.includes('.tmp.'))) seen.push({ file, content: await readFile(file, 'utf8') });
    };
    hooks.afterOpenWx = observe; // old code: the file exists here before its token is written
    const published: Array<{ file: string; token: string }> = [];
    expect(await writeLicenseCacheIfUnchanged(record(), await readFile(licenseCacheFile({ env }), 'utf8').catch(() => undefined), {
      env, lockWaitMs: 2_000,
      afterLockFilePublished: async (file, token) => { published.push({ file, token }); await observe(file); },
    })).toBe(true);

    expect(seen.map(entry => entry.file)).toEqual(expect.arrayContaining([lock, expect.stringContaining('.recover.')]));
    for (const entry of seen) expectCompleteToken(entry.content);
    for (const { file, token } of published) {
      expectCompleteToken(token);
      expect(seen.find(entry => entry.file === file)?.content).toBe(token);
    }
    expect((await readdir(path.dirname(lock))).filter(name => /\.(recover|tmp)\./.test(name) || name.endsWith('.lock'))).toEqual([]);
  }, 30_000);

  it('an aged empty (legacy/corrupt) lock is still recovered, and a current writer never leaves one behind', async () => {
    const lock = licenseLockFile({ env });
    await mkdir(path.dirname(lock), { recursive: true });
    await writeFile(lock, '', { mode: 0o600 });
    await utimes(lock, aged(), aged());
    expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 2_000 })).toBe(true);
    expect(await readLicenseCache({ env })).toMatchObject({ key: KEY, valid: true });
    expect(existsSync(lock)).toBe(false);

    // A fresh (not aged) empty file is never recovered: the writer waits and does not write.
    await writeFile(lock, '', { mode: 0o600 });
    expect(await writeLicenseCacheIfUnchanged(record({ valid: false }), await readFile(licenseCacheFile({ env }), 'utf8'), { env, lockWaitMs: 200 })).toBe(false);
    expect(await readLicenseCache({ env })).toMatchObject({ valid: true });
  });

  // Codex round 2 on aecdcf6: a hostname with spaces made a live token unparseable (4 space-separated fields
  // expected), so a paused live holder's aged lock was removed by age-based recovery and a stale refresh
  // overwrote the refund. The hostname is now parsed as the token remainder.
  for (const host of ['local test host', 'local  test   host', 'hôte  local ünïcode']) {
    describe(`with os.hostname() = ${JSON.stringify(host)}`, () => {
      beforeEach(() => { vi.spyOn(os, 'hostname').mockReturnValue(host); });
      afterEach(() => { vi.restoreAllMocks(); });

      for (const wDelayMs of [0, 250]) it(`a live (aged) refresh holder paused after stillHeld() keeps its lock; the refund stands (refund writer starts after ${wDelayMs} ms)`, async () => {
        const lock = licenseLockFile({ env });
        const cache = licenseCacheFile({ env });
        await writeLicenseCache(record(), { env });
        const raw0 = await readFile(cache, 'utf8');

        // H: 503 refresh writer. Its lock is aged past LICENSE_LOCK_STALE_MS (a long pause); it passes its compare
        // and stillHeld(), then pauses right before its cache rename.
        const hRename = gate();
        let hRenamePending = true;
        hooks.beforeRename = async (_from, to) => {
          if (to === cache && hRenamePending) { hRenamePending = false; await hRename.pause(); }
        };
        let hLock = '';
        const h = writeLicenseCacheIfUnchanged(record({ lastAttemptAt: new Date().toISOString() }), raw0, {
          env, afterLockFilePublished: async (file, token) => {
            if (file === lock && !hLock) { hLock = token; await utimes(lock, aged(), aged()); }
          },
        });
        await hRename.hit;
        expect(hLock).toBe(`${process.pid} ${hLock.split(' ')[1]} ${hLock.split(' ')[2]} ${host}\n`);

        // H's live lock must never be unlinked while H is paused (only H's own release afterwards).
        let hPaused = true;
        let liveLockUnlinkedWhilePaused = 0;
        hooks.beforeUnlink = async file => {
          if (file === lock && hPaused && (await readFile(lock, 'utf8').catch(() => '')) === hLock) liveLockUnlinkedWhilePaused += 1;
        };

        // W: refund writer, retrying its compare-and-swap against the bytes on disk. Every attempt by W to publish
        // the lock is observed through the link() step (H's own link happened before this spy was installed).
        let wLockLinkEexist = 0;
        const link = fsCore.link.bind(fsCore);
        vi.spyOn(fsCore, 'link').mockImplementation(async (from, to) => {
          try {
            return await link(from, to);
          } catch (error) {
            if (String(to) === lock && (error as NodeJS.ErrnoException)?.code === 'EEXIST') wLockLinkEexist += 1;
            throw error;
          }
        });
        let wSettled = false;
        const w = (async () => {
          await new Promise(resolve => setTimeout(resolve, wDelayMs)); // scheduling variant: W starts late
          for (let attempt = 0; attempt < 5; attempt += 1) {
            const current = await readFile(cache, 'utf8');
            const revoked = { ...JSON.parse(current), valid: false, invalidReason: 'this purchase was refunded' } as LicenseCache;
            if (await writeLicenseCacheIfUnchanged(revoked, current, { env, lockWaitMs: 5_000 })) return true;
          }
          return false;
        })().finally(() => { wSettled = true; });
        // Synchronization point (no fixed sleep): H stays paused until W has provably attempted the aged live lock
        // AND finished judging it, i.e. either W was refused the lock twice (its first EEXIST was judged, and any
        // recovery ran, before the second attempt), or W already completed its write (aecdcf6: it removed H's lock
        // and persisted the refund). Bounded: fails instead of hanging.
        const syncDeadline = Date.now() + 15_000;
        while (!wSettled && wLockLinkEexist < 2) {
          if (Date.now() > syncDeadline) throw new Error('refund writer never attempted the lock');
          await new Promise(resolve => setTimeout(resolve, 2));
        }
        const lockWhileHPaused = await readFile(lock, 'utf8').catch(() => undefined);

        hPaused = false;
        hRename.open();
        const hResult = await h;
        expect(await w).toBe(true);

        // The refund stands (aecdcf6: W removed H's aged lock, wrote valid:false, then H renamed over it).
        expect(await readLicenseCache({ env })).toMatchObject({ valid: false, invalidReason: 'this purchase was refunded' });
        expect(lockWhileHPaused).toBe(hLock);
        expect(liveLockUnlinkedWhilePaused).toBe(0);
        expect(hResult).toBe(true);
        expect(existsSync(lock)).toBe(false);
        expect((await readdir(path.dirname(lock))).filter(name => /\.(recover|tmp)\./.test(name))).toEqual([]);
      }, 30_000);

      it('parseLockToken reads the hostname as the token remainder (only the trailing newline is dropped)', () => {
        const token = `${process.pid} ${new Date().toISOString()} 0f8e-nonce ${host}\n`;
        expect(license.parseLockToken(token)).toMatchObject({ pid: process.pid, nonce: '0f8e-nonce', hostname: host });
        expect(license.parseLockToken(`${process.pid} ${new Date().toISOString()} nonce ${host} \n`)?.hostname).toBe(`${host} `);
        expect(license.parseLockToken('')).toBeUndefined();
        expect(license.parseLockToken(`0 ${new Date().toISOString()} nonce ${host}\n`)).toBeUndefined();
        expect(license.parseLockToken(`x ${new Date().toISOString()} nonce ${host}\n`)).toBeUndefined();
        expect(license.parseLockToken(`${process.pid} yesterday nonce ${host}\n`)).toBeUndefined();
      });

      it('a dead same-host pid is still recovered; a dead pid from another (spaced) host never is', async () => {
        const lock = licenseLockFile({ env });
        await mkdir(path.dirname(lock), { recursive: true });
        for (const other of [`${host} other`, host.split(' ')[0], `${host} `, ` ${host}`]) {
          const foreign = `${await deadPid()} ${new Date().toISOString()} nonce ${other}\n`;
          await writeFile(lock, foreign, { mode: 0o600 });
          expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 })).toBe(false);
          expect(await readFile(lock, 'utf8')).toBe(foreign);
        }
        // Live pid on this host (however old): never recovered.
        const live = `${process.pid} ${new Date().toISOString()} nonce ${host}\n`;
        await writeFile(lock, live, { mode: 0o600 });
        await utimes(lock, aged(), aged());
        expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 })).toBe(false);
        expect(await readFile(lock, 'utf8')).toBe(live);
        expect(existsSync(licenseCacheFile({ env }))).toBe(false);

        await writeFile(lock, `${await deadPid()} ${new Date().toISOString()} nonce ${host}\n`, { mode: 0o600 });
        expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 2_000 })).toBe(true);
        expect(await readLicenseCache({ env })).toMatchObject({ key: KEY, valid: true });
        expect(existsSync(lock)).toBe(false);
        expect((await readdir(path.dirname(lock))).filter(name => /\.(recover|tmp)\./.test(name))).toEqual([]);
      }, 30_000);
    });
  }

  it('fails safe without writing when the filesystem does not support hard links (EPERM/ENOTSUP/ENOSYS)', async () => {
    for (const code of ['EPERM', 'ENOTSUP', 'ENOSYS']) {
      const spy = vi.spyOn(fsCore, 'link').mockRejectedValue(Object.assign(new Error(code), { code }));
      try {
        expect(await writeLicenseCacheIfUnchanged(record(), undefined, { env, lockWaitMs: 200 })).toBe(false);
      } finally {
        spy.mockRestore();
      }
      const cacheDir = path.dirname(licenseCacheFile({ env }));
      expect(existsSync(licenseCacheFile({ env }))).toBe(false);
      expect(existsSync(licenseLockFile({ env }))).toBe(false);
      expect((await readdir(cacheDir)).filter(name => name.includes('.tmp.'))).toEqual([]);
    }
  });
});
