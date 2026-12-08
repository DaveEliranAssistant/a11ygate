import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { PaidTiers } from '@/components/PaidTiers';
import { isPricingEnabled } from '@/lib/billing';
import { AUTOMATED_TESTING_DISCLAIMER, SAMPLE_DELIVERABLES_URL } from '@/lib/copy';

export const metadata: Metadata = {
  title: 'Pricing',
  alternates: { canonical: '/pricing' },
};

export default async function PricingPage() {
  await connection();
  if (!isPricingEnabled()) notFound();

  // A11Y-R99: Free, Full report and Pro from config/pricing-tiers.json (PaidTiers); no yearly plan or pilot.
  return (
    <main id="main" className="shell narrow" tabIndex={-1}>
      <h1>A11yGate pricing</h1>
      <p className="lede">
        The CLI and the web checker stay free. Each paid tier lists the CLI commands it covers.
      </p>

      <PaidTiers />

      <p>
        <a href={SAMPLE_DELIVERABLES_URL}>See sample deliverables</a>{' '}
        (built from our demo app, not a customer site)
      </p>
      <p className="disclaimer">{AUTOMATED_TESTING_DISCLAIMER}</p>
    </main>
  );
}
