import { createHash, randomUUID } from 'node:crypto';
import { promises as fsCore } from 'node:fs';
import { chmod, mkdir, open, readFile, rename as fsRename, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { writeFileAtomic } from './atomic-write';
import {
  GUMROAD_VERIFY_URL,
  LICENSE_CACHE_TTL_MS,
  LICENSE_OFFLINE_GRACE_DAYS,
  LICENSE_OFFLINE_GRACE_MS,
  LICENSE_PRO_CANCEL_GRACE_MS,
  LICENSE_RETRY_BACKOFF_MS,
  LICENSE_VERIFY_TIMEOUT_MS,
  TIERS_CONFIG,
  isConfigured,
  isEnforced,
  type TierId,
  type TiersConfig,
} from './license-config';

/** Subscription fields copied from the Gumroad purchase object. */
export type SubscriptionState = {
  cancelledAt: string | null;
  failedAt: string | null;
  endedAt: string | null;
};

export type LicenseCache = {
  schemaVersion: 1;
  key: string;
  productId: string;
  tier: TierId;
  verifiedAt: string;
  /** false after Gumroad said the key is unknown, refunded or charged back. */
  valid: boolean;
  invalidReason?: string;
  subscription: SubscriptionState;
  /** Time of the last refresh attempt that failed with a network error, timeout or 5xx (offline backoff). */
  lastAttemptAt?: string;
};

export type VerifyResult =
  | { kind: 'ok'; tier: TierId; productId: string; subscription: SubscriptionState }
  | { kind: 'invalid'; reason: string }
  | { kind: 'unavailable'; reason: string };

export type LicenseDeps = {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  now?: () => Date;
  platform?: NodeJS.Platform;
  config?: TiersConfig;
  /**
   * Test seam: awaited just before the locked compare-and-swap (lock + re-read + compare + rename), after the
   * temp file is written. Called before taking the lock, so a writer paused here never blocks other writers.
   */
  beforeCacheRename?: () => Promise<void>;
  /**
   * Test seam: awaited inside the locked section, after the compare passed and before the own-lock re-check
   * and the rename (a writer paused here holds the lock).
   */
  afterCacheCompare?: () => Promise<void>;
  /** Test seam: how long a writer waits for the license lock (default LICENSE_LOCK_WAIT_MS). */
  lockWaitMs?: number;
  /**
   * Test seam: awaited after a held lock file was judged stale (its exact content is passed) and before any
   * recovery step (claim, re-verify, unlink), so a test can change the lock file in between.
   */
  afterStaleLockJudged?: (staleContent: string) => Promise<void>;
  /**
   * Test seam: awaited after a lock (or recovery claim) file was published with its complete token and before
   * its creator does anything else; `file` is the published path and `token` the exact content it was given.
   */
  afterLockFilePublished?: (file: string, token: string) => Promise<void>;
};

type GumroadPurchase = {
  refunded?: boolean;
  chargebacked?: boolean;
  subscription_cancelled_at?: string | null;
  subscription_failed_at?: string | null;
  subscription_ended_at?: string | null;
};

/** Never print a full key: keep only the last four characters. */
export function maskKey(key: string): string {
  const trimmed = key.trim();
  return trimmed.length <= 8 ? '****' : `****${trimmed.slice(-4)}`;
}

/** $XDG_CONFIG_HOME/a11ygate, %APPDATA%\a11ygate on Windows, else ~/.config/a11ygate. */
export function licenseCacheFile(deps: LicenseDeps = {}): string {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const base = env.XDG_CONFIG_HOME
    || (platform === 'win32' && env.APPDATA)
    || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.config');
  return path.join(base, 'a11ygate', 'license.json');
}

function isCache(value: unknown): value is LicenseCache {
  const v = value as Partial<LicenseCache> | null;
  return !!v && typeof v === 'object' && v.schemaVersion === 1 && typeof v.key === 'string' && v.key !== ''
    && (v.tier === 'report' || v.tier === 'pro') && typeof v.productId === 'string' && typeof v.valid === 'boolean'
    && typeof v.verifiedAt === 'string' && !Number.isNaN(Date.parse(v.verifiedAt))
    && !!v.subscription && typeof v.subscription === 'object'
    && (v.lastAttemptAt === undefined || typeof v.lastAttemptAt === 'string');
}

/** Raw cache file text (undefined when missing or unreadable) plus the parsed record, if valid. */
async function readLicenseCacheRaw(deps: LicenseDeps): Promise<{ raw: string | undefined; cache: LicenseCache | undefined }> {
  let raw: string;
  try {
    raw = await readFile(licenseCacheFile(deps), 'utf8');
  } catch {
    return { raw: undefined, cache: undefined };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return { raw, cache: isCache(parsed) ? parsed : undefined };
  } catch {
    return { raw, cache: undefined };
  }
}

/** Missing, unreadable or corrupt cache files read as "no cache" (never a crash). */
export async function readLicenseCache(deps: LicenseDeps = {}): Promise<LicenseCache | undefined> {
  return (await readLicenseCacheRaw(deps)).cache;
}

export async function writeLicenseCache(cache: LicenseCache, deps: LicenseDeps = {}): Promise<void> {
  const file = licenseCacheFile(deps);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFileAtomic(file, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => {});
}

class LicenseCacheChanged extends Error {}

/** A writer waits at most this long for the license lock, then gives up without writing. */
export const LICENSE_LOCK_WAIT_MS = 5_000;
/**
 * Only a lock whose content cannot be parsed (a foreign, corrupt or legacy file: no current writer can create
 * one, see publishExclusive) is taken over by age, once its mtime is older than this. A parsed lock is never
 * taken over by age.
 */
export const LICENSE_LOCK_STALE_MS = 60_000;

/**
 * `<config dir>/a11ygate/license.json.lock`: published atomically with its complete content (temp file +
 * link, see publishExclusive), mode 0600, contents `pid time nonce hostname` (never the key; the hostname is
 * the token remainder and may contain spaces, see parseLockToken).
 */
export function licenseLockFile(deps: LicenseDeps = {}): string {
  return `${licenseCacheFile(deps)}.lock`;
}

const sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code !== 'ESRCH'; // EPERM: alive, owned by another user
  }
}

/**
 * Parses a lock/claim token as written by lockToken(): `<pid> <ISO time> <nonce> <hostname>\n`. pid, time and
 * nonce are strict (no spaces); the hostname is EVERYTHING after the third space, minus only the single trailing
 * newline, because os.hostname() may itself contain spaces (or several in a row), other whitespace or non-ASCII
 * characters. So a token written by this version always parses, whatever the hostname, and is then judged by pid liveness and
 * exact hostname equality only, never by age. Undefined for anything else (foreign, corrupt, empty content).
 */
export function parseLockToken(content: string): { pid: number; time: string; nonce: string; hostname: string } | undefined {
  const match = /^([1-9]\d*) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) (\S+) ([\s\S]*)$/.exec(content);
  if (!match) return undefined;
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid)) return undefined;
  const rest = match[4];
  return { pid, time: match[2], nonce: match[3], hostname: rest.endsWith('\n') ? rest.slice(0, -1) : rest };
}

/**
 * Whether a held lock (or recovery claim) file may be recovered: only if this host wrote it and its pid is no
 * longer running, or (unparseable content only) its mtime is older than LICENSE_LOCK_STALE_MS. A file from
 * another host or a live pid is never recovered, however old. Returns the exact content that was judged stale
 * (plus its inode), or undefined.
 *
 * Why age-based recovery of unparseable content can never remove a lock whose creator can still use it: every
 * lock and claim file is published by publishExclusive, i.e. it becomes visible (link) only with its complete
 * token already written, and its content is never changed afterwards. So no a11ygate writer of this version is
 * ever the creator of an empty, partial or otherwise unparseable lock or claim; such a file can only be foreign,
 * corrupt, or left by a pre-release build of this branch (no released version ever created this lock), and no
 * creator exists that could still pass stillHeld() on it (stillHeld compares against a complete token).
 */
async function judgeStaleLock(file: string): Promise<{ content: string; ino: number } | undefined> {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch {
    return undefined;
  }
  try {
    const [held, content] = await Promise.all([handle.stat(), handle.readFile('utf8')]);
    const parsed = parseLockToken(content);
    if (parsed) {
      return parsed.hostname === os.hostname() && !pidAlive(parsed.pid) ? { content, ino: held.ino } : undefined;
    }
    return Date.now() - held.mtimeMs > LICENSE_LOCK_STALE_MS ? { content, ino: held.ino } : undefined;
  } finally {
    await handle.close();
  }
}

/** How many levels of dead recovery claims (claim of a claim ...) are recovered before a writer just waits. */
const LICENSE_LOCK_RECOVERY_DEPTH = 3;

/**
 * `<file>.recover.<sha256(stale content) prefix>`: the O_EXCL claim that serializes recovery of ONE judged
 * stale content of `file`. Lock tokens contain a uuid and are never reused, so at most one live process can
 * ever hold the claim for a given dead token.
 */
export function licenseLockRecoveryFile(file: string, staleContent: string): string {
  return `${file}.recover.${createHash('sha256').update(staleContent).digest('hex').slice(0, 16)}`;
}

function lockToken(): string {
  return `${process.pid} ${new Date().toISOString()} ${randomUUID()} ${os.hostname()}\n`;
}

/** `link` is not supported on this filesystem: the lock cannot be taken safely, so nothing is written. */
class LicenseLockUnsupported extends Error {}

const LINK_UNSUPPORTED = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS']);

/**
 * Publishes `file` with exactly `token`, atomically and exclusively: the token is written to a unique temp file
 * next to it (`<file>.tmp.<uuid>`, mode 0600), which is then hard-linked to `file` (fails with EEXIST exactly
 * like O_EXCL); the temp file is removed in all cases. So `file` is never visible empty or partially written, and
 * its content never changes while it exists. False if `file` already exists. Throws LicenseLockUnsupported when
 * the filesystem has no hard links (the caller then gives up without writing, like a lock timeout).
 * Leftover temp files after a crash are harmless: nothing ever reads or judges them.
 */
async function publishExclusive(file: string, token: string, deps: LicenseDeps): Promise<boolean> {
  const tmp = `${file}.tmp.${randomUUID()}`;
  try {
    const handle = await open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(token, 'utf8');
    } finally {
      await handle.close();
    }
    try {
      // From node:fs (not node:fs/promises) on purpose: the publish step is not one of the fs calls that the
      // lock-recovery regression tests instrument for older revisions.
      await fsCore.link(tmp, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') return false;
      if (code && LINK_UNSUPPORTED.has(code)) throw new LicenseLockUnsupported(`hard links are not supported for ${file}`);
      throw error;
    }
  } finally {
    await unlink(tmp).catch(() => {});
  }
  await deps.afterLockFilePublished?.(file, token);
  return true;
}

/**
 * Stale-lock recovery (data consistency between concurrent writers). Removes `file` only if, while holding
 * the claim for exactly `stale.content`, the file still carries that exact content (and inode) and is still
 * judged stale; otherwise it is left alone. A lock file is never renamed, moved aside or linked back.
 * Returns whether a retry is worthwhile at once (false: a live recoverer holds the claim, so the caller waits).
 *
 * Why this cannot remove a newer (live) lock: a lock file with content C is unlinked only by (a) its holder,
 * whose token is C, or (b) the holder of the claim for C. Claims are O_EXCL, so at most one recoverer is
 * between "verify C" and "unlink" for a given C, and while it is there nobody else can remove the file that
 * carries C (its holder is dead). A newer lock carries a different token (fresh uuid), so the verify fails.
 * A claim whose holder died is itself recovered by the same rule (claim of the claim, bounded depth); a live
 * claim holder (even a paused one) is never recovered. Leftover claims for tokens that no longer exist are
 * harmless: they can only ever match that dead token.
 *
 * Invariant: a revoked/deactivated record (valid:false written by refund/deactivate under the lock) can never
 * be overwritten by a stale refresh holder, because recovery never removes or moves a live holder's lock, so
 * a holder's stillHeld() re-check before its rename is true only while no other writer could have written.
 * This relies on every lock and claim being published atomically with its complete, immutable token
 * (publishExclusive): a live creator's file is never empty or unparseable, so it is never judged stale by age
 * (the only token-independent rule), and a parsed token of a live pid is never judged stale at all. A recovery
 * claim is therefore only ever taken for content whose creator can no longer write.
 */
async function recoverStaleLock(
  file: string, stale: { content: string; ino: number }, deps: LicenseDeps, depth = 0,
): Promise<boolean> {
  const claim = licenseLockRecoveryFile(file, stale.content);
  const token = lockToken();
  if (!(await publishExclusive(claim, token, deps))) {
    // Another recoverer holds (or held) the claim for this exact content. Recover the claim only if its holder
    // is dead; then the caller simply retries from the start.
    const staleClaim = await judgeStaleLock(claim);
    return staleClaim !== undefined && depth < LICENSE_LOCK_RECOVERY_DEPTH && recoverStaleLock(claim, staleClaim, deps, depth + 1);
  }
  try {
    const again = await judgeStaleLock(file);
    if (!again || again.content !== stale.content || again.ino !== stale.ino) return true; // changed: just retry
    await unlink(file).catch(() => {});
    return true;
  } finally {
    if ((await readRawOrUndefined(claim)) === token) await unlink(claim).catch(() => {});
  }
}

/**
 * Runs `fn` while holding the cross-process license lock. Returns `{ locked: false }` without running `fn`
 * when the lock could not be acquired within the wait (the caller must then NOT write: the safe direction).
 * `fn` gets `stillHeld()`, which re-reads the lock file and must be true right before any write.
 * The lock file is always removed afterwards (if it is still ours), also when `fn` throws.
 */
export async function withLicenseLock<T>(
  deps: LicenseDeps, fn: (stillHeld: () => Promise<boolean>) => Promise<T>,
): Promise<{ locked: true; value: T } | { locked: false }> {
  const lock = licenseLockFile(deps);
  await mkdir(path.dirname(lock), { recursive: true, mode: 0o700 });
  const token = lockToken();
  const deadline = Date.now() + (deps.lockWaitMs ?? LICENSE_LOCK_WAIT_MS);
  try {
    for (;;) {
      if (await publishExclusive(lock, token, deps)) break;
      const stale = await judgeStaleLock(lock);
      if (stale) {
        await deps.afterStaleLockJudged?.(stale.content);
        if (await recoverStaleLock(lock, stale, deps) && Date.now() < deadline) continue;
      }
      if (Date.now() >= deadline) return { locked: false };
      await sleep(5 + Math.floor(Math.random() * 20));
    }
  } catch (error) {
    if (error instanceof LicenseLockUnsupported) return { locked: false }; // fail safe: never write without the lock
    throw error;
  }
  const stillHeld = async () => (await readRawOrUndefined(lock)) === token;
  try {
    return { locked: true, value: await fn(stillHeld) };
  } finally {
    if (await stillHeld()) await unlink(lock).catch(() => {});
  }
}

async function readRawOrUndefined(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Compare-and-swap write of the cache file, serialized across processes by the license lock. The new content
 * goes to a temp file; then (after the `beforeCacheRename` test seam) the lock is taken, the target re-read,
 * and the rename happens only if the target still holds exactly `expectedRaw` (undefined = the file must not
 * exist) and `stillCurrent` (if given) agrees; the lock is released afterwards. Otherwise, or if the lock
 * cannot be acquired in time, nothing is written and false is returned, so a newer state (a revocation, a
 * deactivate removal) always stays in place. Other I/O errors are thrown.
 */
export async function writeLicenseCacheIfUnchanged(
  cache: LicenseCache, expectedRaw: string | undefined, deps: LicenseDeps = {}, stillCurrent?: () => Promise<boolean>,
): Promise<boolean> {
  const file = licenseCacheFile(deps);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    await writeFileAtomic(file, `${JSON.stringify(cache, null, 2)}\n`, {
      mode: 0o600,
      rename: async (from, to) => {
        await deps.beforeCacheRename?.();
        const swapped = await withLicenseLock(deps, async stillHeld => {
          if ((await readRawOrUndefined(to)) !== expectedRaw || (stillCurrent && !(await stillCurrent()))) return false;
          await deps.afterCacheCompare?.();
          if (!(await stillHeld())) return false; // defence in depth: never rename without our own lock
          await fsRename(from, to);
          return true;
        });
        if (!swapped.locked || !swapped.value) throw new LicenseCacheChanged();
      },
    });
  } catch (error) {
    if (error instanceof LicenseCacheChanged) return false;
    throw error;
  }
  await chmod(file, 0o600).catch(() => {});
  return true;
}

/**
 * Sibling marker written by every `license deactivate` (even when there was no license.json), with a fresh
 * nonce each time. `license activate` compares it before and after the Gumroad request, so a deactivate that
 * ran mid-flight is detected even when license.json did not exist at the start. Readers never use it as a
 * license: license.json alone holds the stored license.
 */
export function licenseDeactivationMarkerFile(deps: LicenseDeps = {}): string {
  return path.join(path.dirname(licenseCacheFile(deps)), 'license.deactivated');
}

async function readDeactivationMarker(deps: LicenseDeps): Promise<string | undefined> {
  try {
    return await readFile(licenseDeactivationMarkerFile(deps), 'utf8');
  } catch {
    return undefined;
  }
}

/**
 * Removes license.json (returns whether it existed) and always leaves a fresh deactivation marker, both under
 * the license lock so no concurrent compare-and-swap can land between them. 'locked': the lock could not be
 * acquired in time and nothing was changed.
 */
export async function removeLicenseCache(deps: LicenseDeps = {}): Promise<boolean | 'locked'> {
  const file = licenseCacheFile(deps);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const now = (deps.now ?? (() => new Date()))();
  const result = await withLicenseLock(deps, async stillHeld => {
    if (!(await stillHeld())) return 'locked' as const;
    await writeFileAtomic(licenseDeactivationMarkerFile(deps), `${JSON.stringify({ deactivatedAt: now.toISOString(), nonce: randomUUID() })}\n`, { mode: 0o600 });
    if (!(await stillHeld())) return 'locked' as const;
    try {
      await unlink(file);
      return true;
    } catch {
      return false;
    }
  });
  return result.locked ? result.value : 'locked';
}

function subscriptionOf(purchase: GumroadPurchase | undefined): SubscriptionState {
  return {
    cancelledAt: purchase?.subscription_cancelled_at ?? null,
    failedAt: purchase?.subscription_failed_at ?? null,
    endedAt: purchase?.subscription_ended_at ?? null,
  };
}

/**
 * Pro subscription rule (Gumroad purchase fields):
 * - subscription_failed_at set (payment failed): inactive at once.
 * - subscription_ended_at set: active until that time, inactive from then on (unparseable: inactive).
 * - subscription_cancelled_at set and no ended_at: the buyer keeps the paid period, so the key stays
 *   active until cancelled_at + LICENSE_PRO_CANCEL_GRACE_MS (35 days, longer than one monthly period),
 *   then inactive (unparseable: inactive).
 */
export function subscriptionActive(sub: SubscriptionState, now: Date): boolean {
  if (sub.failedAt) return false;
  if (sub.endedAt) {
    const ended = Date.parse(sub.endedAt);
    return !Number.isNaN(ended) && now.getTime() < ended;
  }
  if (sub.cancelledAt) {
    const cancelled = Date.parse(sub.cancelledAt);
    return !Number.isNaN(cancelled) && now.getTime() < cancelled + LICENSE_PRO_CANCEL_GRACE_MS;
  }
  return true;
}

const UNKNOWN_KEY = 'this license key does not exist for this product';
const UNREADABLE = 'the license server sent an unreadable answer';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type ProductResult =
  | { status: 'ok'; purchase: GumroadPurchase }
  | { status: 'invalid'; reason: string; definitive: boolean }
  | { status: 'unavailable'; reason: string };

/**
 * One Gumroad answer, validated strictly:
 * - network error, timeout, 5xx, 408 or 429: unavailable.
 * - any other 4xx, or `success: false`: invalid (unknown key). `definitive` stays false here because the
 *   key may belong to the other product; verifyLicense upgrades it for the product the key was verified against.
 * - `success: true` with a purchase object: refunded / charged back are definitive negatives, else ok.
 * - anything else (unreadable JSON, null, non-object, `success: true` without a purchase object):
 *   unavailable, so offline grace can apply. It never grants access and never throws.
 */
async function verifyProduct(key: string, productId: string, deps: LicenseDeps): Promise<ProductResult> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  let response: Response;
  try {
    response = await doFetch(GUMROAD_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ product_id: productId, license_key: key, increment_uses_count: 'false' }).toString(),
      signal: AbortSignal.timeout(LICENSE_VERIFY_TIMEOUT_MS),
    });
  } catch (error) {
    const name = (error as Error)?.name;
    return { status: 'unavailable', reason: name === 'TimeoutError' || name === 'AbortError' ? 'the license server did not answer in time' : 'the license server could not be reached' };
  }
  if (response.status >= 500 || response.status === 408 || response.status === 429) return { status: 'unavailable', reason: `the license server answered HTTP ${response.status}` };
  if (!response.ok) return { status: 'invalid', reason: UNKNOWN_KEY, definitive: false };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { status: 'unavailable', reason: UNREADABLE };
  }
  if (!isObject(body)) return { status: 'unavailable', reason: UNREADABLE };
  if (body.success === false) return { status: 'invalid', reason: UNKNOWN_KEY, definitive: false };
  if (body.success !== true || !isObject(body.purchase)) return { status: 'unavailable', reason: UNREADABLE };
  const purchase = body.purchase as GumroadPurchase;
  if (purchase.refunded === true) return { status: 'invalid', reason: 'this purchase was refunded', definitive: true };
  if (purchase.chargebacked === true) return { status: 'invalid', reason: 'this purchase was charged back', definitive: true };
  return { status: 'ok', purchase };
}

/**
 * Verify a key against the report product, then the Pro product. The first product that accepts the
 * key decides the tier. A definitive negative wins over an outage on the other product:
 * - refunded or charged back on any product, or
 * - a hard 4xx / `success: false` from `knownProductId` (the product the key was last verified against).
 * Network errors, timeouts, 5xx and malformed answers make the result "unavailable" only when no
 * product gave a definitive answer.
 */
export async function verifyLicense(key: string, deps: LicenseDeps & { knownProductId?: string } = {}): Promise<VerifyResult> {
  const config = deps.config ?? TIERS_CONFIG;
  let unavailable: string | undefined;
  let definitive: string | undefined;
  for (const id of ['report', 'pro'] as const) {
    const tier = config.tiers.find(t => t.id === id);
    if (!tier) continue;
    const result = await verifyProduct(key.trim(), tier.gumroadProductId, deps);
    if (result.status === 'ok') return { kind: 'ok', tier: id, productId: tier.gumroadProductId, subscription: subscriptionOf(result.purchase) };
    if (result.status === 'unavailable') unavailable ??= result.reason;
    else if (result.definitive || (deps.knownProductId !== undefined && tier.gumroadProductId === deps.knownProductId)) definitive ??= result.reason;
  }
  if (definitive) return { kind: 'invalid', reason: definitive };
  if (unavailable) return { kind: 'unavailable', reason: unavailable };
  return { kind: 'invalid', reason: UNKNOWN_KEY };
}

export function cacheFromVerify(key: string, result: Extract<VerifyResult, { kind: 'ok' }>, now: Date): LicenseCache {
  return { schemaVersion: 1, key: key.trim(), productId: result.productId, tier: result.tier, verifiedAt: now.toISOString(), valid: true, subscription: result.subscription };
}

/** A definitive negative replaces any previously valid record for the same key. */
function invalidatedCache(cache: LicenseCache, reason: string, now: Date): LicenseCache {
  const { lastAttemptAt: _dropped, ...rest } = cache;
  void _dropped;
  return { ...rest, valid: false, invalidReason: reason, verifiedAt: now.toISOString() };
}

/** Entitled tier of a valid cache record right now: "pro" only while the subscription is active. */
export function effectiveTier(cache: Pick<LicenseCache, 'tier' | 'valid' | 'subscription'>, now: Date): TierId | undefined {
  if (!cache.valid) return undefined;
  if (cache.tier === 'pro') return subscriptionActive(cache.subscription, now) ? 'pro' : undefined;
  return 'report';
}

export type ResolvedLicense =
  | { kind: 'none' }
  | { kind: 'entitled'; tier: TierId; key: string; source: 'env' | 'stored'; offline?: boolean }
  | { kind: 'not-entitled'; key: string; source: 'env' | 'stored'; reason: string };

/**
 * The single license lookup for gated commands. Env A11YGATE_LICENSE_KEY wins over the stored key.
 * Re-verifies at most once per LICENSE_CACHE_TTL_MS; honours a cache younger than the offline grace
 * when the server is unavailable; after a failed refresh it does not ask again for LICENSE_RETRY_BACKOFF_MS.
 * A stored key's cache is updated; an env-only key is not written to disk.
 *
 * Every write is conditional: just before writing, the cache file is re-read and the write happens only
 * if the file still holds exactly the bytes read at the start. If `license deactivate` removed it, or
 * another process wrote a newer record while the verify request was in flight, nothing is written and
 * the result is judged from the current file instead (see docs/licensing.md).
 * Exception: a definitive invalid answer (unknown key, refund, chargeback, hard 4xx) overwrites a changed
 * file that still holds a valid record for the same key (e.g. a concurrent 503 only added lastAttemptAt).
 */
export async function resolveLicense(deps: LicenseDeps = {}): Promise<ResolvedLicense> {
  const env = deps.env ?? process.env;
  const now = (deps.now ?? (() => new Date()))();
  const { raw: startRaw, cache: stored } = await readLicenseCacheRaw(deps);
  const envKey = env.A11YGATE_LICENSE_KEY?.trim();
  const key = envKey || stored?.key;
  if (!key) return { kind: 'none' };
  const source = envKey ? 'env' : 'stored';
  const cache = stored && stored.key === key ? stored : undefined;
  const age = cache ? now.getTime() - Date.parse(cache.verifiedAt) : Infinity;

  const judgeFor = (licenseKey: string, src: 'env' | 'stored', record: LicenseCache, offline?: boolean): ResolvedLicense => {
    const tier = effectiveTier(record, now);
    if (tier) return { kind: 'entitled', tier, key: licenseKey, source: src, ...(offline ? { offline } : {}) };
    return { kind: 'not-entitled', key: licenseKey, source: src, reason: record.valid ? 'the Pro subscription is cancelled, failed or ended' : (record.invalidReason ?? 'the license is not valid') };
  };
  const judge = (record: LicenseCache, offline?: boolean): ResolvedLicense => judgeFor(key, source, record, offline);
  const staleReason = (reason: string) => `${reason} and the last successful check is older than ${LICENSE_OFFLINE_GRACE_DAYS} days`;

  /**
   * Writes `record` only if the cache file still holds what was read at the start. Returns undefined when
   * written. Otherwise nothing is written and the verdict comes from the current on-disk state (no network
   * call): a record for the same key (env or stored source alike) is judged as it is now, so a newer
   * revocation wins over the stale start-of-call record. 'gone' means an env key no longer has any on-disk
   * record (deleted, or replaced by another key): only a fresh successful verify may entitle it then.
   */
  const writeIfUnchanged = async (record: LicenseCache): Promise<ResolvedLicense | 'gone' | undefined> => {
    // Compare-and-swap at rename time; an unrelated I/O error is ignored as before (treated as written).
    if (await writeLicenseCacheIfUnchanged(record, startRaw, deps).catch(() => true)) return undefined;
    const current = await readLicenseCacheRaw(deps);
    const onDisk = current.cache;
    if (!onDisk || (envKey && onDisk.key !== envKey)) {
      // Deactivated (or replaced by another key) while verifying.
      return envKey ? 'gone' : { kind: 'none' };
    }
    const diskAge = now.getTime() - Date.parse(onDisk.verifiedAt);
    if (!onDisk.valid) return judgeFor(onDisk.key, source, onDisk);
    if (diskAge >= 0 && diskAge < LICENSE_CACHE_TTL_MS) return judgeFor(onDisk.key, source, onDisk);
    if (diskAge >= 0 && diskAge < LICENSE_OFFLINE_GRACE_MS) return judgeFor(onDisk.key, source, onDisk, true);
    return { kind: 'not-entitled', key: onDisk.key, source, reason: staleReason('the stored license changed during the check') };
  };

  if (cache && age >= 0 && age < LICENSE_CACHE_TTL_MS) return judge(cache);

  // Retry backoff: after a failed refresh, gated commands do not ask Gumroad again for
  // LICENSE_RETRY_BACKOFF_MS (24 h), whether the offline grace still applies or not.
  const inGrace = !!cache && age >= 0 && age < LICENSE_OFFLINE_GRACE_MS;
  const lastAttempt = cache?.lastAttemptAt ? Date.parse(cache.lastAttemptAt) : NaN;
  const sinceAttempt = now.getTime() - lastAttempt;
  if (cache && sinceAttempt >= 0 && sinceAttempt < LICENSE_RETRY_BACKOFF_MS) {
    if (inGrace) return judge(cache, true);
    return { kind: 'not-entitled', key, source, reason: staleReason(`the license server was unavailable at the last check (${cache.lastAttemptAt}; the next check is at most once per 24 hours, or run a11ygate license activate <key>)`) };
  }

  const result = await verifyLicense(key, { ...deps, knownProductId: cache?.productId });
  if (result.kind === 'ok') {
    const record = cacheFromVerify(key, result, now);
    if (source === 'stored' || cache) {
      const changed = await writeIfUnchanged(record);
      // A fresh successful verify entitles an env key even when its on-disk record disappeared.
      if (changed && changed !== 'gone') return changed;
    }
    return judge(record);
  }
  if (result.kind === 'invalid') {
    // A definitive negative revokes whatever valid record for the same key is on disk NOW, whether this call
    // started with a cache or not (e.g. an env-key lookup while `license activate` stored the same key, or a
    // concurrent 503 that only added lastAttemptAt). Every write is compare-and-swap against the bytes just
    // re-read, retried if they change again. It never recreates a removed file (deactivate wins), never
    // touches another key's record, and keeps a newer invalid record for this key.
    const notEntitled: ResolvedLicense = { kind: 'not-entitled', key, source, reason: result.reason };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await readLicenseCacheRaw(deps);
      const onDisk = current.cache;
      if (!onDisk) return envKey || current.raw === startRaw ? notEntitled : { kind: 'none' };
      if (onDisk.key !== key) {
        if (envKey) return notEntitled;
        const changed = await writeIfUnchanged(invalidatedCache(onDisk, result.reason, now));
        return changed && changed !== 'gone' ? changed : notEntitled;
      }
      if (!onDisk.valid && current.raw !== startRaw) return judge(onDisk);
      if (await writeLicenseCacheIfUnchanged(invalidatedCache(onDisk, result.reason, now), current.raw, deps).catch(() => true)) return notEntitled;
    }
    return notEntitled;
  }
  if (cache) {
    const changed = await writeIfUnchanged({ ...cache, lastAttemptAt: now.toISOString() });
    if (changed === 'gone') {
      // The record this grace would rest on was removed during the check: no grace for the env key.
      return { kind: 'not-entitled', key, source, reason: `${result.reason} and this key has no verified record on this machine any more (the license file changed during the check)` };
    }
    if (changed) return changed;
  }
  if (cache && inGrace) return judge(cache, true);
  return {
    kind: 'not-entitled', key, source,
    reason: cache ? staleReason(result.reason) : `${result.reason} and this key has never been verified on this machine`,
  };
}

const LICENSE_HELP = `Usage:
  a11ygate license activate <key>   Verify a license key with Gumroad and store it on this machine
  a11ygate license status           Show the stored or A11YGATE_LICENSE_KEY license (offline)
  a11ygate license deactivate       Remove the stored license from this machine

The CLI and web checker are free. A license unlocks the paid tiers listed in docs/licensing.md.
A11YGATE_LICENSE_KEY (for CI secrets) wins over the stored key. Keys are never printed in full.
The stored file is <config dir>/a11ygate/license.json (XDG_CONFIG_HOME, APPDATA or ~/.config), mode 0600.
${AUTOMATED_TESTING_DISCLAIMER}
`;

const LICENSE_UNKNOWN_COMMAND = 'Unknown license command. Use: a11ygate license activate <key> | status | deactivate\n'
  + 'To activate a key, run: a11ygate license activate <key>\n';

export type LicenseIo = LicenseDeps & { stdout?: (chunk: string) => void; stderr?: (chunk: string) => void };

function tierName(id: TierId, config: TiersConfig): string {
  return config.tiers.find(t => t.id === id)?.name ?? id;
}

export async function runLicense(argv: readonly string[], io: LicenseIo = {}): Promise<number> {
  const stdout = io.stdout ?? ((chunk: string) => process.stdout.write(chunk));
  const stderr = io.stderr ?? ((chunk: string) => process.stderr.write(chunk));
  const config = io.config ?? TIERS_CONFIG;
  const now = (io.now ?? (() => new Date()))();
  const env = io.env ?? process.env;
  // Every license command output (success or failure) ends with the standard disclaimer line.
  const end = (out: (chunk: string) => void, code: number): number => {
    out(`${AUTOMATED_TESTING_DISCLAIMER}\n`);
    return code;
  };
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    (argv.length === 0 ? stderr : stdout)(LICENSE_HELP);
    return argv.length === 0 ? 2 : 0;
  }
  const [command, ...rest] = argv;
  if (command === 'activate') {
    const key = rest[0]?.trim();
    if (!key || rest.length > 1) {
      stderr('Usage: a11ygate license activate <key>\n');
      return end(stderr, 2);
    }
    if (!isConfigured(config)) {
      stdout('Paid tiers are not configured in this build, so every command is free. Nothing was stored.\n');
      return end(stdout, 0);
    }
    const { raw: startRaw, cache: known } = await readLicenseCacheRaw(io);
    const startMarker = await readDeactivationMarker(io);
    const result = await verifyLicense(key, { ...io, knownProductId: known && known.key === key ? known.productId : undefined });
    // Conditional write: if another license command (e.g. deactivate) changed the file while Gumroad was
    // answering, nothing is written and the user re-runs activate. The key is never printed.
    // Both license.json and the deactivation marker are compared: a deactivate always rewrites the marker,
    // so it is detected even when license.json did not exist when activate started.
    const changedDuringActivation = async (): Promise<boolean> =>
      (await readLicenseCacheRaw(io)).raw !== startRaw || (await readDeactivationMarker(io)) !== startMarker;
    const LICENSE_FILE_CHANGED = 'The license file changed during activation (another a11ygate license command ran). Nothing was stored. Re-run a11ygate license activate <key>.\n';
    if (result.kind === 'ok') {
      const record = cacheFromVerify(key, result, now);
      // Checked again at rename time (compare-and-swap), so a deactivate that lands after this check still wins.
      if (await changedDuringActivation()
        || !(await writeLicenseCacheIfUnchanged(record, startRaw, io, async () => (await readDeactivationMarker(io)) === startMarker))) {
        stderr(LICENSE_FILE_CHANGED);
        return end(stderr, 2);
      }
      const active = effectiveTier(record, now);
      stdout(`Activated ${tierName(result.tier, config)} license ${maskKey(key)}.\n`);
      if (!active) stdout('The Pro subscription is cancelled, failed or ended, so Pro commands stay locked.\n');
      stdout(`Stored in ${licenseCacheFile(io)}.\n`);
      return end(stdout, 0);
    }
    if (result.kind === 'invalid') {
      // A now-invalid key must not keep a previously valid cache for the same key, even if a concurrent
      // refresh only added lastAttemptAt meanwhile. A removed file stays removed; another key's record and
      // an already-invalid record for this key are kept.
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const current = await readLicenseCacheRaw(io);
        const stored = current.cache;
        if (!stored || stored.key !== key || !stored.valid) break;
        if (await writeLicenseCacheIfUnchanged(invalidatedCache(stored, result.reason, now), current.raw, io)) break;
      }
    }
    stderr(result.kind === 'invalid'
      ? `License ${maskKey(key)} was not activated: ${result.reason}.\n`
      : `License ${maskKey(key)} was not activated: ${result.reason}. Try again later.\n`);
    return end(stderr, 2);
  }
  if (command === 'status') {
    const stored = await readLicenseCache(io);
    const envKey = env.A11YGATE_LICENSE_KEY?.trim();
    stdout(`Enforcement: ${isEnforced(config) ? 'on'
      : isConfigured(config) ? 'off (enforcementEnabled is false in config/pricing-tiers.json; every command is free)'
        : 'off (paid tiers not configured; every command is free)'}\n`);
    if (!envKey && !stored) {
      stdout('License: none. Run a11ygate license activate <key>.\n');
      return end(stdout, 0);
    }
    const key = (envKey || stored?.key) as string;
    stdout(`License: ${maskKey(key)} (${envKey ? 'A11YGATE_LICENSE_KEY' : 'stored'})\n`);
    const record = stored && stored.key === key ? stored : undefined;
    if (!record) {
      stdout('Not verified on this machine yet; the next paid command verifies it.\n');
      return end(stdout, 0);
    }
    const tier = effectiveTier(record, now);
    stdout(`Tier: ${tierName(record.tier, config)}${tier ? '' : ' (not active)'}\n`);
    if (!record.valid && record.invalidReason) stdout(`Reason: ${record.invalidReason}\n`);
    if (record.tier === 'pro') stdout(`Subscription: ${subscriptionActive(record.subscription, now) ? 'active' : 'cancelled, failed or ended'}\n`);
    stdout(`Last verified: ${record.verifiedAt}\n`);
    if (record.lastAttemptAt) stdout(`Last failed check: ${record.lastAttemptAt} (license server unavailable)\n`);
    return end(stdout, 0);
  }
  if (command === 'deactivate') {
    const removed = await removeLicenseCache(io);
    if (removed === 'locked') {
      stderr(`The license file is locked by another a11ygate process. Nothing was removed. Try again in a few seconds. If no other a11ygate process is running (on this machine or any machine sharing this config dir), you can delete the lock file manually: ${licenseLockFile(io)}\n`);
      return end(stderr, 2);
    }
    stdout(removed ? 'Removed the stored license from this machine.\n' : 'No stored license on this machine.\n');
    if (env.A11YGATE_LICENSE_KEY?.trim()) stdout('A11YGATE_LICENSE_KEY is still set in this environment.\n');
    return end(stdout, 0);
  }
  // Fixed text: the unrecognized token is never echoed, because it may be a pasted license key.
  stderr(LICENSE_UNKNOWN_COMMAND);
  return end(stderr, 2);
}
