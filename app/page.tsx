import { connection } from 'next/server';
import { PricingTiers } from '@/components/PricingTiers';
import { Workspace } from '@/components/Workspace';
import { isPricingEnabled } from '@/lib/billing';

export default async function HomePage() {
  // Read the pricing flag at request time, not at build time.
  await connection();
  if (!isPricingEnabled()) return <Workspace />;

  // A11Y-R99: the flag shows the paid tiers from config/pricing-tiers.json and the ordinary waitlist form.
  return <Workspace offer={<PricingTiers />} />;
}
