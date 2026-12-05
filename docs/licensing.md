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

The real Gumroad products are filled in (Full report: product `L6clEPfSDNShq_aniVUD-w==`, <https://eliranbardavid.gumroad.com/l/fxxzo>; Pro: product `njEC1JGbe5gAo8tW52tilA==`, <https://eliranbardavid.gumroad.com/l/sgxicw>). **Enforcement is still off** because of one explicit switch in the same file:

```json
"enforcementEnabled": false
```

Enforcement is on only when every product id and checkout URL is real (no `REPLACE…` placeholder, `isConfigured()`) **and** `enforcementEnabled` is the boolean `true` (`isEnforced()` in `packages/cli/src/license-config.ts`). While it is off, every command behaves exactly as before: gated commands read no file and make no network request. `a11ygate license activate <key>` and `license status` already work, so a real key can be checked before the switch is flipped.

The owner flips `enforcementEnabled` to `true` (then `npm run cli:build`) **only after**:

1. enabling "Generate a unique license key per sale" on **both** Gumroad products (product → Content → license key; as of 2026-12-05 both public product pages report `is_licensed: false`, so buyers would receive no key), and
2. verifying one real key with `a11ygate license activate <key>` (and `a11ygate license status`).

This is a repository config value, not an environment variable. There is no environment variable that bypasses enforcement once it is on.

## Commands

```sh
a11ygate license activate <key>
a11ygate license status
a11ygate license deactivate
```

- `activate` verifies the key against the Full report product, then the Pro product, and stores the result.
- `status` is offline: it prints the masked key, its source, tier, subscription state and last check.
- `deactivate` removes the stored file. Gumroad has no public "release a seat" endpoint, so nothing is sent.
- `A11YGATE_LICENSE_KEY` (for CI secrets) wins over the stored key. An environment-only key is verified on each gated run that has no matching cache and is not written to disk.
- Keys are never printed in full: output shows `****` plus the last four characters.

## Verification

`POST https://api.gumroad.com/v2/licenses/verify` with form fields `product_id`, `license_key` and `increment_uses_count=false`. This endpoint is public; no token or secret is used or stored. Each request has a 5 second timeout.

A key is **invalid** when `success` is false (unknown key, HTTP 404), or `purchase.refunded` or `purchase.chargebacked` is true. A hard 4xx answer invalidates a cached license immediately.

A Pro key is **active** unless `subscription_failed_at` is set, `subscription_ended_at` is set, or `subscription_cancelled_at` is set and is now or in the past. This is the conservative reading: a cancellation dated in the future (end of the paid period) stays active until that date; a cancellation without a future date locks Pro at once. A lapsed Pro key also stops unlocking the Full report commands.

## Cache, TTL and offline grace

The cache file is `$XDG_CONFIG_HOME/a11ygate/license.json`, `%APPDATA%\a11ygate\license.json` on Windows, otherwise `~/.config/a11ygate/license.json` (macOS included). The directory is created with mode 0700 and the file is written atomically with mode 0600. It holds `{ key, productId, tier, verifiedAt, valid, subscription }`. A missing or corrupt file reads as "no license".

- A gated command re-verifies at most once every 24 hours (`LICENSE_CACHE_TTL_MS`).
- If Gumroad cannot be reached (network error, timeout or HTTP 5xx), a successful check younger than 7 days (`LICENSE_OFFLINE_GRACE_DAYS`) is honoured. Older, or never verified on this machine: the command is refused with the reason.
- Free commands never read the cache or call the network.

Constants live in `packages/cli/src/license-config.ts`; the gate is `packages/cli/src/entitlements.ts`, the only place that decides whether a command is paid.

## When a command is locked

The command exits 2 and prints what is locked, the tier and price, the buy URL from the config, `a11ygate license activate <key>`, and the standard disclaimer.

## Web pricing page

`/pricing` shows Free, Full report and Pro with buy buttons only when `A11YGATE_PRICING_ENABLED` is on (off by default). The buy buttons link to the real Gumroad checkout URLs from the config; if a checkout URL were a placeholder again, its button would render disabled with "coming soon" and never link to the placeholder. Do not turn the pricing flag on before license keys are enabled on both products. The repository contains no Cloudflare Pages or other static-export build; the page is rendered by the Next.js server on Vercel and reads the flag per request.
