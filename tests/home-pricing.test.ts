import { readFileSync } from 'node:fs';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tiersConfig from '@/config/pricing-tiers.json';
import { AUTOMATED_TESTING_DISCLAIMER } from '@/lib/copy';

// A11Y-R99: the flag-gated home page (app/page.tsx) shows the real Gumroad tiers, not the old $990/yr pilot offer.
// Workspace is replaced by a probe so the test sees exactly which offer and waitlist variant the route passes.
vi.mock('next/server', () => ({ connection: async () => {} }));
vi.mock('@/components/Workspace', () => ({
  Workspace: ({ offer, waitlistVariant }: { offer?: ReactElement; waitlistVariant?: string }) =>
    createElement('main', { 'data-waitlist-variant': waitlistVariant ?? 'default' }, offer),
}));

const FULL_REPORT_URL = 'https://eliranbardavid.gumroad.com/l/fxxzo';
const PRO_URL = 'https://eliranbardavid.gumroad.com/l/sgxicw';
const OLD_OFFER = /990|per year|\/year|yearly|21-day|pilot|invoice/i;
const BANNED_CLAIMS = /\bcomplian(?:t|ce)\b|\bcertified\b|\bguarantee|\bconformant\b|lawsuit-proof/i;

async function renderHome(): Promise<string> {
  const { default: HomePage } = await import('@/app/page');
  return renderToStaticMarkup(await HomePage());
}

const visibleText = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('home page and the A11YGATE_PRICING_ENABLED flag (A11Y-R99)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('flag OFF (default): no pricing section, no price and the ordinary waitlist', async () => {
    for (const value of ['', '0']) {
      vi.stubEnv('A11YGATE_PRICING_ENABLED', value);
      const html = await renderHome();
      expect(html).toBe('<main data-waitlist-variant="default"></main>');
      expect(html).not.toContain('$');
    }
  });

  it('flag ON: Free, $19 one-time and $9 per month with the exact Gumroad links, no old offer', async () => {
    vi.stubEnv('A11YGATE_PRICING_ENABLED', '1');
    const html = await renderHome();
    const text = visibleText(html);
    expect(html).toContain('data-waitlist-variant="default"');
    expect(html).toContain('<h2 id="pricing-heading">Pricing</h2>');
    expect(text).toContain('Free: the A11yGate CLI and the web checker stay free.');
    expect(text).toContain('Full report: $19 one-time.');
    expect(text).toContain('Pro: $9 per month.');
    expect(html).toContain(`<a href="${FULL_REPORT_URL}" rel="noopener">Buy Full report ($19 one-time)</a>`);
    expect(html).toContain(`<a href="${PRO_URL}" rel="noopener">Buy Pro ($9 per month)</a>`);
    expect(html.match(/href="https:[^"]+"/g)).toEqual([`href="${FULL_REPORT_URL}"`, `href="${PRO_URL}"`]);
    expect(html).toContain('href="/pricing"');
    expect(text).toContain('See what each paid tier covers');
    expect(text).not.toMatch(/by email|e-mail|you receive a license|after checkout|\bunlock/i);
    expect(text).toContain(AUTOMATED_TESTING_DISCLAIMER);
    expect(text).not.toMatch(OLD_OFFER);
    expect(text).not.toMatch(BANNED_CLAIMS);
  });

  it('flag ON: prices and links follow config/pricing-tiers.json (no copies in components)', async () => {
    vi.stubEnv('A11YGATE_PRICING_ENABLED', 'true');
    const html = await renderHome();
    expect(tiersConfig.tiers.map(tier => [tier.priceUsd, tier.checkoutUrl])).toEqual([[19, FULL_REPORT_URL], [9, PRO_URL]]);
    for (const tier of tiersConfig.tiers) expect(html).toContain(`href="${tier.checkoutUrl}"`);
    for (const file of ['app/page.tsx', 'app/pricing/page.tsx', 'components/PricingTiers.tsx', 'components/PaidTiers.tsx']) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/gumroad|\$19|\$9\b|990|PilotOffer|CheckoutButton|pilot-offer/i);
    }
  });
});
