import tiersConfig from '@/config/pricing-tiers.json';

/**
 * Paid-tier configuration (A11Y-R99). The values live in ONE file: config/pricing-tiers.json
 * (bundled into the CLI by build.mjs and read by the web app). To go live, replace exactly:
 *   tiers[0].gumroadProductId  "REPLACE_WITH_GUMROAD_PRODUCT_ID_REPORT"
 *   tiers[0].checkoutUrl       "https://REPLACE_ME.gumroad.com/l/REPLACE_REPORT"
 *   tiers[1].gumroadProductId  "REPLACE_WITH_GUMROAD_PRODUCT_ID_PRO"
 *   tiers[1].checkoutUrl       "https://REPLACE_ME.gumroad.com/l/REPLACE_PRO"
 * then run `npm run cli:build`. While any placeholder remains, enforcement is off (everything free).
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
export type TiersConfig = { currency: string; tiers: Tier[] };

export const TIERS_CONFIG = tiersConfig as TiersConfig;

/** Public Gumroad license verification endpoint (no token or secret needed). */
export const GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
/** A cached successful verification is reused without a network call for this long. */
export const LICENSE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
/** When Gumroad cannot be reached (network error, timeout, 5xx), a cache younger than this is honoured. */
export const LICENSE_OFFLINE_GRACE_DAYS = 7;
export const LICENSE_OFFLINE_GRACE_MS = LICENSE_OFFLINE_GRACE_DAYS * 24 * 60 * 60 * 1000;
/** Timeout of one verify request. */
export const LICENSE_VERIFY_TIMEOUT_MS = 5_000;

const PLACEHOLDER = /REPLACE/i;

export function isPlaceholder(value: string): boolean {
  return value.trim() === '' || PLACEHOLDER.test(value);
}

/** False while any product id or checkout URL is still a placeholder. Enforcement is off until true. */
export function isConfigured(config: TiersConfig = TIERS_CONFIG): boolean {
  return config.tiers.length > 0 && config.tiers.every(tier => !isPlaceholder(tier.gumroadProductId) && !isPlaceholder(tier.checkoutUrl));
}

export function tierById(id: TierId, config: TiersConfig = TIERS_CONFIG): Tier {
  const tier = config.tiers.find(t => t.id === id);
  if (!tier) throw new Error(`Missing tier "${id}" in config/pricing-tiers.json.`);
  return tier;
}

export function formatTierPrice(tier: Tier): string {
  return tier.billing === 'monthly' ? `$${tier.priceUsd}/month` : `$${tier.priceUsd} one-time`;
}
