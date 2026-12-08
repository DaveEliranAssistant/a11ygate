import Link from 'next/link';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { displayTiers, FREE_TIER_TEXT, type DisplayTier } from '@/lib/paid-tiers';

export const PRICING_HEADING = 'Pricing';

/**
 * Compact Free / Full report / Pro section for the flag-gated home page (A11Y-R99).
 * Prices, names and checkout links come from config/pricing-tiers.json via displayTiers().
 */
export function PricingTiers({ tiers = displayTiers() }: { tiers?: DisplayTier[] }) {
  return (
    <section className="offer" aria-labelledby="pricing-heading">
      <h2 id="pricing-heading">{PRICING_HEADING}</h2>
      <ul>
        <li>
          <strong>Free:</strong> {FREE_TIER_TEXT}
        </li>
        {tiers.map(tier => (
          <li key={tier.id}>
            <strong>{tier.name}:</strong> {tier.price} {tier.billing}.{' '}
            {tier.checkoutUrl ? (
              <a href={tier.checkoutUrl} rel="noopener">Buy {tier.name} ({tier.price} {tier.billing})</a>
            ) : (
              <span>Buy {tier.name}: coming soon</span>
            )}
          </li>
        ))}
      </ul>
      <p className="hero-actions">
        <Link href="/pricing">See what each paid tier covers</Link>
      </p>
      <p className="disclaimer">{AUTOMATED_TESTING_DISCLAIMER}</p>
    </section>
  );
}
