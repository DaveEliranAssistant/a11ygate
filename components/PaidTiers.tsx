import {
  displayTiers,
  LICENSE_CHECKS_OFF_TEXT,
  LICENSE_CHECKS_ON_TEXT,
  licenseChecksOn,
  type DisplayTier,
} from '@/lib/paid-tiers';

/** Free / Full report / Pro tiers (A11Y-R99). Rendered only on the flag-gated pricing page, which prints the disclaimer once. */
export function PaidTiers({
  tiers = displayTiers(),
  checksOn = licenseChecksOn(),
}: {
  tiers?: DisplayTier[];
  checksOn?: boolean;
}) {
  return (
    <section aria-labelledby="tiers-heading">
      <h2 id="tiers-heading">CLI and report tiers</h2>
      <ul>
        <li>
          <h3>Free</h3>
          <p>$0</p>
          <p>The CLI and the web checker: regression gate, scan, baseline, review, Markdown/JSON report and ticket export.</p>
        </li>
        {tiers.map(tier => (
          <li key={tier.id}>
            <h3>{tier.name}</h3>
            <p>{tier.price} {tier.billing}</p>
            <p>Covers: {tier.unlocks.join(', ')}.</p>
            {tier.checkoutUrl ? (
              <a href={tier.checkoutUrl} rel="noopener">Buy {tier.name} ({tier.price} {tier.billing})</a>
            ) : (
              <button type="button" disabled>Buy {tier.name}: coming soon</button>
            )}
          </li>
        ))}
      </ul>
      <h3>License keys</h3>
      <p>
        {checksOn ? LICENSE_CHECKS_ON_TEXT : LICENSE_CHECKS_OFF_TEXT}{' '}
        Run <code>a11ygate license activate &lt;key&gt;</code> on your machine, or store the key as the{' '}
        <code>A11YGATE_LICENSE_KEY</code> secret in CI. Check it with <code>a11ygate license status</code>.
      </p>
    </section>
  );
}
