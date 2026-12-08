# Paid tiers and license keys (A11Y-R99)

Automated testing only. Not a WCAG audit, certification or legal advice.

The CLI and the web checker are free. Two paid tiers are sold on Gumroad, which issues a license key per purchase.

| Tier | Price | Unlocks |
| --- | --- | --- |
| Free | $0 | Everything not listed below: the regression gate (`a11ygate --current … --baseline …`, `a11ygate ci --current …`), `scan`, `doctor`, `init`, `config validate`, `baseline`, `review`, `report` (Markdown/JSON), `export tickets`, `estimate`, `prospect`, `outreach`, `pilot report`, the web checker, the GitHub Action gate |
| Full report | $19 one-time | `a11ygate report pdf` (PDF report) and `a11ygate evidence pack` (evidence pack export) |
| Pro | $9/month | Everything in Full report, plus `a11ygate ci --projects` (multi-project CI runs) and `a11ygate trend` (history across evidence packs) |

`--help` of every command stays free. Model-written fixes are not gated: the CLI does not generate fixes today (`doctor --model-fixes` is a read-only check and the Action's suggestions are opt-in per repository), so there is no autofix command to put behind Pro yet. When in doubt a command stays free.

## Enforcement switch

The tier values live in one file, [`config/pricing-tiers.json`](../config/pricing-tiers.json). It is bundled into the CLI by `packages/cli/build.mjs` and read by the web pricing page.

The real Gumroad products are filled in (Full report: product `L6clEPfSDNShq_aniVUD-w==`, <https://eliranbardavid.gumroad.com/l/fxxzo>; Pro: product `njEC1JGbe5gAo8tW52tilA==`, <https://eliranbardavid.gumroad.com/l/sgxicw>). **Enforcement is on** as of 2026-12-08 (owner approval), through one explicit switch in the same file:

```json
"enforcementEnabled": true
```

Enforcement is on only when every product id and checkout URL is real (no `REPLACE…` placeholder, `isConfigured()`) **and** `enforcementEnabled` is the boolean `true` (`isEnforced()` in `packages/cli/src/license-config.ts`). With enforcement on, `a11ygate report pdf` and `a11ygate evidence pack` need a Full report or Pro license, and `a11ygate ci --projects` and `a11ygate trend` need a Pro license. The CLI's other commands and the web checker stay free. Setting `enforcementEnabled` back to `false` (then `npm run cli:build`) turns every gated command free again: the license check then reads no license file and makes no network request (the commands still read their own inputs as usual).

Both prerequisites below were met on 2026-12-08:

1. the "License key" block is added on **both** Gumroad products (product → Content → Insert → License key; on 2026-12-08 both public product pages reported `is_licensed: true`, read from the public pages), and
2. one real key (a Pro test purchase by the owner) was verified on 2026-12-08 20:46 UTC with the repository build of the CLI (main `941c18b`): `a11ygate license activate <key>` printed "Activated Pro license ****BE54" (exit 0) and `a11ygate license status` printed "License: ****BE54 (stored)", "Tier: Pro", "Subscription: active" (exit 0). `activate` tries the Full report product first, then Pro, so the key validated against the Pro product (`sgxicw`). Only the last four characters of the key are recorded here.

This is a repository config value, not an environment variable. There is no environment variable that bypasses enforcement once it is on.

## Commands

```sh
a11ygate license activate <key>
a11ygate license status
a11ygate license deactivate
```

- `activate` verifies the key against the Full report product, then the Pro product, and stores the result.
- `status` is offline: it prints the masked key, its source, tier, subscription state and last check.
- `deactivate` removes the stored file and always writes a sibling marker `<config dir>/a11ygate/license.deactivated` (a timestamp plus a random nonce, mode 0600), even when there was no stored file. The marker is never read as a license; `status` and gated commands ignore it. Gumroad has no public "release a seat" endpoint, so nothing is sent.
- `A11YGATE_LICENSE_KEY` (for CI secrets) wins over the stored key. An environment-only key is verified on each gated run that has no matching cache and is not written to disk.
- Keys are never printed in full: output shows `****` plus the last four characters.
- The output of `activate`, `status` and `deactivate` (success and failure) ends with the standard disclaimer line.

## Verification

`POST https://api.gumroad.com/v2/licenses/verify` with form fields `product_id`, `license_key` and `increment_uses_count=false`. This endpoint is public; no token or secret is used or stored. Each request has a 5 second timeout.

A key is **invalid** when `success` is false (unknown key, HTTP 404), or `purchase.refunded` or `purchase.chargebacked` is true. A hard 4xx answer (400, 401, 403, 404) or `success: false` from the product the key was last verified against revokes a cached license immediately, even if the other product is down; the cache is overwritten as invalid and no offline grace applies. HTTP 408/429 count as "unavailable". Answers are validated strictly: a success needs `success: true` **and** a `purchase` object. A missing purchase, `null`, a non-object or unreadable body never grants access; it counts as "unavailable" (offline grace may apply). An unrecognized `license` subcommand prints a fixed usage message and never echoes the argument, so a key pasted without `activate` is not printed.

A Pro key's subscription rule (`subscriptionActive()` in `packages/cli/src/license.ts`):

- `subscription_failed_at` set (payment failed): **inactive at once**.
- `subscription_ended_at` set: active until that time, inactive from then on.
- `subscription_cancelled_at` set and no `subscription_ended_at`: the buyer keeps the period already paid for, so the key stays active until `subscription_cancelled_at` + 35 days (`LICENSE_PRO_CANCEL_GRACE_DAYS`, longer than one monthly period), then inactive.
- An unparseable date counts as inactive.

A lapsed Pro key also stops unlocking the Full report commands.

A key is checked against both products. A definitive negative from one product (`success: true` but refunded or charged back) wins over an outage on the other: the key is invalid and a previously valid cache for it is overwritten as invalid. An outage counts as "license server unavailable" only when no product gave a definitive answer. Re-running `a11ygate license activate` on a key that is now refunded also overwrites its previously valid cache.

## Cache, TTL and offline grace

The cache file is `$XDG_CONFIG_HOME/a11ygate/license.json`, `%APPDATA%\a11ygate\license.json` on Windows, otherwise `~/.config/a11ygate/license.json` (macOS included). The directory is created with mode 0700 and the file is written atomically with mode 0600. It holds `{ key, productId, tier, verifiedAt, valid, subscription }`. A missing or corrupt file reads as "no license".

- A gated command re-verifies at most once every 24 hours (`LICENSE_CACHE_TTL_MS`).
- If Gumroad cannot be reached (network error, timeout or HTTP 5xx), a successful check younger than 7 days (`LICENSE_OFFLINE_GRACE_DAYS`) is honoured. Older, or never verified on this machine: the command is refused with the reason.
- A failed refresh is recorded as `lastAttemptAt` in the cache file. Gated commands then ask Gumroad again at most once every 24 hours (`LICENSE_RETRY_BACKOFF_MS`), both while the 7-day grace still applies (the command runs offline) and after it expired (the command is refused with the reason). Invocations in between make no network call. A successful check clears `lastAttemptAt`.
- To force a re-check (for example after renewing a subscription), run `a11ygate license activate <key>`: it always verifies with Gumroad.
- Writes are conditional. Just before `resolveLicense` writes the cache (after a successful, invalid or failed check), it re-reads the file and writes only if the file still holds exactly the bytes it read before the request. If `a11ygate license deactivate` removed the file meanwhile, the stored license stays removed (the command sees no license, unless `A11YGATE_LICENSE_KEY` is set). If another process wrote a newer record (for example a revocation), that record is kept and judged instead. The check is compare-and-swap **at rename time**: the new content is written to a temp file, then the target is re-read immediately before the atomic rename, and the rename is aborted (temp file removed, newer state kept) if the target no longer holds the expected bytes or is gone. So a slow 503 / `lastAttemptAt` write can never overwrite a refund revocation or a deactivate removal, and a slow `license activate` re-checks the deactivation marker at that point too. That final re-read, compare and rename run under a cross-process lock (see below), so there is no gap left between them. An `A11YGATE_LICENSE_KEY` that has no matching stored record is never written to disk.
- Free commands never read the cache or call the network.

Constants live in `packages/cli/src/license-config.ts`; the gate is `packages/cli/src/entitlements.ts`, the only place that decides whether a command is paid.

Concurrent license commands: `resolveLicense` and `license activate` both write only if the cache file still
holds what they read at the start. If the file changed meanwhile, `resolveLicense` judges the current on-disk
record for the same key (env or stored key alike; a newer revocation wins over offline grace), and an env key
whose record disappeared gets no offline grace (only a fresh successful verify entitles it). `license activate`
compares both `license.json` and the `license.deactivated` marker, so a `deactivate` that runs while Gumroad
is answering is detected even when there was no `license.json` at the start; it then stores nothing, prints
"The license file changed during activation ... Re-run a11ygate license activate <key>." and exits 2. A later
`activate` that starts after the deactivate (no change during its own request) stores the key as usual.

Cross-process lock. Every write of `license.json` (the compare-and-swap in `resolveLicense` and
`license activate`, including revocations, and `license deactivate`'s marker write + removal) holds
`<config dir>/a11ygate/license.json.lock` for the re-read + compare + rename only. The lock file contains the
process id, a timestamp, a random nonce and the hostname, never the key; it is removed afterwards, also after an
error. Lock and recovery-claim files are published atomically with their complete content: the token is written
to a unique temp file next to them (`<file>.tmp.<uuid>`, mode 0600), which is then hard-linked to the lock path
(this fails if the file exists, exactly like `O_EXCL`); the temp file is removed in all cases. A lock or claim
file is therefore never visible empty or partially written, and its content never changes while it exists.
If the filesystem holding the config dir does not support hard links (`EPERM`, `ENOTSUP`, `ENOSYS`), the lock
is not taken and nothing is written (same as a lock timeout: a refresh is judged from the file as it is,
`deactivate` exits 2). A temp file left by a crash is harmless (never read) and may be deleted. A writer retries for up to 5 seconds (`LICENSE_LOCK_WAIT_MS`).
A held lock is never taken over by age: it is taken over only when it was written on this host and its process
id is no longer running (a crashed process). A lock from another host (a config dir shared over the network) or
from a live process is never taken over, however old. The hostname is read as everything after the third
space of the token (only the trailing newline is dropped), so a hostname containing spaces or non-ASCII
characters still parses and is compared exactly. Only a lock whose content cannot be read as
`pid time nonce hostname` is taken over once it is older than 60 seconds (`LICENSE_LOCK_STALE_MS`). Because
of the atomic publish no current a11ygate writer ever creates such a file, so this rule only clears foreign,
corrupt or pre-release leftovers and can never remove a lock whose creator is still running. Stale-lock recovery is serialized by a second `O_EXCL` file next to the
lock, specific to the exact content judged stale: `license.json.lock.recover.<sha256(content) prefix>`. Only
the process holding that claim re-reads the lock and removes it, and only if it still carries exactly the
same content (and inode) and is still judged stale; a lock is never renamed, moved aside or linked back.
Tokens contain a random uuid and are never reused, so a newer lock (another holder) can never be removed by
a recovery of an older dead token. A recovery claim whose process died is itself recovered by the same
same-host dead-pid rule (bounded to 3 levels); a live claim holder is never overridden, the others just wait.
Right before its rename (or removal) the holder re-reads the lock file and does not write unless it still
holds its own token. If the lock cannot be acquired in time the writer does not write (a refresh is
judged from the file as it is; `deactivate` exits 2, changes nothing and prints the lock file path, which may
be deleted by hand only if no other a11ygate process is running). Invariant: a revoked
(`valid:false`) or deactivated (removed) record can never be overwritten by a stale refresh or activation
from another process. Remaining limits: after a crash, if the OS reuses the dead process id for a live
process before the next write, the lock waits (no write) until that process exits or the lock file is deleted
by hand; a lock left by a crashed process on another host sharing the config dir is never cleared automatically.

A definitive negative always wins (refund, chargeback, unknown key / hard 4xx). When `resolveLicense` or
`license activate` gets one, it re-reads the file and overwrites it as invalid (compare-and-swap against the bytes
just read, retried if they change again) whenever it still holds a valid record for the same key. This holds
even for an `A11YGATE_LICENSE_KEY` lookup that started with no file, if `license activate` stored that key
while the check was in flight; even if the bytes changed meanwhile (for example a concurrent 503 refresh only
added `lastAttemptAt`, or another process wrote a fresh valid record). It does not write when the file was
removed (deactivate wins, nothing is recreated), when the file now holds another key, or when the record is
already invalid for that key (that record is kept and judged). The invalid call then returns not entitled
with the Gumroad reason, never offline grace.

Tests and `npm run samples`: every CLI they spawn gets a freshly verified fake Pro record (verifiedAt = the
step's clock) in a private config dir, so no verify call is needed when enforcement is on, and preloads
`scripts/no-external-network.mjs`, which exits 97 with `A11YGATE_EXTERNAL_NETWORK_BLOCKED` instead of sending
any non-localhost fetch (for example to Gumroad).

## When a command is locked

The command exits 2 and prints what is locked, the tier and price, the buy URL from the config, `a11ygate license activate <key>`, and the standard disclaimer.

`a11ygate evidence pack --if-licensed` is the exception used by the Azure Pipelines and CircleCI templates: when the pack is locked it prints a one-line skip note (tier, price, buy URL, activate hint) plus the disclaimer and exits 0, so a job whose free scan passed does not fail on the paid export. With a license, or while enforcement is off, the pack runs exactly as without the flag. The scan step is unchanged and still fails the job on findings or setup errors. (The Bitbucket script already tolerates a failed pack.)

## Web pricing page

`/pricing` shows Free, Full report and Pro with buy buttons only when `A11YGATE_PRICING_ENABLED` is on (off by default). The buy buttons link to the real Gumroad checkout URLs from the config; if a checkout URL were a placeholder again, its button would render disabled with "coming soon" and never link to the placeholder. Do not turn the pricing flag on before license keys are enabled on both products. The repository contains no Cloudflare Pages or other static-export build; the page is rendered by the Next.js server on Vercel and reads the flag per request.
