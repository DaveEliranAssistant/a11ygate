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
    expect(html).toContain('<a href="https://eliranbardavid.gumroad.com/l/fxxzo" rel="noopener">Buy Full report ($19 one-time)</a>');
    expect(html).toContain('<a href="https://eliranbardavid.gumroad.com/l/sgxicw" rel="noopener">Buy Pro ($9 per month)</a>');
    expect(html).toContain('<h3>Free</h3>');
    expect(html).toContain('The CLI and the web checker stay free.');
    expect(html).toContain('Covers: a11ygate report pdf, a11ygate evidence pack.');
    expect(html).toContain('Covers: everything in Full report, a11ygate ci --projects, a11ygate trend.');
    // Judge RERUN: while enforcementEnabled is false the page must not claim a purchase unlocks anything today;
    // in either state it must not promise how or when a key is delivered. The expected wording follows the real config.
    expect(html).toContain('Each paid tier lists the CLI commands it covers.');
    if (TIERS_CONFIG.enforcementEnabled === true) {
      expect(html).toContain('A paid command needs a license key from Gumroad.');
      expect(html).not.toContain('not switched on yet');
      expect(html).not.toContain('run without a key');
    } else {
      expect(html).toContain('License checks are not switched on yet, so these commands currently run without a key.');
      expect(html).toContain('Once they are, a paid command needs a license key from Gumroad.');
    }
    expect(html).not.toMatch(/by email|e-mail|you receive a license|you will receive|after checkout|instantly|\bunlock/i);
    // The old $990/yr plan, pilot and invoice fallback are gone (A11Y-R99 web offer).
    expect(html).not.toMatch(/990|per year|\/year|yearly|21-day|pilot|invoice/i);
    expect(html).toContain(AUTOMATED_TESTING_DISCLAIMER);
    expect(html).not.toMatch(/\bcompliant\b|\bcertified\b|\bguarantee|\bconformant\b/i);
  });

  it('PaidTiers drops the "not switched on yet" sentence once license checks are on', async () => {
    const { PaidTiers } = await import('@/components/PaidTiers');
    const on = renderToStaticMarkup(PaidTiers({ checksOn: true }));
    expect(on).toContain('A paid command needs a license key from Gumroad.');
    expect(on).not.toContain('not switched on yet');
    expect(on).not.toContain('run without a key');
    expect(on).not.toMatch(/by email|e-mail|you receive a license|after checkout|\bunlock/i);
    const off = renderToStaticMarkup(PaidTiers({ checksOn: false }));
    expect(off).toContain('License checks are not switched on yet, so these commands currently run without a key.');
  });

  it('licenseChecksOn follows enforcementEnabled in config/pricing-tiers.json', async () => {
    const { licenseChecksOn } = await import('@/lib/paid-tiers');
    expect(licenseChecksOn()).toBe(TIERS_CONFIG.enforcementEnabled === true);
    expect(licenseChecksOn({ ...TIERS_CONFIG, enforcementEnabled: false })).toBe(false);
    expect(licenseChecksOn({ ...TIERS_CONFIG, enforcementEnabled: true })).toBe(true);
  });

  it('the env stub is restored after each test', async () => {
    expect(process.env.A11YGATE_PRICING_ENABLED).toBe(ORIGINAL_FLAG);
  });
});
