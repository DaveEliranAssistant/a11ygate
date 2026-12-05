import tiersConfig from '@/config/pricing-tiers.json';

/**
 * Paid-tier configuration (A11Y-R99). The values live in ONE file: config/pricing-tiers.json
 * (bundled into the CLI by build.mjs and read by the web app). The real Gumroad product ids and
 * checkout URLs are filled in. One switch is left:
 *   "enforcementEnabled": false   ->   true
 * The owner flips it ONLY after enabling "Generate a unique license key per sale" on BOTH Gumroad
 * products and verifying one real key with `a11ygate license activate <key>`, then runs `npm run cli:build`.
 * Enforcement is on only when isConfigured() (no REPLACE_ placeholder left) AND enforcementEnabled === true.
 * This is a repository config value, not an environment variable: there is no bypass env var.
 */
export type TierId = 'report' | 'pro';
export type Tier = {
  id: TierId;
  name: string;
  priceUsd: number;
  billing: 'one-time' | 'monthly';
  gumroadProductId: string;
  checkoutUrl: string;
  unlocks: string[];
};
export type TiersConfig = {
  currency: string;
  /** Owner switch. Anything other than the boolean `true` keeps enforcement off. */
  enforcementEnabled: boolean;
  tiers: Tier[];
};

export const TIERS_CONFIG = tiersConfig as TiersConfig;

/** Public Gumroad license verification endpoint (no token or secret needed). */
export const GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
/** A cached successful verification is reused without a network call for this long. */
export const LICENSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** When Gumroad cannot be reached (network error, timeout, 5xx), a cache younger than this is honoured. */
export const LICENSE_OFFLINE_GRACE_DAYS = 7;
export const LICENSE_OFFLINE_GRACE_MS = LICENSE_OFFLINE_GRACE_DAYS * 24 * 60 * 60 * 1000;
/**
 * After a failed refresh (network error, timeout, 5xx) gated commands do not ask Gumroad again for this
 * long, both inside the offline grace (entitled offline) and after it (not entitled). An explicit
 * `a11ygate license activate <key>` always verifies, so that is how a user forces a re-check.
 */
export const LICENSE_RETRY_BACKOFF_MS = LICENSE_CACHE_TTL_MS;
/** A cancelled Pro subscription without subscription_ended_at stays active this long after cancelled_at. */
export const LICENSE_PRO_CANCEL_GRACE_DAYS = 35;
export const LICENSE_PRO_CANCEL_GRACE_MS = LICENSE_PRO_CANCEL_GRACE_DAYS * 24 * 60 * 60 * 1000;
/** Timeout of one verify request. */
export const LICENSE_VERIFY_TIMEOUT_MS = 5_000;

const PLACEHOLDER = /REPLACE/i;

export function isPlaceholder(value: string): boolean {
  return value.trim() === '' || PLACEHOLDER.test(value);
}

/** False while any product id or checkout URL is still a placeholder. */
export function isConfigured(config: TiersConfig = TIERS_CONFIG): boolean {
  return config.tiers.length > 0 && config.tiers.every(tier => !isPlaceholder(tier.gumroadProductId) && !isPlaceholder(tier.checkoutUrl));
}

/**
 * True only when the products are configured AND the owner set `enforcementEnabled: true`.
 * Gated commands are free (behaviour unchanged) whenever this is false.
 */
export function isEnforced(config: TiersConfig = TIERS_CONFIG): boolean {
  return isConfigured(config) && config.enforcementEnabled === true;
}

export function tierById(id: TierId, config: TiersConfig = TIERS_CONFIG): Tier {
  const tier = config.tiers.find(t => t.id === id);
  if (!tier) throw new Error(`Missing tier "${id}" in config/pricing-tiers.json.`);
  return tier;
}

export function formatTierPrice(tier: Tier): string {
  return tier.billing === 'monthly' ? `$${tier.priceUsd}/month` : `$${tier.priceUsd} one-time`;
}
