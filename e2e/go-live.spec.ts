import { expect, test } from '@playwright/test';
import { AUTOMATED_TESTING_DISCLAIMER, LEGAL_DISCLAIMER } from '../lib/copy';
import { blockOtherOrigins, expectFlagOffHome, expectGumroadTierLinks, OLD_WEB_OFFER, withOfferServer } from './offer-support';
import { expectNoSeriousViolations } from './support';

const states = [
  { name: 'off', enabled: false, pilotUrl: '', checkout: '' },
  { name: 'tiers', enabled: true, pilotUrl: '', checkout: '' },
  // A11Y-R99: the old pilot and checkout env vars no longer change / or /pricing.
  { name: 'tiers-old-pilot-mailto', enabled: true, pilotUrl: 'mailto:pilot@example.test?subject=Pilot', checkout: '' },
  { name: 'tiers-old-checkout', enabled: true, pilotUrl: '', checkout: 'https://checkout.example.test/buy?plan=yearly' },
];

for (const { name, enabled, pilotUrl, checkout } of states) {
  test(`go-live preview: ${name}`, async ({ page }) => {
    await withOfferServer({
      A11YGATE_PRICING_ENABLED: enabled ? '1' : '',
      A11YGATE_PILOT_REQUEST_URL: pilotUrl,
      A11YGATE_CHECKOUT_URL: checkout,
    }, async (origin) => {
      await blockOtherOrigins(page, origin);
      await page.route(`${origin}/api/waitlist`, (route) => route.fulfill({
        json: { available: enabled },
      }));
      const home = await page.goto(origin);
      expect(home?.status()).toBe(200);
      if (enabled) {
        const offer = page.locator('section.offer');
        await expect(offer.getByRole('heading', { level: 2, name: 'Pricing', exact: true })).toBeVisible();
        await expectGumroadTierLinks(offer);
        await expect(offer.getByText(AUTOMATED_TESTING_DISCLAIMER, { exact: true })).toBeVisible();
        await expect(page.locator('.waitlist').getByRole('heading', { name: 'Join the waitlist', exact: true })).toBeVisible();
        const body = await page.locator('body').innerText();
        expect(body).not.toMatch(OLD_WEB_OFFER);
        for (const value of [pilotUrl, checkout].filter(Boolean)) expect(await page.content()).not.toContain(value);
      } else {
        await expectFlagOffHome(page);
        await expect(page.getByText(LEGAL_DISCLAIMER, { exact: true })).toBeVisible();
      }
      await expectNoSeriousViolations(page, `${name} home`);
      await page.screenshot({ path: `go-live-preview/${name}-home.png`, fullPage: true });

      const response = await page.goto(`${origin}/pricing`);
      expect(response?.status()).toBe(enabled ? 200 : 404);
      if (enabled) {
        const main = page.getByRole('main');
        await expectGumroadTierLinks(main);
        await expect(main.getByText(AUTOMATED_TESTING_DISCLAIMER, { exact: true })).toBeVisible();
        expect(await main.innerText()).not.toMatch(OLD_WEB_OFFER);
        for (const value of [pilotUrl, checkout].filter(Boolean)) expect(await page.content()).not.toContain(value);
      }
      await expectNoSeriousViolations(page, `${name} pricing`);
      await page.screenshot({ path: `go-live-preview/${name}-pricing.png`, fullPage: true });
    });
  });
}
