import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';
import { TIERS_CONFIG } from '@/packages/cli/src/license-config';

// A11Y-R99: render the real /pricing route (app/pricing/page.tsx default export), not PaidTiers on its own.
// next/server connection() and next/navigation notFound() are stubbed so the server component runs in Vitest.
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

const ORIGINAL_FLAG = process.env.A11YGATE_PRICING_ENABLED;

async function renderPricingRoute(): Promise<string> {
  const { default: PricingPage } = await import('@/app/pricing/page');
  return renderToStaticMarkup(await PricingPage());
}

describe('/pricing route and the A11YGATE_PRICING_ENABLED flag (A11Y-R99)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('flag OFF (default): the route is a 404 and no paid tiers or buy buttons render', async () => {
    vi.stubEnv('A11YGATE_PRICING_ENABLED', '');
    await expect(renderPricingRoute()).rejects.toThrow('NEXT_NOT_FOUND');
    vi.stubEnv('A11YGATE_PRICING_ENABLED', '0');
    await expect(renderPricingRoute()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('flag ON: the route renders PaidTiers with buy links from config/pricing-tiers.json and the disclaimer', async () => {
    vi.stubEnv('A11YGATE_PRICING_ENABLED', '1');
    const html = await renderPricingRoute();
    expect(html).toContain('<h2 id="tiers-heading">CLI and report tiers</h2>');
    for (const tier of TIERS_CONFIG.tiers) {
      expect(html).toContain(`href="${tier.checkoutUrl}"`);
      expect(html).toContain(`<h3>${tier.name}</h3>`);
    }
    expect(html).toContain('$19 one-time');
    expect(html).toContain('$9 per month');
    expect(html).toContain(AUTOMATED_TESTING_DISCLAIMER);
    expect(html).not.toMatch(/\bcompliant\b|\bcertified\b|\bguarantee|\bconformant\b/i);
  });

  it('the env stub is restored after each test', async () => {
    expect(process.env.A11YGATE_PRICING_ENABLED).toBe(ORIGINAL_FLAG);
  });
});
