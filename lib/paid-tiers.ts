import tiersConfig from '@/config/pricing-tiers.json';
import { isPlaceholder, type Tier, type TiersConfig } from '@/packages/cli/src/license-config';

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
