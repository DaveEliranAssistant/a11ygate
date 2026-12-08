import tiersConfig from '@/config/pricing-tiers.json';
import { isEnforced, isPlaceholder, type Tier, type TiersConfig } from '@/packages/cli/src/license-config';

/** One line for the free tier, shared by the home section and /pricing. */
export const FREE_TIER_TEXT = 'the A11yGate CLI and the web checker stay free.';

export type DisplayTier = {
  id: string;
  name: string;
  price: string;
  billing: string;
  unlocks: string[];
  /** Undefined while the checkout URL in config/pricing-tiers.json is still a placeholder. */
  checkoutUrl?: string;
};

function checkoutHref(tier: Tier): string | undefined {
  if (isPlaceholder(tier.checkoutUrl) || !URL.canParse(tier.checkoutUrl)) return undefined;
  const url = new URL(tier.checkoutUrl);
  return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
}

/** Shown while enforcementEnabled is false: the listed commands run without a key today. No delivery promise. */
export const LICENSE_CHECKS_OFF_TEXT =
  'License checks are not switched on yet, so these commands currently run without a key. Once they are, a paid command needs a license key from Gumroad.';
/** Shown once enforcementEnabled is true. */
export const LICENSE_CHECKS_ON_TEXT = 'A paid command needs a license key from Gumroad.';

/** True only once enforcementEnabled is on in config/pricing-tiers.json (isEnforced in the CLI). */
export function licenseChecksOn(config: TiersConfig = tiersConfig as TiersConfig): boolean {
  return isEnforced(config);
}

/** Paid tiers for the pricing page; buy links are only exposed once configured. */
export function displayTiers(config: TiersConfig = tiersConfig as TiersConfig): DisplayTier[] {
  return config.tiers.map(tier => ({
    id: tier.id,
    name: tier.name,
    price: `$${tier.priceUsd}`,
    billing: tier.billing === 'monthly' ? 'per month' : 'one-time',
    unlocks: tier.unlocks,
    checkoutUrl: checkoutHref(tier),
  }));
}
